import type { DataAdapter, Vault } from 'obsidian';

import { AsyncMutex } from '@/utils';
import { FileStream } from './filestream';
import { MarkDbError } from './errors';

type DatabaseType = 'text';
type ChangeListener = () => void;

export const DEFAULT_DATABASE_NAME = 'oneplugin';
const DEFAULT_DATABASE_DATA = '{\n\t"version": 1,\n\t"applications": {}\n}\n';

interface DatabaseMetadata {
	lastCommitId: string | null;
}

function normalizeRoot(path: string): string {
	const normalized = path.replaceAll('\\', '/').split('/').filter((part) => part && part !== '.');
	if (!normalized.length || normalized.some((part) => part === '..') || normalized[0]?.startsWith('.')) {
		throw new MarkDbError('MarkDB root must be a non-hidden relative path without ".." segments.');
	}
	return normalized.join('/');
}

function escapeField(value: string): string {
	return value.replaceAll('\\', '\\\\').replaceAll('|', '\\|').replaceAll('\n', '\\n');
}

function unescapeField(value: string): string {
	let result = '';
	for (let index = 0; index < value.length; index += 1) {
		if (value[index] === '\\' && index + 1 < value.length) {
			index += 1;
			result += value[index] === 'n' ? '\n' : value[index];
		} else result += value[index];
	}
	return result;
}

function splitRecord(line: string): string[] {
	const fields: string[] = [];
	let field = '';
	let escaping = false;
	for (const character of line) {
		if (escaping) { field += `\\${character}`; escaping = false; }
		else if (character === '\\') escaping = true;
		else if (character === '|') { fields.push(unescapeField(field.trim())); field = ''; }
		else field += character;
	}
	if (escaping) throw new MarkDbError('Invalid WAL escape sequence.');
	fields.push(unescapeField(field.trim()));
	return fields;
}

function transactionId(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	const time = BigInt(Date.now());
	for (let index = 5; index >= 0; index -= 1) bytes[index] = Number((time >> BigInt((5 - index) * 8)) & 0xffn);
	bytes[6] = (bytes[6]! & 0x0f) | 0x70;
	bytes[8] = (bytes[8]! & 0x3f) | 0x80;
	const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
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
	) {}

	async read(start?: number, length?: number): Promise<string> {
		return this.pending ?? this.stream.read(start, length);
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
		const scratch = new TextEncoder();
		if (!Number.isSafeInteger(start) || start < 0 || (end !== undefined && (!Number.isSafeInteger(end) || end < start))) throw new MarkDbError('Invalid logical stream range.');
		let offset = 0;
		let result = '';
		for (const character of value) {
			const next = offset + scratch.encode(character).byteLength;
			if (next > start && (end === undefined || offset < end)) result += character;
			offset = next;
		}
		return result;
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
		await this.ensureDirectory(`${this.root}/.wal`);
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
		if (!(await adapter.exists(metadataPath))) throw new MarkDbError(`Database does not exist: ${name}`);
		await this.recover(name);
		const database = new MarkDbDatabase(name, 'text', new FileStream(adapter, this.databasePath(name)), (instance) => this.persist(instance), () => this.save());
		this.databases.set(name, database);
		return database;
	}

	async create(name: string, type: DatabaseType = 'text'): Promise<MarkDbDatabase> {
		await this.initialize();
		this.assertName(name);
		const adapter = this.requireAdapter();
		if (this.databases.has(name) || await adapter.exists(this.metadataPath(name))) throw new MarkDbError(`Database already exists: ${name}`);
		await this.ensureDirectory(this.databasePath(name));
		await adapter.write(this.metadataPath(name), 'MARKDB-METADATA | v1\nTYPE | text\nLAST_COMMIT | ');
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
		if (await adapter.exists(this.walPath(name))) await adapter.remove(this.walPath(name));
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
			const id = transactionId();
			await this.writeWal(database.name, id, value);
			await database.persistValue(value);
			await this.writeMetadata(database.name, { lastCommitId: id });
			await this.requireAdapter().remove(this.walPath(database.name));
			database.markSaved();
		});
	}

	private async recover(name: string): Promise<void> {
		const adapter = this.requireAdapter();
		const path = this.walPath(name);
		if (!(await adapter.exists(path))) return;
		const lines = (await adapter.read(path)).split('\n');
		if (lines.shift() !== 'MARKDB-WAL: v1') throw new MarkDbError(`Invalid WAL header for ${name}.`);
		let transaction: string | undefined;
		let data: string | undefined;
		let prepared = false;
		for (const line of lines) {
			if (!line) continue;
			const [timestamp, id, operation, value = ''] = splitRecord(line);
			if (!Number.isSafeInteger(Number(timestamp)) || !id || !operation) throw new MarkDbError(`Invalid WAL record for ${name}.`);
			if (transaction && transaction !== id) throw new MarkDbError(`Multiple unresolved WAL transactions for ${name}.`);
			transaction = id;
			if (operation === 'UPDATE') data = value;
			else if (operation === 'PREPARE') prepared = true;
			else throw new MarkDbError(`Unsupported WAL operation for ${name}.`);
		}
		if (!transaction || !prepared || data === undefined) throw new MarkDbError(`Incomplete WAL transaction for ${name}.`);
		const metadata = await this.readMetadata(name);
		if (metadata.lastCommitId !== transaction) {
			await new FileStream(adapter, this.databasePath(name)).write(data);
			await this.writeMetadata(name, { lastCommitId: transaction });
		}
		await adapter.remove(path);
	}

	private async writeWal(name: string, id: string, value: string): Promise<void> {
		const adapter = this.requireAdapter();
		const path = this.walPath(name);
		if (!(await adapter.exists(path))) await adapter.write(path, 'MARKDB-WAL: v1\n');
		const timestamp = Date.now();
		await adapter.append(path, `${timestamp} | ${id} | UPDATE | ${escapeField(value)}\n${timestamp} | ${id} | PREPARE | \n`);
	}

	private async readMetadata(name: string): Promise<DatabaseMetadata> {
		const lines = (await this.requireAdapter().read(this.metadataPath(name))).split('\n');
		if (lines.shift() !== 'MARKDB-METADATA | v1') throw new MarkDbError(`Invalid metadata for ${name}.`);
		const values = new Map(lines.filter(Boolean).map((line) => {
			const [key, value] = splitRecord(line);
			return [key, value] as const;
		}));
		if (values.get('TYPE') !== 'text') throw new MarkDbError(`Unsupported database type for ${name}.`);
		return { lastCommitId: values.get('LAST_COMMIT') || null };
	}

	private async writeMetadata(name: string, metadata: DatabaseMetadata): Promise<void> {
		await this.requireAdapter().write(this.metadataPath(name), `MARKDB-METADATA | v1\nTYPE | text\nLAST_COMMIT | ${metadata.lastCommitId ?? ''}`);
	}

	private validateDefaultDatabase(value: string): void {
		let data: unknown;
		try {
			data = JSON.parse(value);
		} catch {
			throw new MarkDbError('The default MarkDB database contains invalid JSON.');
		}
		if (
			typeof data !== 'object' || data === null || Array.isArray(data) ||
			(data as Record<string, unknown>).version !== 1 ||
			typeof (data as Record<string, unknown>).applications !== 'object' ||
			(data as Record<string, unknown>).applications === null ||
			Array.isArray((data as Record<string, unknown>).applications)
		) {
			throw new MarkDbError('The default MarkDB database must contain version 1 and an applications object.');
		}
	}

	private databasePath(name: string): string { return `${this.root}/databases/${name}`; }
	private metadataPath(name: string): string { return `${this.databasePath(name)}/metadata.md`; }
	private walPath(name: string): string { return `${this.root}/.wal/${name}.wal`; }
	private requireAdapter(): DataAdapter { if (!this.adapter) throw new MarkDbError('MarkDB requires an Obsidian vault adapter.'); return this.adapter; }
	private assertName(name: string): void { if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new MarkDbError('Database names may contain only letters, numbers, underscores, and hyphens.'); }
	private async ensureDirectory(path: string): Promise<void> { const adapter = this.requireAdapter(); if (!(await adapter.exists(path))) await adapter.mkdir(path); }
}

export type MarkDbApplicationApi = Pick<MarkDb, 'open' | 'create' | 'close' | 'delete'>;
export { MarkDb as MarkDB };
