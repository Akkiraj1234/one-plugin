/* eslint-disable import/no-nodejs-modules */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
globalThis.window ??= globalThis;
const bundle = await build({
    stdin: {
        contents: "export * from './src/core/markdb';",
        resolveDir: root,
        sourcefile: 'markdb-test-entry.ts',
        loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [{
        name: 'markdb-test-stubs',
        setup(builder) {
            builder.onResolve({ filter: /^obsidian$/ }, () => ({
                path: 'obsidian',
                namespace: 'markdb-test-obsidian',
            }));
            builder.onLoad({ filter: /.*/, namespace: 'markdb-test-obsidian' }, () => ({
                contents: 'export function normalizePath(value) { return value.split(String.fromCharCode(92)).join("/").split("/").filter(part => part && part !== ".").join("/"); }',
                loader: 'js',
            }));
            builder.onResolve({ filter: /^@\// }, (args) => ({
                path: args.path === '@/utils'
                    ? path.resolve(root, 'src/utils/index.ts')
                    : path.resolve(root, 'src', args.path.slice(2)),
            }));
        },
    }],
});
const { FileStream, MarkDb, MarkDbError } = await import(
    `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`,
);

class MemoryAdapter {
    files = new Map();
    directories = new Set();
    calls = new Map();
    failures = new Map();
    failChunkWrite = false;

    failNext(method, error = new Error(`Injected ${method} failure`)) {
        this.failures.set(method, error);
    }
    record(method) {
        this.calls.set(method, (this.calls.get(method) ?? 0) + 1);
        if (this.failures.has(method)) {
            const error = this.failures.get(method);
            this.failures.delete(method);
            throw error;
        }
    }
    async exists(path) { this.record('exists'); return this.files.has(path) || this.directories.has(path); }
    async read(path) {
        this.record('read');
        if (!this.files.has(path)) throw new Error(`Missing file: ${path}`);
        return this.files.get(path);
    }
    async write(path, value) { this.record('write'); this.files.set(path, value); }
    async append(path, value) { this.record('append'); this.files.set(path, `${this.files.get(path) ?? ''}${value}`); }
    async mkdir(path) { this.record('mkdir'); this.directories.add(path); }
    async list(path) {
        this.record('list');
        return {
            files: [...this.files.keys()].filter((file) => file.startsWith(`${path}/`)),
            folders: [],
        };
    }
    async readBinary(path) {
        const value = await this.read(path);
        if (value instanceof ArrayBuffer) return value.slice(0);
        if (ArrayBuffer.isView(value)) {
            return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
        }
        return new TextEncoder().encode(value).buffer;
    }
    async writeBinary(path, value) {
        this.record('writeBinary');
        if (this.failChunkWrite && path.includes('/chunks/')) {
            this.failChunkWrite = false;
            throw new Error('Injected chunk write failure');
        }
        this.files.set(path, value);
    }
    async trashSystem(path) { this.record('trashSystem'); this.files.delete(path); return true; }
    async trashLocal(path) { this.record('trashLocal'); this.files.delete(path); }
    async remove(path) {
        this.record('remove');
        this.files.delete(path);
        this.directories.delete(path);
        for (const key of this.files.keys()) if (key.startsWith(`${path}/`)) this.files.delete(key);
        for (const key of this.directories) if (key.startsWith(`${path}/`)) this.directories.delete(key);
    }
}

async function assertMarkDbError(operation, code) {
    await assert.rejects(operation, (error) => {
        assert.ok(error instanceof MarkDbError);
        assert.equal(error.code, code);
        return true;
    });
}

test('FileStream reads, writes, validates ranges, and recovers an interrupted chunk write', async () => {
    const adapter = new MemoryAdapter();
    const stream = new FileStream(adapter, 'OnePlugin/database/stream');
    const value = `${'a'.repeat(70_000)}🙂tail`;

    await stream.write(value);

    assert.equal(await stream.read(), value);
    assert.equal(await stream.read(69_999, 6), 'a🙂t');
    assert.ok([...adapter.files.keys()].filter((path) => path.includes('/chunks/')).length > 1);
    await assert.rejects(() => stream.read(-1, 1), /Invalid stream offset/);
    await assert.rejects(() => stream.read(0, -1), /Length must be a non-negative/);
    await assert.rejects(() => stream.read(70_000, 1), /splits a UTF-8 character/);
    assert.equal(await stream.read(0, 0), '');

    const recoveryAdapter = new MemoryAdapter();
    const recovering = new FileStream(recoveryAdapter, 'OnePlugin/database/recovery');
    adapter.failChunkWrite = false;
    recoveryAdapter.failChunkWrite = true;
    await assert.rejects(() => recovering.write('recovered 🙂 value'), /Failed to write chunk/);
    assert.equal(await new FileStream(recoveryAdapter, 'OnePlugin/database/recovery').read(), 'recovered 🙂 value');
    assert.equal(await recoveryAdapter.exists('OnePlugin/database/recovery/.wal/filestream.wal'), false);
});

test('FileStream workflow matches a byte-oriented reference stream across sequential operations', async () => {
    const adapter = new MemoryAdapter();
    const stream = new FileStream(adapter, 'OnePlugin/database/workflow');
    const encoder = new TextEncoder();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let expected = `${'x'.repeat(65_535)}🙂tail`;

    const assertMatches = async () => {
        assert.equal(await stream.read(), expected);
        assert.equal(await stream.getOffset(), encoder.encode(expected).byteLength);
    };
    const overwrite = (offset, value) => {
        const current = encoder.encode(expected);
        const next = new Uint8Array(Math.max(current.byteLength, offset + encoder.encode(value).byteLength));
        next.set(current);
        next.set(encoder.encode(value), offset);
        expected = decoder.decode(next);
    };
    const insert = (offset, value) => {
        const current = encoder.encode(expected);
        const inserted = encoder.encode(value);
        const next = new Uint8Array(current.byteLength + inserted.byteLength);
        next.set(current.subarray(0, offset));
        next.set(inserted, offset);
        next.set(current.subarray(offset), offset + inserted.byteLength);
        expected = decoder.decode(next);
    };

    await stream.write(expected);
    await assertMatches();

    await stream.write(10, 'MARK');
    overwrite(10, 'MARK');
    await assertMatches();

    const insertOffset = encoder.encode(expected.slice(0, 65_530)).byteLength;
    await stream.shiftWrite(insertOffset, '🙂INSERT🙂');
    insert(insertOffset, '🙂INSERT🙂');
    await assertMatches();

    await stream.append('\nlast line');
    expected += '\nlast line';
    await assertMatches();
    await stream.flush();

    const persisted = new FileStream(adapter, 'OnePlugin/database/workflow');
    console.error('DEBUG', [...adapter.files.entries()].filter(([path]) => path.includes('/chunks/')).map(([path, value]) => { const bytes = new Uint8Array(value); const headerEnd = bytes.indexOf(10) + 1; return [path, bytes.byteLength, headerEnd, [...bytes.slice(headerEnd, headerEnd + 8)], [...bytes.slice(-8)]]; }));
    assert.equal(await persisted.read(), expected);

    await persisted.write('');
    assert.equal(await persisted.read(), '');
    assert.equal(await persisted.getOffset(), 0);
});

test('MarkDB manages independent databases and preserves a sequential mutation workflow', async () => {
    const adapter = new MemoryAdapter();
    const manager = new MarkDb({ adapter }, 'OnePlugin/database');
    await manager.ensureDefaultDatabase();
    const defaultDatabase = await manager.open('oneplugin');
    assert.deepEqual(JSON.parse(await defaultDatabase.read()), {
        version: 1,
        applications: {},
    });
    const notes = await manager.create('notes');
    const archive = await manager.create('archive');
    assert.equal(await manager.open('notes'), notes);
    await assert.rejects(() => manager.create('notes'), /already exists/);
    await assert.rejects(() => manager.create('../notes'), /may contain only/);
    await assert.rejects(() => manager.open('missing'), /does not exist/);

    const changes = [];
    const unsubscribe = notes.onChange(() => changes.push('changed'));
    await notes.write('hello🙂world');
    await notes.insert(5, ' ');
    await notes.replace(6, 4, 'MarkDB');
    await notes.delete(12, 5);
    unsubscribe();
    await notes.write('final🙂value');
    await archive.write('independent');
    assert.equal(await notes.read(), 'final🙂value');
    assert.equal(await notes.read(5, 4), '🙂');
    assert.equal(await archive.read(), 'independent');
    assert.equal(changes.length, 4);
    await assert.rejects(() => notes.read(6, 1), /splits a UTF-8 character/);
    await assert.rejects(() => notes.replace(100, 0, 'x'), /exceeds database content/);

    await manager.flushSave();
    await manager.close('notes');
    assert.equal(await manager.open('notes').then((database) => database.read()), 'final🙂value');
    await manager.delete(archive);
    await assert.rejects(() => manager.open('archive'), /does not exist/);
    await manager.closeManager();

    const reopenedManager = new MarkDb({ adapter }, 'OnePlugin/database');
    assert.equal(await reopenedManager.open('notes').then((database) => database.read()), 'final🙂value');
});

test('MarkDB reopens through FileStream recovery after persistence is interrupted', async () => {
    const adapter = new MemoryAdapter();
    const manager = new MarkDb({ adapter }, 'OnePlugin/database');
    const database = await manager.create('recovery');
    await database.write('durable 🙂 value');
    adapter.failChunkWrite = true;
    await assert.rejects(() => database.flush(), /Failed to write chunk/);

    const recovered = await new MarkDb({ adapter }, 'OnePlugin/database').open('recovery');
    assert.equal(await recovered.read(), 'durable 🙂 value');
    assert.equal(await adapter.exists('OnePlugin/database/databases/recovery/.wal/filestream.wal'), false);
});

test('MarkDb rejects unsafe roots and invalid database names before storage access', async () => {
    const adapter = new MemoryAdapter();

    for (const root of ['', '/', '../database', '.private/db', 'database/../other']) {
        assert.throws(() => new MarkDb({ adapter }, root), (error) => {
            assert.ok(error instanceof MarkDbError);
            assert.equal(error.code, 'INVALID_ARGUMENT');
            return true;
        });
    }

    const manager = new MarkDb({ adapter }, 'valid/database');
    await assertMarkDbError(manager.create('invalid/name'), 'INVALID_ARGUMENT');
    await assertMarkDbError(manager.open('with space'), 'INVALID_ARGUMENT');
    assert.equal(adapter.calls.get('exists') ?? 0, 0);
});

test('MarkDb initialization wraps adapter failures and retries successfully', async (t) => {
    await t.test('exists failure', async () => {
        const adapter = new MemoryAdapter();
        const manager = new MarkDb({ adapter }, 'retry/exists');
        const cause = new Error('exists unavailable');
        adapter.failNext('exists', cause);

        await assert.rejects(manager.initialize(), (error) => {
            assert.ok(error instanceof MarkDbError);
            assert.equal(error.code, 'IO_ERROR');
            assert.equal(error.cause, cause);
            return true;
        });
        await manager.initialize();
        assert.equal(adapter.directories.has('retry/exists/databases'), true);
    });

    await t.test('mkdir failure', async () => {
        const adapter = new MemoryAdapter();
        const manager = new MarkDb({ adapter }, 'retry/mkdir');
        adapter.failNext('mkdir');

        await assertMarkDbError(manager.initialize(), 'IO_ERROR');
        await manager.initialize();
        assert.equal(adapter.directories.has('retry/mkdir/databases'), true);
    });
});

test('concurrent initialize, create, and open calls preserve one managed instance', async () => {
    const adapter = new MemoryAdapter();
    const manager = new MarkDb({ adapter }, 'concurrent/database');

    await Promise.all(Array.from({ length: 8 }, () => manager.initialize()));
    assert.equal(adapter.calls.get('mkdir'), 2);

    const createResults = await Promise.allSettled(
        Array.from({ length: 8 }, () => manager.create('shared')),
    );
    const created = createResults.filter((result) => result.status === 'fulfilled');
    const rejected = createResults.filter((result) => result.status === 'rejected');
    assert.equal(created.length, 1);
    assert.equal(rejected.length, 7);
    for (const result of rejected) {
        assert.ok(result.reason instanceof MarkDbError);
        assert.equal(result.reason.code, 'ALREADY_EXISTS');
    }

    const opened = await Promise.all(Array.from({ length: 8 }, () => manager.open('shared')));
    assert.ok(opened.every((database) => database === created[0].value));
    await manager.closeManager();
});

test('MarkDb maps create and delete adapter failures to IO_ERROR and allows retry', async () => {
    const adapter = new MemoryAdapter();
    const manager = new MarkDb({ adapter }, 'io/database');
    const writeCause = new Error('metadata write unavailable');
    adapter.failNext('write', writeCause);

    await assert.rejects(manager.create('notes'), (error) => {
        assert.ok(error instanceof MarkDbError);
        assert.equal(error.code, 'IO_ERROR');
        assert.equal(error.cause, writeCause);
        return true;
    });

    const notes = await manager.create('notes');
    await notes.write('persist before delete');
    const removeCause = new Error('database removal unavailable');
    adapter.failNext('remove', removeCause);

    await assert.rejects(manager.delete(notes), (error) => {
        assert.ok(error instanceof MarkDbError);
        assert.equal(error.code, 'IO_ERROR');
        assert.equal(error.cause, removeCause);
        return true;
    });
    assert.equal(await manager.open('notes'), notes);

    await manager.delete(notes);
    await assertMarkDbError(manager.open('notes'), 'NOT_FOUND');
    await manager.closeManager();
});

test('failed close retains the managed handle and pending value for retry', async () => {
    const adapter = new MemoryAdapter();
    const manager = new MarkDb({ adapter }, 'close/retry');
    const database = await manager.create('notes');
    await database.write('retry the close');
    adapter.failChunkWrite = true;

    await assertMarkDbError(manager.close(database), 'IO_ERROR');
    assert.equal(await manager.open('notes'), database);
    assert.equal(database.isDirty, true);

    await manager.close(database);
    assert.equal(database.isDirty, false);
    const reopened = await manager.open('notes');
    assert.notEqual(reopened, database);
    assert.equal(await reopened.read(), 'retry the close');
    await manager.closeManager();
});

test('ensureDefaultDatabase rejects malformed JSON and invalid schema', async (t) => {
    const invalidValues = [
        ['malformed JSON', '{'],
        ['missing version', '{"applications":{}}'],
        ['array applications', '{"version":1,"applications":[]}'],
        ['array top-level value', '[]'],
    ];

    for (const [label, invalidValue] of invalidValues) {
        await t.test(label, async () => {
            const adapter = new MemoryAdapter();
            const manager = new MarkDb({ adapter }, 'default-validation');
            const database = await manager.create('oneplugin');
            await database.write(invalidValue);
            await database.flush();

            await assertMarkDbError(
                new MarkDb({ adapter }, 'default-validation').ensureDefaultDatabase(),
                'CORRUPTED_DATA',
            );
            await manager.closeManager();
        });
    }
});

test('database byte ranges validate edge offsets with pending text', async () => {
    const manager = new MarkDb({ adapter: new MemoryAdapter() }, 'ranges/database');
    const database = await manager.create('ranges');
    const value = 'A¢€😀Z';
    await database.write(value);
    const encoder = new TextEncoder();

    assert.equal(await database.read(0, 0), '');
    assert.equal(await database.read(encoder.encode(value).byteLength), '');
    assert.equal(await database.read(1, 2), '¢');

    for (const [start, length] of [
        [-1, 1],
        [0, -1],
        [1.5, 1],
        [Number.NaN, 1],
        [encoder.encode(value).byteLength + 1, 0],
        [2, 1],
    ]) {
        await assertMarkDbError(database.read(start, length), 'INVALID_ARGUMENT');
    }

    await manager.closeManager();
});
