/* eslint-disable import/no-nodejs-modules */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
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
});
const { FileStream, MarkDb } = await import(
    `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`,
);

class MemoryAdapter {
    files = new Map();
    directories = new Set();

    async exists(path) { return this.files.has(path) || this.directories.has(path); }
    async read(path) {
        if (!this.files.has(path)) throw new Error(`Missing file: ${path}`);
        return this.files.get(path);
    }
    async write(path, value) { this.files.set(path, value); }
    async append(path, value) { this.files.set(path, `${this.files.get(path) ?? ''}${value}`); }
    async mkdir(path) { this.directories.add(path); }
    async remove(path) {
        this.files.delete(path);
        this.directories.delete(path);
        for (const key of this.files.keys()) if (key.startsWith(`${path}/`)) this.files.delete(key);
        for (const key of this.directories) if (key.startsWith(`${path}/`)) this.directories.delete(key);
    }
}

test('FileStream chunks UTF-8 data, preserves logical reads, and stages its index', async () => {
    const adapter = new MemoryAdapter();
    const stream = new FileStream(adapter, 'OnePlugin/database/stream');
    const value = `${'a'.repeat(70_000)}🙂tail`;

    await stream.write(value);

    assert.equal(await stream.read(), value);
    assert.equal(await stream.read(69_999, 6), 'a🙂t');
    assert.match(await adapter.read('OnePlugin/database/stream/index.md'), /FILESTREAM-INDEX \| v1/);
    assert.ok([...adapter.files.keys()].filter((path) => path.includes('/chunks/')).length > 1);
});

test('MarkDB shares instances, writes through its WAL, and recovers prepared work', async () => {
    const adapter = new MemoryAdapter();
    const manager = new MarkDb({ adapter }, 'OnePlugin/database');
	await manager.ensureDefaultDatabase();
	const defaultDatabase = await manager.open('oneplugin');
    assert.deepEqual(JSON.parse(await defaultDatabase.read()), {
        version: 1,
        applications: {},
    });
    const database = await manager.create('hobbies');

    assert.equal(await manager.open('hobbies'), database);
    await database.write('first');
    await manager.flushSave();
    assert.equal(await database.read(), 'first');
    assert.equal(await adapter.exists('OnePlugin/database/.wal/hobbies.wal'), false);

    await adapter.write('OnePlugin/database/.wal/hobbies.wal', [
        'MARKDB-WAL: v1',
        '1 | 018f0000-0000-7000-8000-000000000000 | UPDATE | recovered\\nvalue',
        '2 | 018f0000-0000-7000-8000-000000000000 | PREPARE | ',
        '',
    ].join('\n'));
    await manager.close('hobbies');

    const recovered = await manager.open('hobbies');
    assert.equal(await recovered.read(), 'recovered\nvalue');
    assert.equal(await adapter.exists('OnePlugin/database/.wal/hobbies.wal'), false);
});
