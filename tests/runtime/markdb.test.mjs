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
const { FileStream, MarkDb } = await import(
    `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`,
);

class MemoryAdapter {
    files = new Map();
    directories = new Set();
    failChunkWrite = false;

    async exists(path) { return this.files.has(path) || this.directories.has(path); }
    async read(path) {
        if (!this.files.has(path)) throw new Error(`Missing file: ${path}`);
        return this.files.get(path);
    }
    async write(path, value) { this.files.set(path, value); }
    async append(path, value) { this.files.set(path, `${this.files.get(path) ?? ''}${value}`); }
    async mkdir(path) { this.directories.add(path); }
    async list(path) {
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
        if (this.failChunkWrite && path.includes('/chunks/')) {
            this.failChunkWrite = false;
            throw new Error('Injected chunk write failure');
        }
        this.files.set(path, value);
    }
    async trashSystem(path) { this.files.delete(path); return true; }
    async trashLocal(path) { this.files.delete(path); }
    async remove(path) {
        this.files.delete(path);
        this.directories.delete(path);
        for (const key of this.files.keys()) if (key.startsWith(`${path}/`)) this.files.delete(key);
        for (const key of this.directories) if (key.startsWith(`${path}/`)) this.directories.delete(key);
    }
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
