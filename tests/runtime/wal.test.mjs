/* eslint-disable import/no-nodejs-modules */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const bundle = await build({
    stdin: {
        contents: "export { MarkDbWAL, MarkDbWALReader } from './src/core/markdb/wal';",
        resolveDir: root,
        sourcefile: 'wal-test-entry.ts',
        loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [{
        name: 'obsidian-wal-test-stub',
        setup(build) {
            build.onResolve({ filter: /\/index$/ }, (args) => {
                if (args.importer.endsWith('/src/core/markdb/wal.ts')) {
                    return {
                        path: 'markdb-version',
                        namespace: 'wal-test-version',
                    };
                }
                return undefined;
            });
            build.onLoad({ filter: /.*/, namespace: 'wal-test-version' }, () => ({
                contents: `export const MarkdbVersion = "v1";`,
                loader: 'js',
            }));

            build.onResolve({ filter: /^obsidian$/ }, () => ({
                path: 'obsidian',
                namespace: 'obsidian-wal-test-stub',
            }));
            build.onLoad({ filter: /.*/, namespace: 'obsidian-wal-test-stub' }, () => ({
                contents: `
                    export function normalizePath(path) {
                        const absolute = path.startsWith('/');
                        const parts = path.replaceAll('\\\\', '/').split('/');
                        const normalized = [];
                        for (const part of parts) {
                            if (part && part !== '.') normalized.push(part);
                        }
                        const result = normalized.join('/');
                        return absolute ? \`/\${result}\` : result;
                    }
                    export class Plugin {}
                    export class PluginSettingTab {}
                    export class Setting {}
                    export class Notice {}
                `,
                loader: 'js',
            }));
        },
    }],
});

const { MarkDbWAL, MarkDbWALReader } = await import(
    `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`,
);

class MemoryAdapter {
    constructor() {
        this.files = new Map();
        this.directories = new Set();
        this.failRead = false;
        this.failWrite = false;
        this.failAppend = false;
        this.failMkdir = false;
        this.failTrashSystem = false;
        this.failTrashLocal = false;
        this.systemTrashResult = true;
        this.systemTrashCalls = [];
        this.localTrashCalls = [];
    }

    async exists(path) {
        return this.files.has(path) || this.directories.has(path);
    }

    async read(path) {
        if (this.failRead) throw new Error('read failed');
        if (!this.files.has(path)) throw new Error(`missing: ${path}`);
        return this.files.get(path);
    }

    async write(path, value) {
        if (this.failWrite) throw new Error('write failed');
        this.files.set(path, value);
    }

    async append(path, value) {
        if (this.failAppend) throw new Error('append failed');
        this.files.set(path, `${this.files.get(path) ?? ''}${value}`);
    }

    async mkdir(path) {
        if (this.failMkdir) throw new Error('mkdir failed');
        this.directories.add(path);
    }

    async trashSystem(path) {
        this.systemTrashCalls.push(path);
        if (this.failTrashSystem) throw new Error('system trash failed');
        return this.systemTrashResult;
    }

    async trashLocal(path) {
        this.localTrashCalls.push(path);
        if (this.failTrashLocal) throw new Error('local trash failed');
        this.files.delete(path);
        return undefined;
    }
}

async function assertMarkDbError(promise, code, messagePattern) {
    await assert.rejects(promise, (error) => {
        assert.equal(error?.code, code);
        if (messagePattern) assert.match(error?.message ?? '', messagePattern);
        return true;
    });
}

void test('WAL create writes a valid v1 header and opens a usable instance', async () => {
    const adapter = new MemoryAdapter();
    const wal = new MarkDbWAL(adapter);

    await wal.create('logs/wal', 'hobbies');

    const content = await adapter.read('logs/wal/hobbies.wal');
    assert.match(content, /^MARKDB-WAL \| v1 \| [^|\n]+\n$/);

    await assertMarkDbError(
        wal.create('logs/wal', 'other'),
        'INVALID_STATE',
        /already open/i,
    );
});

void test('WAL create rejects invalid names and paths', async () => {
    const adapter = new MemoryAdapter();
    const wal = new MarkDbWAL(adapter);

    await assertMarkDbError(wal.create('', 'valid'), 'INVALID_ARGUMENT', /invalid WAL path/i);
    await assertMarkDbError(wal.create('logs', ''), 'INVALID_ARGUMENT', /invalid WAL name/i);
    await assertMarkDbError(wal.create('logs', '../bad'), 'INVALID_ARGUMENT', /invalid WAL name/i);
    await assertMarkDbError(wal.create('/logs', 'bad'), 'INVALID_ARGUMENT', /invalid WAL path/i);
});

void test('WAL create rejects existing files and reports directory and write failures', async () => {
    const existingAdapter = new MemoryAdapter();
    existingAdapter.files.set('logs/existing.wal', 'existing');
    await assertMarkDbError(
        new MarkDbWAL(existingAdapter).create('logs', 'existing'),
        'ALREADY_EXISTS',
        /already exists/i,
    );

    const mkdirAdapter = new MemoryAdapter();
    mkdirAdapter.failMkdir = true;
    await assertMarkDbError(
        new MarkDbWAL(mkdirAdapter).create('missing', 'log'),
        'IO_ERROR',
        /create WAL directory/i,
    );

    const writeAdapter = new MemoryAdapter();
    writeAdapter.directories.add('logs');
    writeAdapter.failWrite = true;
    await assertMarkDbError(
        new MarkDbWAL(writeAdapter).create('logs', 'log'),
        'IO_ERROR',
        /create WAL file/i,
    );
});

void test('WAL append and reader round-trip all actions and escaped fields', async () => {
    const adapter = new MemoryAdapter();
    const wal = new MarkDbWAL(adapter);
    await wal.create('logs', 'records');

    await wal.append({
        type: 'database',
        action: 'CREATE',
        path: 'data|primary\\one',
        data: 'line one\nline two\rend',
    });
    await wal.append({
        type: 'database',
        action: 'UPDATE',
        path: 'hobbies',
        data: 'up|dated\\value',
    });
    await wal.append({
        type: 'database',
        action: 'DELETE',
        path: 'old\\path',
        data: '',
    });

    const reader = await wal.get();
    const records = await reader.read();

    assert.equal(records.length, 3);
    assert.equal(records[0].type, 'database');
    assert.equal(records[0].action, 'CREATE');
    assert.equal(records[0].path, 'data|primary\\one');
    assert.equal(records[0].data, 'line one\nline two\rend');
    assert.equal(records[1].action, 'UPDATE');
    assert.equal(records[1].path, 'hobbies');
    assert.equal(records[1].data, 'up|dated\\value');
    assert.equal(records[2].action, 'DELETE');
    assert.equal(records[2].path, 'old\\path');
    assert.equal(records[2].data, '');
    assert.ok(records.every((record) => Number.isSafeInteger(record.time) && record.time >= 0));

    const header = reader.getHeader();
    assert.equal(header.version, 'v1');
    assert.ok(header.commitId.length > 0);
    assert.equal('time' in header, false);

    header.commitId = 'modified';
    assert.notEqual(reader.getHeader().commitId, 'modified');
});

void test('WAL append and get reject closed state and append reports I/O failures', async () => {
    const adapter = new MemoryAdapter();
    const wal = new MarkDbWAL(adapter);

    await assertMarkDbError(
        wal.append({ type: 'database', action: 'UPDATE', path: 'hobbies', data: 'value' }),
        'INVALID_STATE',
        /not open/i,
    );
    await assertMarkDbError(wal.get(), 'INVALID_STATE', /not open/i);

    await wal.create('logs', 'append');
    adapter.failAppend = true;
    await assertMarkDbError(
        wal.append({ type: 'database', action: 'UPDATE', path: 'hobbies', data: 'value' }),
        'IO_ERROR',
        /append/i,
    );
});

void test('WAL close is idempotent and uses system trash when available', async () => {
    const adapter = new MemoryAdapter();
    const wal = new MarkDbWAL(adapter);
    await wal.create('logs', 'close');

    await wal.close();
    await wal.close();

    assert.deepEqual(adapter.systemTrashCalls, ['logs/close.wal']);
    assert.deepEqual(adapter.localTrashCalls, []);

    await assertMarkDbError(wal.append({ type: 'database', action: 'CREATE', path: 'x', data: '' }), 'INVALID_STATE');
});

void test('WAL close falls back to local trash and reports trash failures', async () => {
    const adapter = new MemoryAdapter();
    adapter.systemTrashResult = false;
    const wal = new MarkDbWAL(adapter);
    await wal.create('logs', 'fallback');

    await wal.close();

    assert.deepEqual(adapter.systemTrashCalls, ['logs/fallback.wal']);
    assert.deepEqual(adapter.localTrashCalls, ['logs/fallback.wal']);

    const failingAdapter = new MemoryAdapter();
    failingAdapter.failTrashSystem = true;
    const failingWal = new MarkDbWAL(failingAdapter);
    await failingWal.create('logs', 'failure');
    await assertMarkDbError(failingWal.close(), 'IO_ERROR', /move WAL to trash/i);
});

void test('WAL reader rejects invalid paths and missing, already-open, and unreadable files', async () => {
    const adapter = new MemoryAdapter();

    await assertMarkDbError(new MarkDbWALReader(adapter).load('/logs/a.wal'), 'INVALID_ARGUMENT', /invalid WAL filepath/i);
    await assertMarkDbError(new MarkDbWALReader(adapter).load('../a.wal'), 'INVALID_ARGUMENT', /invalid WAL filepath/i);
    await assertMarkDbError(new MarkDbWALReader(adapter).load(''), 'INVALID_ARGUMENT', /invalid WAL filepath/i);
    await assertMarkDbError(new MarkDbWALReader(adapter).load('logs/missing.wal'), 'INVALID_ARGUMENT', /does not exist/i);

    adapter.files.set('logs/readable.wal', 'MARKDB-WAL | v1 | commit\n');
    adapter.failRead = true;
    await assertMarkDbError(new MarkDbWALReader(adapter).load('logs/readable.wal'), 'IO_ERROR', /failed to load/i);
});

void test('WAL reader cannot load twice, read after close, or expose closed header', async () => {
    const adapter = new MemoryAdapter();
    adapter.files.set('logs/reader.wal', 'MARKDB-WAL | v1 | commit-id\n');
    const reader = new MarkDbWALReader(adapter);

    await reader.load('logs/reader.wal');
    await assertMarkDbError(reader.load('logs/reader.wal'), 'INVALID_STATE', /already open/i);

    await reader.close();
    await assertMarkDbError(reader.read(), 'INVALID_STATE', /not open/i);
    assert.throws(() => reader.getHeader(), (error) => error?.code === 'INVALID_STATE');
});

void test('WAL reader rejects unsupported, malformed, unsafe, and negative headers', async () => {
    const invalidHeaders = [
        'not-a-wal\n',
        'MARKDB-WAL: v1 | commit | 1\n',
        'MARKDB-WAL | v1\n',
        'MARKDB-WAL | v1 | \n',
        'MARKDB-WAL | v1 | commit | 10\n',
    ];

    for (const content of invalidHeaders) {
        const adapter = new MemoryAdapter();
        adapter.files.set('logs/bad.wal', content);
        await assertMarkDbError(
            new MarkDbWALReader(adapter).load('logs/bad.wal'),
            'CORRUPTED_DATA',
            /invalid WAL header/i,
        );
    }

    const unsupportedAdapter = new MemoryAdapter();
    unsupportedAdapter.files.set('logs/unsupported.wal', 'MARKDB-WAL | v2 | commit\n');
    await assertMarkDbError(
        new MarkDbWALReader(unsupportedAdapter).load('logs/unsupported.wal'),
        'UNSUPPORTED_OPERATION',
        /unsupported file version/i,
    );
});

void test('WAL reader rejects malformed records, unsupported actions, unsafe timestamps, and header changes', async () => {
    const malformedContents = [
        'MARKDB-WAL | v1 | commit\nmissing-fields\n',
        'MARKDB-WAL | v1 | commit\n1 | database | REMOVE | path | data\n',
        'MARKDB-WAL | v1 | commit\n-1 | database | UPDATE | path | data\n',
        'MARKDB-WAL | v1 | commit\n9007199254740992 | database | UPDATE | path | data\n',
    ];

    for (const content of malformedContents) {
        const adapter = new MemoryAdapter();
        adapter.files.set('logs/bad-record.wal', content);
        const reader = new MarkDbWALReader(adapter);
        await reader.load('logs/bad-record.wal');
        await assertMarkDbError(reader.read(), 'CORRUPTED_DATA', /invalid WAL record/i);
    }

    const changedAdapter = new MemoryAdapter();
    changedAdapter.files.set('logs/changed.wal', 'MARKDB-WAL | v1 | commit\n1 | database | UPDATE | path | data\n');
    const changedReader = new MarkDbWALReader(changedAdapter);
    await changedReader.load('logs/changed.wal');
    changedAdapter.files.set('logs/changed.wal', 'MARKDB-WAL | v1 | other\n1 | database | UPDATE | path | data\n');
    await assertMarkDbError(changedReader.read(), 'CORRUPTED_DATA', /invalid WAL header/i);
});

void test('WAL reader read and discard report I/O failures and preserve open state', async () => {
    const adapter = new MemoryAdapter();
    adapter.files.set('logs/io.wal', 'MARKDB-WAL | v1 | commit\n');
    const reader = new MarkDbWALReader(adapter);
    await reader.load('logs/io.wal');

    adapter.failRead = true;
    await assertMarkDbError(reader.read(), 'IO_ERROR', /failed to read WAL/i);

    adapter.failRead = false;
    adapter.failTrashSystem = true;
    await assertMarkDbError(reader.discard(), 'IO_ERROR', /failed to discard WAL/i);
    assert.equal(reader.getHeader().commitId, 'commit');

    adapter.failTrashSystem = false;
    await reader.discard();
    await assertMarkDbError(reader.read(), 'INVALID_STATE', /not open/i);
});

void test('WAL reader discard falls back to local trash and rejects closed state', async () => {
    const adapter = new MemoryAdapter();
    adapter.systemTrashResult = false;
    adapter.files.set('logs/discard.wal', 'MARKDB-WAL | v1 | commit\n');
    const reader = new MarkDbWALReader(adapter);

    await assertMarkDbError(reader.discard(), 'INVALID_STATE', /not open/i);
    await reader.load('logs/discard.wal');
    await reader.discard();

    assert.deepEqual(adapter.systemTrashCalls, ['logs/discard.wal']);
    assert.deepEqual(adapter.localTrashCalls, ['logs/discard.wal']);
    await assertMarkDbError(reader.discard(), 'INVALID_STATE', /not open/i);
});
