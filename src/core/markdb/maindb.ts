
import type { DataAdapter, Vault } from 'obsidian';

import { AsyncMutex } from '@/utils';
import { FileStream } from './filestream';
import { MarkDbError } from './errors';
import { MarkDbDatabase, type DatabaseType } from './database';

export const DEFAULT_DATABASE_NAME = 'oneplugin';

const DEFAULT_DATABASE_DATA = '{\n\t"version": 1,\n\t"applications": {}\n}\n';

/**
 * Normalizes and validates the MarkDB storage root.
 *
 * The root must be a non-hidden relative path and cannot contain
 * parent-directory traversal segments.
 */
function normalizeRoot(path: string): string {
	const normalized = path
		.replaceAll('\\', '/')
		.split('/')
		.filter((part) => part && part !== '.');

	if (
		!normalized.length ||
		normalized.some((part) => part === '..') ||
		normalized[0]?.startsWith('.')
	) {
		throw MarkDbError.invalidArgument(
			'MarkDB root must be a non-hidden relative path without ".." segments.',
		);
	}

	return normalized.join('/');
}

/**
 * Central owner of MarkDB instances, persistence, WAL recovery,
 * and scheduled saves.
 */
export class MarkDb {
	private readonly adapter?: DataAdapter;
	private readonly root: string;

	private readonly databases = new Map<string, MarkDbDatabase>();

	private readonly saveMutex = new AsyncMutex();
	private readonly lifecycleMutex = new AsyncMutex();

	private saveTimer: number | undefined;
	private initialization?: Promise<void>;

	private initialized = false;

	constructor(vault: Vault, root: string) {
		this.adapter = vault.adapter;
		this.root = normalizeRoot(root);
	}

	/** Restricted application API; internal lifecycle controls stay on the manager. */
	getInstance(): MarkDbApplicationApi {
		return this;
	}

	/**
	 * Initializes the MarkDB storage directories.
	 *
	 * Concurrent initialization calls share the same promise.
	 * A failed initialization can be retried.
	 */
	async initialize(): Promise<void> {
		if (this.initialized || !this.adapter) return;

		if (!this.initialization) {
			this.initialization = (async () => {
				await this.ensureDirectory(this.root);
				await this.ensureDirectory(`${this.root}/databases`);

				this.initialized = true;
			})().catch((error: unknown) => {
				this.initialization = undefined;
				throw error;
			});
		}

		await this.initialization;
	}

	/**
	 * Creates and validates the plugin-owned database used for shared data.
	 */
	async ensureDefaultDatabase(): Promise<void> {
		await this.initialize();

		if (!this.adapter) return;

		const metadataPath = this.metadataPath(DEFAULT_DATABASE_NAME);

		if (!(await this.pathExists(metadataPath))) {
			const database = await this.create(DEFAULT_DATABASE_NAME);

			await database.write(DEFAULT_DATABASE_DATA);
			await database.flush();

			return;
		}

		const database = await this.open(DEFAULT_DATABASE_NAME);

		this.validateDefaultDatabase(await database.read());
	}

	/**
	 * Opens an existing database.
	 *
	 * If the database is already open, its existing instance is returned.
	 */
	async open(name: string): Promise<MarkDbDatabase> {
		this.assertName(name);
		await this.initialize();

		return this.lifecycleMutex.runExclusive(
			() => this.openUnlocked(name),
		);
	}

	/**
	 * Creates a new database.
	 *
	 * Database names must be unique and may contain only
	 * letters, numbers, underscores, and hyphens.
	 */
	async create(
		name: string,
		type: DatabaseType = 'text',
	): Promise<MarkDbDatabase> {
		this.assertName(name);

		if (type !== 'text') {
			throw MarkDbError.invalidArgument(
				'Unsupported database type.',
			);
		}
		await this.initialize();

		return this.lifecycleMutex.runExclusive(async () => {
			const adapter = this.requireAdapter();

			if (
				this.databases.has(name) ||
				await this.pathExists(this.metadataPath(name))
			) {
				throw MarkDbError.alreadyExists(
					`Database already exists: ${name}`,
				);
			}

			await this.ensureDirectory(this.databasePath(name));

			try {
				await adapter.write(
					this.metadataPath(name),
					'MARKDB-METADATA | v1\nTYPE | text\n',
				);
			} catch (error) {
				throw MarkDbError.io(
					`Failed to create database metadata: ${name}`,
					error,
				);
			}

			return this.openUnlocked(name);
		});
	}

	/**
	 * Flushes and closes an open database.
	 */
	async close(database: MarkDbDatabase | string): Promise<void> {
		const name = typeof database === 'string'
			? database
			: database.name;

		this.assertName(name);

		await this.lifecycleMutex.runExclusive(async () => {
			const instance = this.databases.get(name);

			if (!instance) return;

			await instance.flush();

			this.databases.delete(name);
		});
	}

	/**
	 * Closes and removes a database and all its stored files.
	 */
	async delete(database: MarkDbDatabase | string): Promise<void> {
		const name = typeof database === 'string'
			? database
			: database.name;

		this.assertName(name);
		await this.initialize();

		await this.lifecycleMutex.runExclusive(async () => {
			const instance = this.databases.get(name);

			if (instance) {
				await instance.flush();
			}

			const adapter = this.requireAdapter();
			const path = this.databasePath(name);

			if (await this.pathExists(path)) {
				try {
					await adapter.remove(path);
				} catch (error) {
					if (error instanceof MarkDbError) throw error;
					throw MarkDbError.io(
						`Failed to remove database: ${name}`,
						error,
					);
				}
			}

			this.databases.delete(name);
		});
	}

	/**
	 * Schedules a delayed persistence operation.
	 *
	 * Multiple mutations within the delay window are grouped
	 * into a single save operation.
	 */
	save(): void {
		if (this.saveTimer !== undefined) return;

		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = undefined;

			void this.flushSave().catch((error: unknown) => {
				console.error(
					'[OnePlugin] Failed to save MarkDB:',
					error,
				);
			});
		}, 1500);
	}

	/**
	 * Flushes every dirty database.
	 *
	 * The timer is cancelled before the save operation starts.
	 */
	async flushSave(): Promise<void> {
		if (this.saveTimer !== undefined) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = undefined;
		}

		for (const database of this.databases.values()) {
			if (database.isDirty) {
				await this.persist(database);
			}
		}
	}

	/**
	 * Flushes pending changes and releases all open database handles.
	 */
	async closeManager(): Promise<void> {
		await this.flushSave();

		await this.lifecycleMutex.runExclusive(() => {
			this.databases.clear();
		});
	}

	/**
	 * Opens an existing database without acquiring the lifecycle mutex.
	 *
	 * This method must only be called from an operation that already
	 * owns the lifecycle mutex.
	 */
	private async openUnlocked(name: string): Promise<MarkDbDatabase> {
		const existing = this.databases.get(name);

		if (existing) return existing;

		const adapter = this.requireAdapter();
		const metadataPath = this.metadataPath(name);

		if (!(await this.pathExists(metadataPath))) {
			throw MarkDbError.notFound(
				`Database does not exist: ${name}`,
			);
		}

		const database = new MarkDbDatabase(
			name,
			'text',
			new FileStream(adapter, this.databasePath(name)),
			(instance) => this.persist(instance),
			() => this.save(),
		);

		this.databases.set(name, database);

		return database;
	}

	/**
	 * Persists the current pending database value.
	 *
	 * The pending value is captured before writing. Marking it saved
	 * only succeeds if no newer value replaced that snapshot.
	 */
	private async persist(database: MarkDbDatabase): Promise<void> {
		if (!database.isDirty) return;

		await this.saveMutex.runExclusive(async () => {
			const value = database.pendingValue;

			if (value === undefined) return;

			await database.persistValue(value);

			database.markSaved(value);
		});
	}

	/**
	 * Validates the structure of the default application database.
	 */
	private validateDefaultDatabase(value: string): void {
		let data: unknown;

		try {
			data = JSON.parse(value);
		} catch {
			throw MarkDbError.corruptedData(
				'The default MarkDB database contains invalid JSON.',
			);
		}

		if (
			typeof data !== 'object' ||
			data === null ||
			Array.isArray(data) ||
			(data as Record<string, unknown>).version !== 1 ||
			typeof (data as Record<string, unknown>).applications !== 'object' ||
			(data as Record<string, unknown>).applications === null ||
			Array.isArray((data as Record<string, unknown>).applications)
		) {
			throw MarkDbError.corruptedData(
				'The default MarkDB database must contain version 1 and an applications object.',
			);
		}
	}

	/** Returns the directory containing a database. */
	private databasePath(name: string): string {
		return `${this.root}/databases/${name}`;
	}

	/** Returns the metadata file path for a database. */
	private metadataPath(name: string): string {
		return `${this.databasePath(name)}/metadata.md`;
	}

	/** Returns the adapter or throws when no vault adapter is available. */
	private requireAdapter(): DataAdapter {
		if (!this.adapter) {
			throw MarkDbError.invalidState(
				'MarkDB requires an Obsidian vault adapter.',
			);
		}

		return this.adapter;
	}

	/** Validates a database name before using it in a storage path. */
	private assertName(name: string): void {
		if (!/^[A-Za-z0-9_-]+$/.test(name)) {
			throw MarkDbError.invalidArgument(
				'Database names may contain only letters, numbers, underscores, and hyphens.',
			);
		}
	}

	/** Creates a directory if it does not already exist. */
	private async ensureDirectory(path: string): Promise<void> {
		const adapter = this.requireAdapter();

		if (!(await this.pathExists(path))) {
			try {
				await adapter.mkdir(path);
			} catch (error) {
				if (error instanceof MarkDbError) throw error;
				throw MarkDbError.io(
					`Failed to create MarkDB directory: ${path}`,
					error,
				);
			}
		}
	}

	/** Checks a storage path and normalizes adapter failures. */
	private async pathExists(path: string): Promise<boolean> {
		try {
			return await this.requireAdapter().exists(path);
		} catch (error) {
			if (error instanceof MarkDbError) throw error;
			throw MarkDbError.io(
				`Failed to check MarkDB path: ${path}`,
				error,
			);
		}
	}
}

export type MarkDbApplicationApi = Pick<
	MarkDb,
	'open' | 'create' | 'close' | 'delete'
>;

export { MarkDb as MarkDB };
