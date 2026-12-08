import type { DataAdapter, Vault } from 'obsidian';

import { AsyncMutex } from '@/utils';
import { FileStream } from './filestream';
import { MarkDbError } from './errors';

type DatabaseType = 'text';
type ChangeListener = () => void;

export const DEFAULT_DATABASE_NAME = 'oneplugin';
const DEFAULT_DATABASE_DATA = '{\n\t"version": 1,\n\t"applications": {}\n}\n';

function normalizeRoot(path: string): string {
	const normalized = path.replaceAll('\\', '/').split('/').filter((part) => part && part !== '.');
	if (!normalized.length || normalized.some((part) => part === '..') || normalized[0]?.startsWith('.')) {
		throw MarkDbError.invalidArgument('MarkDB root must be a non-hidden relative path without ".." segments.');
	}
	return normalized.join('/');
}

export class MarkDbDatabase {
	private readonly listeners = new Set<ChangeListener>();
	private readonly mutex = new AsyncMutex();
	private dirty = false;
	private pending?: string;

	constructor(
		readonly name: string,
		readonly type: DatabaseType,
		private readonly stream: FileStream,
		private readonly save: (database: MarkDbDatabase) => Promise<void>,
		private readonly scheduleSave: () => void,
	) { }

	async read(start?: number, length?: number): Promise<string> {
		if (this.pending === undefined) return this.stream.read(start, length);
		return this.slice(this.pending, start ?? 0, length === undefined ? undefined : (start ?? 0) + length);
	}

	async write(value: string): Promise<void> {
		await this.mutate(() => value);
	}

	async replace(start: number, length: number, value: string): Promise<void> {
		await this.mutate(async (current) => {
			const prefix = await this.slice(current, 0, start);
			const suffix = await this.slice(current, start + length);
			return `${prefix}${value}${suffix}`;
		});
	}

	async insert(offset: number, value: string): Promise<void> { await this.replace(offset, 0, value); }
	async delete(offset: number, length: number): Promise<void> { await this.replace(offset, length, ''); }

	onChange(listener: ChangeListener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	async flush(): Promise<void> { await this.save(this); }
	async persistValue(value: string): Promise<void> { await this.stream.write(value); }

	get isDirty(): boolean { return this.dirty; }
	get pendingValue(): string | undefined { return this.pending; }
	markSaved(): void { this.pending = undefined; this.dirty = false; }

	private async mutate(updater: (current: string) => string | Promise<string>): Promise<void> {
		await this.mutex.runExclusive(async () => {
			this.pending = await updater(this.pending ?? await this.stream.read());
			this.dirty = true;
			for (const listener of this.listeners) listener();
			this.scheduleSave();
		});
	}

	private async slice(value: string, start: number, end?: number): Promise<string> {
		if (!Number.isSafeInteger(start) || start < 0 || (end !== undefined && (!Number.isSafeInteger(end) || end < start))) {
			throw MarkDbError.invalidArgument('Invalid logical stream range.');
		}
		const bytes = new TextEncoder().encode(value);
		const rangeEnd = end ?? bytes.byteLength;
		if (start > bytes.byteLength || rangeEnd > bytes.byteLength) {
			throw MarkDbError.invalidArgument('Logical stream range exceeds database content.');
		}
		try {
			return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start, rangeEnd));
		} catch {
			throw MarkDbError.invalidArgument('Logical stream range splits a UTF-8 character.');
		}
	}
}

/** Central owner of MarkDB instances, persistence, WAL recovery, and saves. */
export class MarkDb {
	private readonly adapter?: DataAdapter;
	private readonly root: string;
	private readonly databases = new Map<string, MarkDbDatabase>();
	private readonly saveMutex = new AsyncMutex();
	private saveTimer: number | undefined;
	private initialized = false;

	constructor(vault: Vault, root: string) {
		this.adapter = vault.adapter;
		this.root = normalizeRoot(root);
	}

	/** Restricted application API; internal lifecycle controls stay on the manager. */
	getInstance(): MarkDbApplicationApi {
		return this;
	}

	async initialize(): Promise<void> {
		if (this.initialized) return;
		if (!this.adapter) return; // Runtime tests and incomplete host stubs have no vault adapter.
		await this.ensureDirectory(this.root);
		await this.ensureDirectory(`${this.root}/databases`);
		this.initialized = true;
	}

	/** Creates and validates the plugin-owned database used for shared data. */
	async ensureDefaultDatabase(): Promise<void> {
		await this.initialize();
		if (!this.adapter) return;
		const adapter = this.requireAdapter();
		if (!(await adapter.exists(this.metadataPath(DEFAULT_DATABASE_NAME)))) {
			const database = await this.create(DEFAULT_DATABASE_NAME);
			await database.write(DEFAULT_DATABASE_DATA);
			await database.flush();
			return;
		}

		const database = await this.open(DEFAULT_DATABASE_NAME);
		this.validateDefaultDatabase(await database.read());
	}

	async open(name: string): Promise<MarkDbDatabase> {
		await this.initialize();
		const existing = this.databases.get(name);
		if (existing) return existing;
		const adapter = this.requireAdapter();
		this.assertName(name);
		const metadataPath = this.metadataPath(name);
		if (!(await adapter.exists(metadataPath))) throw MarkDbError.notFound(`Database does not exist: ${name}`);
		const database = new MarkDbDatabase(name, 'text', new FileStream(adapter, this.databasePath(name)), (instance) => this.persist(instance), () => this.save());
		this.databases.set(name, database);
		return database;
	}

	async create(name: string, type: DatabaseType = 'text'): Promise<MarkDbDatabase> {
		await this.initialize();
		this.assertName(name);
		const adapter = this.requireAdapter();
		if (this.databases.has(name) || await adapter.exists(this.metadataPath(name))) throw MarkDbError.alreadyExists(`Database already exists: ${name}`);
		await this.ensureDirectory(this.databasePath(name));
		try {
			await adapter.write(this.metadataPath(name), 'MARKDB-METADATA | v1\nTYPE | text\n');
		} catch (error) {
			throw MarkDbError.io(`Failed to create database metadata: ${name}`, error);
		}
		return this.open(name);
	}

	async close(database: MarkDbDatabase | string): Promise<void> {
		const name = typeof database === 'string' ? database : database.name;
		const instance = this.databases.get(name);
		if (!instance) return;
		await instance.flush();
		this.databases.delete(name);
	}

	async delete(database: MarkDbDatabase | string): Promise<void> {
		const name = typeof database === 'string' ? database : database.name;
		await this.close(name);
		const adapter = this.requireAdapter();
		if (await adapter.exists(this.databasePath(name))) await adapter.remove(this.databasePath(name));
	}

	save(): void {
		if (this.saveTimer) return;
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = undefined;
			void this.flushSave().catch((error: unknown) => console.error('[OnePlugin] Failed to save MarkDB:', error));
		}, 1500);
	}

	async flushSave(): Promise<void> {
		if (this.saveTimer) { window.clearTimeout(this.saveTimer); this.saveTimer = undefined; }
		for (const database of this.databases.values()) if (database.isDirty) await this.persist(database);
	}

	async closeManager(): Promise<void> {
		await this.flushSave();
		this.databases.clear();
	}

	private async persist(database: MarkDbDatabase): Promise<void> {
		if (!database.isDirty) return;
		await this.saveMutex.runExclusive(async () => {
			const value = database.pendingValue;
			if (value === undefined) return;
			await database.persistValue(value);
			database.markSaved();
		});
	}

	private validateDefaultDatabase(value: string): void {
		let data: unknown;
		try {
			data = JSON.parse(value);
		} catch {
			throw MarkDbError.corruptedData('The default MarkDB database contains invalid JSON.');
		}
		if (
			typeof data !== 'object' || data === null || Array.isArray(data) ||
			(data as Record<string, unknown>).version !== 1 ||
			typeof (data as Record<string, unknown>).applications !== 'object' ||
			(data as Record<string, unknown>).applications === null ||
			Array.isArray((data as Record<string, unknown>).applications)
		) {
			throw MarkDbError.corruptedData('The default MarkDB database must contain version 1 and an applications object.');
		}
	}

	private databasePath(name: string): string { return `${this.root}/databases/${name}`; }
	private metadataPath(name: string): string { return `${this.databasePath(name)}/metadata.md`; }
	private requireAdapter(): DataAdapter { if (!this.adapter) throw MarkDbError.invalidState('MarkDB requires an Obsidian vault adapter.'); return this.adapter; }
	private assertName(name: string): void { if (!/^[A-Za-z0-9_-]+$/.test(name)) throw MarkDbError.invalidArgument('Database names may contain only letters, numbers, underscores, and hyphens.'); }
	private async ensureDirectory(path: string): Promise<void> { const adapter = this.requireAdapter(); if (!(await adapter.exists(path))) await adapter.mkdir(path); }
}

export type MarkDbApplicationApi = Pick<MarkDb, 'open' | 'create' | 'close' | 'delete'>;
export { MarkDb as MarkDB };
