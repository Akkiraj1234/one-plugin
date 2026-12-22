/* eslint-disable import/no-nodejs-modules */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

const bundle = await build({
    stdin: {
        contents: `
            export { IndexManager } from './src/core/markdb/indexmanager';
            export { FileHeader, HEADER_NAMES } from './src/core/markdb/utils';
        `,
        resolveDir: root,
        sourcefile: 'indexmanager-test-entry.ts',
        loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [{
        name: 'indexmanager-test-stubs',
        setup(builder) {
            builder.onResolve({ filter: /^obsidian$/ }, () => ({
                path: 'obsidian',
                namespace: 'indexmanager-test-obsidian',
            }));

            builder.onLoad({
                filter: /.*/,
                namespace: 'indexmanager-test-obsidian',
            }, () => ({
                contents: 'export function normalizePath(value) { return value.split(String.fromCharCode(92)).join("/").split("/").filter(part => part && part !== ".").join("/"); }',
                loader: 'js',
            }));

            builder.onResolve({ filter: /^@\// }, (args) => ({
                path: args.path === '@/utils'
                    ? path.resolve(root, 'src/utils/index.ts')
                    : path.resolve(root, 'src', args.path.slice(2)),
            }));

            builder.onResolve({ filter: /^\.\/index$/ }, (args) => {
                if (!args.importer.endsWith('/src/core/markdb/indexmanager.ts')) {
                    return undefined;
                }

                return {
                    path: 'markdb-version',
                    namespace: 'indexmanager-test-version',
                };
            });

            builder.onLoad({
                filter: /.*/,
                namespace: 'indexmanager-test-version',
            }, () => ({
                contents: 'export const MarkdbVersion = "v1";',
                loader: 'js',
            }));
        },
    }],
});

const bundleUrl = 'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64');
const { IndexManager, FileHeader, HEADER_NAMES } = await import(bundleUrl);

const INDEX_PATH = 'db/index.md';
const CHUNK_SIZE = 65_536;

class MemoryAdapter {
    files = new Map();
    writes = [];
    events = [];

    failRead = undefined;
    failWrite = undefined;

    async exists(file) {
        return this.files.has(file);
    }

    async read(file) {
        if (this.failRead) {
            const error = this.failRead;
            this.failRead = undefined;
            throw error;
        }

        if (!this.files.has(file)) {
            throw new Error(`Missing file: ${file}`);
        }

        return this.files.get(file);
    }

    async write(file, data) {
        this.events.push('adapter.write');
        this.writes.push({ file, data });

        if (this.failWrite) {
            const error = this.failWrite;
            this.failWrite = undefined;
            throw error;
        }

        this.files.set(file, data);
    }
}

class MemoryWAL {
    records = [];
    events = [];

    header = {
        version: 'v1',
        commitId: 'commit-1',
    };

    failGet = undefined;
    failRead = undefined;
    failAppend = undefined;

    async get() {
        this.events.push('wal.get');

        if (this.failGet) {
            const error = this.failGet;
            this.failGet = undefined;
            throw error;
        }

        const records = this.records.map(record => ({ ...record }));

        return {
            getHeader: () => ({ ...this.header }),

            read: async () => {
                if (this.failRead) {
                    const error = this.failRead;
                    this.failRead = undefined;
                    throw error;
                }

                return records;
            },

            close: async () => {
                this.events.push('wal.close');
            },
        };
    }

    async append(record) {
        this.events.push('wal.append');

        if (this.failAppend) {
            const error = this.failAppend;
            this.failAppend = undefined;
            throw error;
        }

        this.records.push({ ...record });
    }
}

const createManager = (adapter, wal, indexPath = INDEX_PATH) => new IndexManager(
    indexPath,
    adapter,
    wal,
);

const createIndexFile = (entries) => {
    const header = FileHeader.create(
        HEADER_NAMES.INDEX,
        'v1',
        'commit-1',
    ).serialize();

    return header + entries;
};


// -----------------------------------------------------------------------------
// Adding and querying
// -----------------------------------------------------------------------------

void test('IndexManager adds indexes and supports chunk and offset lookups', async () => {
    const manager = createManager(new MemoryAdapter(), new MemoryWAL());

    await manager.addIndex('first', {
        chunkId: 'chunk-a',
        offset: 0,
    });

    await manager.addIndex('second', {
        chunkId: 'chunk-a',
        offset: CHUNK_SIZE - 1,
    });

    await manager.addIndex('third', {
        chunkId: 'chunk-b',
        offset: 0,
    });

    assert.deepEqual(manager.getIndex('first'), {
        chunkId: 'chunk-a',
        offset: 0,
    });

    assert.deepEqual(manager.getIndex('missing'), undefined);

    assert.deepEqual(
        manager.getIndexesByChunk('chunk-a'),
        ['first', 'second'],
    );

    assert.deepEqual(
        manager.getIndexesByChunk('chunk-b'),
        ['third'],
    );

    assert.deepEqual(
        manager.getIndexesByChunk('missing'),
        [],
    );

    assert.deepEqual(
        manager.getIndexesByOffset('chunk-a', 0),
        ['first'],
    );

    assert.deepEqual(
        manager.getIndexesByOffset('chunk-a', CHUNK_SIZE - 1),
        ['second'],
    );

    // An identical offset in another chunk must not match.
    assert.deepEqual(
        manager.getIndexesByOffset('chunk-a', 0),
        ['first'],
    );

    assert.deepEqual(
        manager.getIndexesByOffset('chunk-a', 10),
        [],
    );
});

void test('IndexManager returns copies instead of exposing internal state', async () => {
    const manager = createManager(new MemoryAdapter(), new MemoryWAL());

    await manager.addIndex('first', {
        chunkId: 'chunk-a',
        offset: 10,
    });

    const position = manager.getIndex('first');
    position.offset = 999;

    const names = manager.getIndexesByChunk('chunk-a');
    names.push('injected');

    assert.deepEqual(manager.getIndex('first'), {
        chunkId: 'chunk-a',
        offset: 10,
    });

    assert.deepEqual(
        manager.getIndexesByChunk('chunk-a'),
        ['first'],
    );
});

void test('IndexManager rejects invalid and duplicate indexes', async () => {
    const manager = createManager(new MemoryAdapter(), new MemoryWAL());

    const invalidEntries = [
        ['', { chunkId: 'chunk-a', offset: 0 }],
        ['   ', { chunkId: 'chunk-a', offset: 0 }],
        ['missing-chunk', { chunkId: '', offset: 0 }],
        ['whitespace-chunk', { chunkId: '   ', offset: 0 }],
        ['negative-offset', { chunkId: 'chunk-a', offset: -1 }],
        ['fractional-offset', { chunkId: 'chunk-a', offset: 1.5 }],
        ['end-offset', { chunkId: 'chunk-a', offset: CHUNK_SIZE }],
        ['large-offset', { chunkId: 'chunk-a', offset: CHUNK_SIZE + 1 }],
        ['nan-offset', { chunkId: 'chunk-a', offset: NaN }],
        ['infinite-offset', { chunkId: 'chunk-a', offset: Infinity }],
        ['unsafe-offset', { chunkId: 'chunk-a', offset: Number.MAX_SAFE_INTEGER + 1 }],
    ];

    for (const [name, position] of invalidEntries) {
        await assert.rejects(
            manager.addIndex(name, position),
            { code: 'INVALID_ARGUMENT' },
            `Expected "${name}" to be rejected`,
        );
    }

    await manager.addIndex('unique', {
        chunkId: 'chunk-a',
        offset: 0,
    });

    await assert.rejects(
        manager.addIndex('unique', {
            chunkId: 'chunk-b',
            offset: 1,
        }),
        { code: 'ALREADY_EXISTS' },
    );
});


// -----------------------------------------------------------------------------
// Saving and serialization
// -----------------------------------------------------------------------------

void test('IndexManager writes each add to WAL and saves the snapshot with the WAL commit ID', async () => {
    const adapter = new MemoryAdapter();
    const wal = new MemoryWAL();
    adapter.events = wal.events;
    const manager = createManager(adapter, wal);

    await manager.addIndex('first', {
        chunkId: 'chunk-a',
        offset: 12,
    });

    await manager.addIndex('second', {
        chunkId: 'chunk-b',
        offset: 25,
    });

    assert.equal(adapter.writes.length, 0);
    assert.equal(wal.records.length, 2);
    assert.deepEqual(wal.records.map(record => [record.type, record.action, record.path]), [
        ['filestream-index', 'CREATE', 'first'],
        ['filestream-index', 'CREATE', 'second'],
    ]);

    await manager.saveIndex();

    assert.equal(wal.records.length, 2);

    assert.equal(adapter.writes.length, 1);
    assert.ok(wal.events.includes('wal.get'));
    assert.ok(wal.events.lastIndexOf('wal.append') < wal.events.indexOf('adapter.write'));

    const headerLine = adapter.writes[0].data.split('\n')[0];
    const header = FileHeader.parse(headerLine);

    assert.equal(header.name, HEADER_NAMES.INDEX);
    assert.equal(header.commitID, 'commit-1');

    // INDEX headers do not store physical file size.
    assert.equal(header.fileSize, undefined);
});

void test('IndexManager does not save an empty or unchanged index', async () => {
    const adapter = new MemoryAdapter();
    const wal = new MemoryWAL();
    const manager = createManager(adapter, wal);

    await manager.saveIndex();

    assert.equal(wal.records.length, 0);
    assert.equal(adapter.writes.length, 0);

    await manager.addIndex('first', {
        chunkId: 'chunk-a',
        offset: 10,
    });

    assert.equal(wal.records.length, 1);
    await manager.saveIndex();
    assert.equal(adapter.writes.length, 1);

    await manager.saveIndex();

    assert.equal(wal.records.length, 1);
    assert.equal(adapter.writes.length, 1);
});

void test('IndexManager preserves special characters and Unicode during serialization', async () => {
    const adapter = new MemoryAdapter();
    const wal = new MemoryWAL();
    const writer = createManager(adapter, wal);

    const name = 'note|name\\segment\nline\r雪🙂';
    const chunkId = 'chunk|id\\segment\n雪🧩';

    await writer.addIndex(name, {
        chunkId,
        offset: 42,
    });

    await writer.saveIndex();

    const reader = createManager(adapter, new MemoryWAL());
    await reader.loadIndex();

    assert.deepEqual(reader.getIndex(name), {
        chunkId,
        offset: 42,
    });

    assert.deepEqual(reader.getIndexesByChunk(chunkId), [name]);
});

void test('IndexManager parses valid entries and rejects malformed index data', async () => {
    const header = createIndexFile('');

    const invalidPayloads = [
        'only-two-fields | chunk-a\n',
        'name | chunk-a | 1 | extra-field\n',
        'name | chunk-a | -1\n',
        'name | chunk-a | 1.5\n',
        `name | chunk - a | ${CHUNK_SIZE}\n`,
        'same | chunk-a | 1\nsame | chunk-b | 2\n',
    ];

    for (const payload of invalidPayloads) {
        const adapter = new MemoryAdapter();
        const wal = new MemoryWAL();

        adapter.files.set(INDEX_PATH, header + payload);

        const manager = createManager(adapter, wal);

        await assert.rejects(
            manager.loadIndex(),
            { code: 'CORRUPTED_DATA' },
            `Expected malformed payload to be rejected: ${payload}`,
        );
    }
});

void test('IndexManager rejects an invalid index header and unsupported version', async () => {
    const invalidHeaders = [
        'NOT_AN_INDEX | v1 | commit-1\n',
        'FILESTREAM-INDEX | v2 | commit-1\n',
    ];

    for (const content of invalidHeaders) {
        const adapter = new MemoryAdapter();
        const manager = createManager(adapter, new MemoryWAL());

        adapter.files.set(INDEX_PATH, content);

        const expectedCode = content.includes('v2')
            ? 'UNSUPPORTED_OPERATION'
            : 'CORRUPTED_DATA';

        await assert.rejects(
            manager.loadIndex(),
            { code: expectedCode },
        );
    }
});


// -----------------------------------------------------------------------------
// Loading
// -----------------------------------------------------------------------------

void test('IndexManager loads indexes from the physical index file', async () => {
    const adapter = new MemoryAdapter();
    const wal = new MemoryWAL();

    const writer = createManager(adapter, wal);

    await writer.addIndex('saved', {
        chunkId: 'chunk-a',
        offset: 25,
    });

    await writer.addIndex('another', {
        chunkId: 'chunk-b',
        offset: 50,
    });

    await writer.saveIndex();

    // Loading comes from the physical file, not WAL replay.
    wal.records = [];

    const reader = createManager(adapter, wal);
    await reader.loadIndex();

    assert.deepEqual(reader.getIndex('saved'), {
        chunkId: 'chunk-a',
        offset: 25,
    });

    assert.deepEqual(reader.getIndex('another'), {
        chunkId: 'chunk-b',
        offset: 50,
    });

    assert.deepEqual(
        reader.getIndexesByChunk('chunk-a'),
        ['saved'],
    );

    assert.deepEqual(
        reader.getIndexesByChunk('chunk-b'),
        ['another'],
    );
});

void test('IndexManager starts empty without a physical index file and does not load WAL', async () => {
    const wal = new MemoryWAL();
    const manager = createManager(new MemoryAdapter(), wal);

    await manager.loadIndex();

    assert.equal(manager.getIndex('missing'), undefined);
    assert.deepEqual(manager.getIndexesByChunk('missing'), []);
    assert.equal(wal.events.includes('wal.get'), false);
});

void test('IndexManager wraps physical index read failures as IO errors', async () => {
    const adapter = new MemoryAdapter();
    const manager = createManager(adapter, new MemoryWAL());

    adapter.files.set(
        INDEX_PATH,
        createIndexFile('entry | chunk-a | 1\n'),
    );

    adapter.failRead = new Error('Read failed');

    await assert.rejects(
        manager.loadIndex(),
        { code: 'IO_ERROR' },
    );
});


// -----------------------------------------------------------------------------
// Persistence failure handling
// -----------------------------------------------------------------------------

void test('IndexManager does not buffer an index when its WAL append fails', async () => {
    const adapter = new MemoryAdapter();
    const wal = new MemoryWAL();
    const manager = createManager(adapter, wal);

    wal.failAppend = new Error('WAL append failed');

    await assert.rejects(manager.addIndex('first', {
        chunkId: 'chunk-a',
        offset: 10,
    }), { code: 'IO_ERROR' });

    assert.equal(adapter.writes.length, 0);
    assert.equal(adapter.files.has(INDEX_PATH), false);
    assert.equal(wal.records.length, 0);
    assert.equal(manager.getIndex('first'), undefined);
});

void test('IndexManager can retry adding after WAL append fails', async () => {
    const adapter = new MemoryAdapter();
    const wal = new MemoryWAL();
    const manager = createManager(adapter, wal);

    wal.failAppend = new Error('Temporary WAL failure');

    await assert.rejects(
        manager.addIndex('first', { chunkId: 'chunk-a', offset: 10 }),
        { code: 'IO_ERROR' },
    );

    await manager.addIndex('first', { chunkId: 'chunk-a', offset: 10 });
    await manager.saveIndex();

    assert.equal(wal.records.length, 1);
    assert.equal(adapter.writes.length, 1);

    assert.deepEqual(
        manager.getIndex('first'),
        { chunkId: 'chunk-a', offset: 10 },
    );
});

void test('IndexManager keeps buffered indexes retryable after physical write fails', async () => {
    const adapter = new MemoryAdapter();
    const wal = new MemoryWAL();
    const manager = createManager(adapter, wal);

    await manager.addIndex('recoverable', {
        chunkId: 'chunk-a',
        offset: 32,
    });

    adapter.failWrite = new Error('Physical write failed');

    await assert.rejects(
        manager.saveIndex(),
        { code: 'IO_ERROR' },
    );

    assert.equal(wal.records.length, 1);
    assert.equal(adapter.files.has(INDEX_PATH), false);

    // The original in-memory buffer remains dirty and retryable.
    await manager.saveIndex();

    assert.equal(wal.records.length, 1);
    assert.equal(adapter.files.has(INDEX_PATH), true);
});

void test('IndexManager handles WAL reader acquisition failures during save', async () => {
    const adapter = new MemoryAdapter();
    const wal = new MemoryWAL();
    const manager = createManager(adapter, wal);

    await manager.addIndex('first', {
        chunkId: 'chunk-a',
        offset: 10,
    });

    wal.failGet = new Error('WAL reader unavailable');

    await assert.rejects(
        manager.saveIndex(),
        { code: 'IO_ERROR' },
    );

    assert.equal(wal.records.length, 1);
    assert.equal(adapter.writes.length, 0);
});


// -----------------------------------------------------------------------------
// FileHeader
// -----------------------------------------------------------------------------

void test('FileHeader creates and serializes the three header types correctly', () => {
    const chunkHeader = FileHeader.create(
        HEADER_NAMES.CHUNK,
        'v1',
        'commit-1',
        128,
    );

    const indexHeader = FileHeader.create(
        HEADER_NAMES.INDEX,
        'v1',
        'commit-1',
    );

    const walHeader = FileHeader.create(
        HEADER_NAMES.WAL,
        'v1',
        'commit-1',
    );

    assert.equal(chunkHeader.fileSize, 128);
    assert.equal(indexHeader.fileSize, undefined);
    assert.equal(walHeader.fileSize, undefined);

    assert.equal(chunkHeader.serialize().trim().split(' | ').length, 4);
    assert.equal(indexHeader.serialize().trim().split(' | ').length, 3);
    assert.equal(walHeader.serialize().trim().split(' | ').length, 3);

    assert.equal(
        FileHeader.parse(chunkHeader.serialize()).fileSize,
        128,
    );

    assert.equal(
        FileHeader.parse(indexHeader.serialize()).fileSize,
        undefined,
    );

    assert.equal(
        FileHeader.parse(walHeader.serialize()).fileSize,
        undefined,
    );
});

void test('FileHeader requires fileSize only for CHUNK headers', () => {
    assert.throws(
        () => FileHeader.create(
            HEADER_NAMES.CHUNK,
            'v1',
            'commit-1',
        ),
        { code: 'INVALID_ARGUMENT' },
    );

    assert.throws(
        () => FileHeader.create(
            HEADER_NAMES.INDEX,
            'v1',
            'commit-1',
            128,
        ),
        { code: 'INVALID_ARGUMENT' },
    );

    assert.throws(
        () => FileHeader.create(
            HEADER_NAMES.WAL,
            'v1',
            'commit-1',
            128,
        ),
        { code: 'INVALID_ARGUMENT' },
    );
});

void test('FileHeader rejects invalid field counts and invalid file sizes', () => {
    const invalidHeaders = [
        'INDEX_HEADER | v1',
        'INDEX_HEADER | v1 | 128 | commit-1',
        'CHUNK_HEADER | v1 | commit-1',
        'MARKDB-WAL | v1 | 128 | commit-1',
        'CHUNK_HEADER | v1 | -1 | commit-1',
        'CHUNK_HEADER | v1 | 1.5 | commit-1',
        'CHUNK_HEADER | v1 | 9007199254740992 | commit-1',
    ];

    for (const header of invalidHeaders) {
        assert.throws(
            () => FileHeader.parse(header),
            undefined,
            `Expected invalid header to be rejected: ${header}`,
        );
    }
});

void test('FileHeader validates CHUNK size and size-less INDEX and WAL headers', () => {
    const chunkHeader = FileHeader.create(
        HEADER_NAMES.CHUNK,
        'v1',
        'commit-1',
        128,
    );

    const indexHeader = FileHeader.create(
        HEADER_NAMES.INDEX,
        'v1',
        'commit-1',
    );

    const walHeader = FileHeader.create(
        HEADER_NAMES.WAL,
        'v1',
        'commit-1',
    );

    assert.doesNotThrow(() => {
        chunkHeader.validate(HEADER_NAMES.CHUNK, 'v1', 128);
    });

    assert.throws(
        () => chunkHeader.validate(HEADER_NAMES.CHUNK, 'v1', 129),
        { code: 'CORRUPTED_DATA' },
    );

    assert.doesNotThrow(() => {
        indexHeader.validate(HEADER_NAMES.INDEX, 'v1');
    });

    assert.doesNotThrow(() => {
        walHeader.validate(HEADER_NAMES.WAL, 'v1');
    });

    assert.throws(
        () => indexHeader.validate(HEADER_NAMES.INDEX, 'v1', 128),
        { code: 'INVALID_ARGUMENT' },
    );

    assert.throws(
        () => walHeader.validate(HEADER_NAMES.WAL, 'v1', 128),
        { code: 'INVALID_ARGUMENT' },
    );

    assert.throws(
        () => indexHeader.validate(HEADER_NAMES.INDEX, 'v2'),
        { code: 'UNSUPPORTED_OPERATION' },
    );
});