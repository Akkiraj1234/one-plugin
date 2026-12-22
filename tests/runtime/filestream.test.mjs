import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../.."
);

const jiti = createJiti(import.meta.url, {
    alias: {
        "@": resolve(projectRoot, "src"),

        // Replace the Obsidian package with our Node.js test mock.
        obsidian: resolve(
            projectRoot,
            "tests/runtime/mocks/obsidian.js"
        ),
    },
});

const { FileStream } = await jiti.import(
    resolve(projectRoot, "src/core/markdb/filestream.ts")
);

const { MarkDbWAL } = await jiti.import(
    resolve(projectRoot, "src/core/markdb/wal.ts")
);

const { encodeBytes, decodeBytes } = await jiti.import(
    resolve(projectRoot, "src/core/markdb/filestream.ts")
);

const { FileHeader, HEADER_NAMES } = await jiti.import(
    resolve(projectRoot, "src/core/markdb/utils.ts")
);

const { MarkDbError } = await jiti.import(
    resolve(projectRoot, "src/core/markdb/errors.ts")
);

const { MarkdbVersion } = await jiti.import(
    resolve(projectRoot, "src/core/markdb/index.ts")
);

const CHUNK_SIZE = 65_536;
const CHUNK_LINK_MARKER = new Uint8Array([0xef, 0xb7, 0x90, 0x63]);
const EMPTY_SPACE_MARKER = 0x20;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

class MemoryDataAdapter {
    files = new Map();
    directories = new Set();
    calls = new Map();
    failures = new Map();
    delayedFailures = new Map();
    partialBinaryWrite = null;

    failNext(method, error = new Error(`Simulated ${method} failure`)) {
        this.failures.set(method, error);
    }

    failAfter(method, successfulCalls, error = new Error(`Delayed ${method} failure`)) {
        this.delayedFailures.set(method, { remaining: successfulCalls, error });
    }

    failBinaryWritePartiallyAfter(successfulCalls, bytesToWrite = 1) {
        this.partialBinaryWrite = {
            remaining: successfulCalls,
            bytesToWrite,
            error: new Error("Simulated partial writeBinary failure"),
        };
    }

    record(method) {
        this.calls.set(method, (this.calls.get(method) ?? 0) + 1);
        if (this.failures.has(method)) {
            const error = this.failures.get(method);
            this.failures.delete(method);
            throw error;
        }

        const delayed = this.delayedFailures.get(method);
        if (delayed) {
            if (delayed.remaining === 0) {
                this.delayedFailures.delete(method);
                throw delayed.error;
            }
            delayed.remaining -= 1;
        }
    }

    putFile(path, value) {
        this.files.set(path, value instanceof Uint8Array ? value.slice() : value);
    }

    async exists(path) {
        this.record("exists");
        return this.files.has(path) || this.directories.has(path);
    }

    async mkdir(path) {
        this.record("mkdir");
        this.directories.add(path);
    }

    async list(path) {
        this.record("list");
        const prefix = `${path}/`;
        const files = [];
        const folders = new Set();

        for (const item of this.files.keys()) {
            if (!item.startsWith(prefix)) continue;
            const remainder = item.slice(prefix.length);

            if (!remainder.includes("/")) files.push(item);
            else folders.add(`${prefix}${remainder.split("/")[0]}`);
        }

        for (const directory of this.directories) {
            if (!directory.startsWith(prefix)) continue;
            const remainder = directory.slice(prefix.length);

            if (remainder && !remainder.includes("/")) folders.add(directory);
        }

        return { files, folders: [...folders] };
    }

    async readBinary(path) {
        this.record("readBinary");
        if (!this.files.has(path)) throw new Error(`File not found: ${path}`);

        const value = this.files.get(path);
        const bytes = value instanceof Uint8Array
            ? value
            : encoder.encode(String(value));

        return bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
        );
    }

    async read(path) {
        this.record("read");
        if (!this.files.has(path)) throw new Error(`File not found: ${path}`);

        const value = this.files.get(path);
        return value instanceof Uint8Array ? decoder.decode(value) : String(value);
    }

    async write(path, data) {
        this.record("write");
        this.files.set(path, String(data));
    }

    async append(path, data) {
        this.record("append");
        const previous = this.files.has(path) ? String(this.files.get(path)) : "";
        this.files.set(path, previous + data);
    }

    async remove(path) {
        this.record("remove");
        this.files.delete(path);
    }

    async trashSystem() {
        this.record("trashSystem");
        return false;
    }

    async trashLocal() {
        this.record("trashLocal");
        for (const path of [...this.files.keys()]) {
            if (path.endsWith(".wal")) this.files.delete(path);
        }
    }

    async writeBinary(path, data) {
        const partial = this.partialBinaryWrite;
        if (partial?.remaining === 0) {
            this.partialBinaryWrite = null;
            this.calls.set("writeBinary", (this.calls.get("writeBinary") ?? 0) + 1);
            this.files.set(path, new Uint8Array(data).slice(0, partial.bytesToWrite));
            throw partial.error;
        }
        if (partial) partial.remaining -= 1;

        this.record("writeBinary");
        const bytes = new Uint8Array(data);
        this.files.set(path, bytes.slice());
    }
}

function concatBytes(...arrays) {
    const length = arrays.reduce((sum, bytes) => sum + bytes.byteLength, 0);
    const result = new Uint8Array(length);

    let offset = 0;
    for (const bytes of arrays) {
        result.set(bytes, offset);
        offset += bytes.byteLength;
    }

    return result;
}

function linkedPayload(data, trailingSpaceCount = 8) {
    return concatBytes(
        data,
        CHUNK_LINK_MARKER,
        new Uint8Array(trailingSpaceCount).fill(EMPTY_SPACE_MARKER),
    );
}

function createChunkFile(payload, options = {}) {
    const version = options.version ?? MarkdbVersion;
    const commitId = options.commitId ?? "test-commit";
    let physicalSize = payload.byteLength + 64;
    let header;

    for (let attempt = 0; attempt < 10; attempt += 1) {
        header = FileHeader.create(
            HEADER_NAMES.CHUNK,
            version,
            commitId,
            physicalSize + (options.sizeDelta ?? 0),
        ).serialize();

        const nextSize = encoder.encode(header).byteLength + payload.byteLength;

        if (nextSize === physicalSize) break;
        physicalSize = nextSize;
    }

    header = FileHeader.create(
        HEADER_NAMES.CHUNK,
        version,
        commitId,
        physicalSize + (options.sizeDelta ?? 0),
    ).serialize();

    return concatBytes(encoder.encode(header), payload);
}

function addChunk(adapter, root, id, payload, options = {}) {
    adapter.directories.add(root);
    adapter.directories.add(`${root}/chunks`);

    adapter.putFile(
        `${root}/chunks/${id}.md`,
        options.rawFile ?? createChunkFile(payload, options),
    );
}

async function writeWalRecords(adapter, root, records, name = "filestream") {
    const wal = new MarkDbWAL(adapter);
    await wal.create(`${root}/.wal`, name);
    for (const record of records) await wal.append(record);
    return `${root}/.wal/${name}.wal`;
}

async function createInitializedStream(chunks = [], options = {}) {
    const root = options.root ?? "test-db";
    const adapter = options.adapter ?? new MemoryDataAdapter();

    if (options.rootExists !== false) adapter.directories.add(root);

    if (options.chunksDirectoryExists !== false) {
        adapter.directories.add(`${root}/chunks`);
    }

    for (const chunk of chunks) {
        addChunk(adapter, root, chunk.id, chunk.payload, chunk.options);
    }

    const stream = new FileStream(adapter, root);

    if (options.initialize !== false) {
        await stream.initialize();
    }

    return { adapter, stream, root };
}

function internal(stream) {
    return stream;
}

function getChunkIds(stream) {
    return Array.from(
        { length: internal(stream).chunkManager.length },
        (_, index) => internal(stream).chunkManager.get_id_at(index),
    );
}

function snapshotPendingState(stream) {
    const target = internal(stream);
    return {
        chunkIds: getChunkIds(stream),
        pendingChunks: new Map(
            [...target.pendingChunks].map(([id, bytes]) => [id, bytes.slice()]),
        ),
        pendingDeletes: new Set(target.pendingDeletes),
        cachedChunks: new Map(
            [...target.chunkCache.entries()]
                .filter(([id, bytes]) => typeof id === "string" && bytes !== undefined)
                .map(([id, bytes]) => [id, bytes.slice()]),
        ),
    };
}

function assertPendingStateMatches(stream, expected) {
    const actual = snapshotPendingState(stream);
    assert.deepEqual(actual.chunkIds, expected.chunkIds);
    assert.deepEqual(actual.pendingChunks, expected.pendingChunks);
    assert.deepEqual(actual.pendingDeletes, expected.pendingDeletes);
    assert.deepEqual(actual.cachedChunks, expected.cachedChunks);
}

function assertMarkDbCode(error, code) {
    assert.ok(error instanceof MarkDbError, `Expected MarkDbError, received ${error}`);
    assert.equal(error.code, code);
    return true;
}

async function rejectsWithCode(promise, code) {
    await assert.rejects(promise, (error) => assertMarkDbCode(error, code));
}

function throwsWithCode(callback, code) {
    assert.throws(callback, (error) => assertMarkDbCode(error, code));
}

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

test("initialize creates missing root and chunks directories", async () => {
    const adapter = new MemoryDataAdapter();
    const stream = new FileStream(adapter, "new-db");

    await stream.initialize();

    assert.equal(adapter.directories.has("new-db"), true);
    assert.equal(adapter.directories.has("new-db/chunks"), true);
    assert.equal(adapter.calls.get("list"), 1);
});

test("initialize preserves existing directories", async () => {
    const adapter = new MemoryDataAdapter();
    adapter.directories.add("existing-db");
    adapter.directories.add("existing-db/chunks");

    const stream = new FileStream(adapter, "existing-db");

    await stream.initialize();

    assert.equal(adapter.calls.get("mkdir") ?? 0, 0);
});

test("initialize discovers existing Markdown chunks", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
        { id: "0002", payload: encoder.encode("B") },
    ]);

    assert.equal(internal(stream).getLogicalEOFLocked(), CHUNK_SIZE * 2);
});

test("initialize ignores non-Markdown files", async () => {
    const adapter = new MemoryDataAdapter();

    adapter.directories.add("db");
    adapter.directories.add("db/chunks");
    adapter.putFile("db/chunks/readme.txt", "not a chunk");

    addChunk(adapter, "db", "0001", encoder.encode("A"));

    const stream = new FileStream(adapter, "db");
    await stream.initialize();

    assert.equal(internal(stream).getLogicalEOFLocked(), CHUNK_SIZE);
});

test("initialize is idempotent", async () => {
    const { adapter, stream } = await createInitializedStream();
    const listCalls = adapter.calls.get("list");

    await stream.initialize();
    await stream.initialize();

    assert.equal(adapter.calls.get("list"), listCalls);
});

test("concurrent initialize calls only initialize once", async () => {
    const adapter = new MemoryDataAdapter();
    const stream = new FileStream(adapter, "concurrent-db");

    await Promise.all([
        stream.initialize(),
        stream.initialize(),
        stream.initialize(),
    ]);

    assert.equal(adapter.calls.get("list"), 1);
});

test("initialize reports root directory creation failures", async () => {
    const adapter = new MemoryDataAdapter();
    adapter.failNext("mkdir");

    const stream = new FileStream(adapter, "failed-db");

    await assert.rejects(stream.initialize(), /Simulated mkdir failure/);
});

test("initialize reports chunks directory creation failures", async () => {
    const adapter = new MemoryDataAdapter();
    adapter.directories.add("failed-db");
    adapter.failNext("mkdir");

    const stream = new FileStream(adapter, "failed-db");

    await assert.rejects(stream.initialize(), /Simulated mkdir failure/);
});

test("initialize reports directory listing failures", async () => {
    const adapter = new MemoryDataAdapter();
    adapter.directories.add("failed-db");
    adapter.directories.add("failed-db/chunks");
    adapter.failNext("list");

    const stream = new FileStream(adapter, "failed-db");

    await assert.rejects(stream.initialize(), /Simulated list failure/);
});

test("initialize retries after a failed attempt", async () => {
    const adapter = new MemoryDataAdapter();
    adapter.directories.add("retry-db");
    adapter.directories.add("retry-db/chunks");
    adapter.failNext("list");

    const stream = new FileStream(adapter, "retry-db");

    await assert.rejects(stream.initialize());
    await stream.initialize();

    assert.equal(internal(stream).getLogicalEOFLocked(), 0);
});

// ---------------------------------------------------------------------------
// Chunk IDs and logical stream boundaries
// ---------------------------------------------------------------------------

test("getAllChunksIds returns Markdown chunk IDs", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
        { id: "0002", payload: encoder.encode("B") },
    ]);

    assert.deepEqual(
        await internal(stream).getAllChunksIds(internal(stream).chunksPath),
        ["0001", "0002"],
    );
});

test("getAllChunksIds returns an empty array for an empty directory", async () => {
    const { stream } = await createInitializedStream();
    assert.deepEqual(await internal(stream).getAllChunksIds(internal(stream).chunksPath), []);
});

test("getLogicalEOFLocked returns zero for no chunks", async () => {
    const { stream } = await createInitializedStream();

    assert.equal(await internal(stream).getLogicalEOFLocked(), 0);
});

test("getLogicalEOFLocked calculates EOF from allocated chunk count", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
        { id: "0002", payload: encoder.encode("B") },
        { id: "0003", payload: encoder.encode("C") },
    ]);

    assert.equal(internal(stream).getLogicalEOFLocked(), CHUNK_SIZE * 3);
});

test("getWrittenEndLocked returns zero for an empty stream", async () => {
    const { stream } = await createInitializedStream();

    assert.equal(await internal(stream).getWrittenEndLocked(), 0);
});

test("getWrittenEndLocked returns payload length for one partial chunk", async () => {
    const payload = encoder.encode("hello");

    const { stream } = await createInitializedStream([
        { id: "0001", payload },
    ]);

    assert.equal(await internal(stream).getWrittenEndLocked(), payload.length);
});

test("getWrittenEndLocked accounts for preceding full chunks", async () => {
    const first = new Uint8Array(CHUNK_SIZE).fill(0x41);
    const second = encoder.encode("hello");

    const { stream } = await createInitializedStream([
        { id: "0001", payload: first },
        { id: "0002", payload: second },
    ]);

    assert.equal(
        await internal(stream).getWrittenEndLocked(),
        CHUNK_SIZE + second.length,
    );
});

// ---------------------------------------------------------------------------
// Position resolution
// ---------------------------------------------------------------------------

test("resolvePosition accepts absolute offset zero", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
    ]);

    assert.equal(internal(stream).resolvePosition(0), 0);
});

test("resolvePosition accepts an offset inside the stream", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
    ]);

    assert.equal(internal(stream).resolvePosition(10), 10);
});

test("resolvePosition accepts exact logical EOF", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
    ]);

    assert.equal(
        internal(stream).resolvePosition(CHUNK_SIZE),
        CHUNK_SIZE,
    );
});

test("resolvePosition rejects offsets beyond EOF", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
    ]);

    throwsWithCode(
        () => internal(stream).resolvePosition(CHUNK_SIZE + 1),
        "INVALID_ARGUMENT",
    );
});

test("resolvePosition rejects invalid numeric offsets", async (t) => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
    ]);

    for (const offset of [-1, 1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
        await t.test(String(offset), () => {
            throwsWithCode(
                () => internal(stream).resolvePosition(offset),
                "INVALID_ARGUMENT",
            );
        });
    }
});

test("resolvePosition accepts a ChunkIndex", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
        { id: "0002", payload: encoder.encode("B") },
    ]);

    assert.equal(
        internal(stream).resolvePosition({ chunkId: "0002", offset: 10 }),
        CHUNK_SIZE + 10,
    );
});

test("resolvePosition rejects an unknown chunk ID", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
    ]);

    throwsWithCode(
        () => internal(stream).resolvePosition({ chunkId: "missing", offset: 0 }),
        "INVALID_ARGUMENT",
    );
});

test("resolvePosition rejects invalid local chunk offsets", async (t) => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
    ]);

    for (const offset of [-1, CHUNK_SIZE, 1.5, Number.NaN, Infinity]) {
        await t.test(String(offset), () => {
            throwsWithCode(
                () => internal(stream).resolvePosition({ chunkId: "0001", offset }),
                "INVALID_ARGUMENT",
            );
        });
    }
});
// ---------------------------------------------------------------------------
// Chunk header validation
// ---------------------------------------------------------------------------

test("readChunk reads a valid chunk and returns its payload", async () => {
    const payload = encoder.encode("hello");

    const { stream } = await createInitializedStream([
        { id: "0001", payload },
    ]);

    const result = await internal(stream).readChunk("0001");

    assert.deepEqual(result, payload);
});

test("readChunk rejects an invalid physical file size", async () => {
    const { stream } = await createInitializedStream([
        {
            id: "0001",
            payload: encoder.encode("hello"),
            options: { sizeDelta: 1 },
        },
    ]);

    await rejectsWithCode(
        internal(stream).readChunk("0001"),
        "CORRUPTED_DATA",
    );
});

test("readChunk rejects an unsupported chunk version", async () => {
    const { stream } = await createInitializedStream([
        {
            id: "0001",
            payload: encoder.encode("hello"),
            options: { version: "v999" },
        },
    ]);

    await rejectsWithCode(
        internal(stream).readChunk("0001"),
        "UNSUPPORTED_OPERATION",
    );
});

test("readChunk rejects a malformed header", async () => {
    const { stream } = await createInitializedStream([
        {
            id: "0001",
            payload: new Uint8Array(),
            options: {
                rawFile: encoder.encode("NOT_A_HEADER\npayload"),
            },
        },
    ]);

    await rejectsWithCode(
        internal(stream).readChunk("0001"),
        "CORRUPTED_DATA",
    );
});

test("readChunk rejects a chunk with an oversized payload", async () => {
    const payload = new Uint8Array(CHUNK_SIZE + 1);

    const { stream } = await createInitializedStream([
        { id: "0001", payload },
    ]);

    await rejectsWithCode(
        internal(stream).readChunk("0001"),
        "CORRUPTED_DATA",
    );
});

test("readChunk reports adapter read failures", async () => {
    const adapter = new MemoryDataAdapter();

    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("hello") },
    ], { adapter });

    adapter.failNext("readBinary");

    await rejectsWithCode(
        internal(stream).readChunk("0001"),
        "IO_ERROR",
    );
});

// ---------------------------------------------------------------------------
// getChunkPayload and cache
// ---------------------------------------------------------------------------

test("getChunkPayload loads a chunk from disk", async () => {
    const { adapter, stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("hello") },
    ]);

    const result = await internal(stream).getChunkPayload("0001");

    assert.equal(decoder.decode(result), "hello");
    assert.equal(adapter.calls.get("readBinary"), 1);
});

test("getChunkPayload returns cached data without another disk read", async () => {
    const { adapter, stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("hello") },
    ]);

    await internal(stream).getChunkPayload("0001");
    await internal(stream).getChunkPayload("0001");

    assert.equal(adapter.calls.get("readBinary"), 1);
});

test("getChunkPayload reports missing chunks", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("hello") },
    ]);

    await rejectsWithCode(
        internal(stream).getChunkPayload("missing"),
        "CORRUPTED_DATA",
    );
});

// ---------------------------------------------------------------------------
// Raw byte reading
// ---------------------------------------------------------------------------

test("readRawBytesLocked reads bytes from the beginning", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("hello") },
    ]);

    const result = await internal(stream).readRawBytesLocked(
        { chunkId: "0001", offset: 0 },
        5,
    );

    assert.equal(decoder.decode(result.bytes), "hello");
});

test("readRawBytesLocked reads from a middle offset", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("hello") },
    ]);

    const result = await internal(stream).readRawBytesLocked(
        { chunkId: "0001", offset: 1 },
        3,
    );

    assert.equal(decoder.decode(result.bytes), "ell");
});

test("readRawBytesLocked returns an empty array for zero length", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("hello") },
    ]);

    const result = await internal(stream).readRawBytesLocked(
        { chunkId: "0001", offset: 0 },
        0,
    );

    assert.deepEqual(result.bytes, new Uint8Array());
    assert.deepEqual(result.cursor, { chunkId: "0001", offset: 0 });
});

test("readRawBytesLocked returns zero-filled bytes for unused chunk space", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
    ]);

    const result = await internal(stream).readRawBytesLocked(
        { chunkId: "0001", offset: 0 },
        4,
    );

    assert.deepEqual(result.bytes, new Uint8Array([0x41, 0, 0, 0]));
});

test("readRawBytesLocked reads across chunk boundaries", async () => {
    const first = new Uint8Array(CHUNK_SIZE).fill(0x41);
    const second = new Uint8Array(CHUNK_SIZE).fill(0x42);

    const { stream } = await createInitializedStream([
        { id: "0001", payload: first },
        { id: "0002", payload: second },
    ]);

    const result = await internal(stream).readRawBytesLocked(
        { chunkId: "0001", offset: CHUNK_SIZE - 2 },
        4,
    );

    assert.deepEqual(result.bytes, new Uint8Array([0x41, 0x41, 0x42, 0x42]));
    assert.deepEqual(result.cursor, { chunkId: "0002", offset: 2 });
});

test("readRawBytesLocked reads across three chunks", async () => {
    const chunks = [
        { id: "0001", payload: new Uint8Array(CHUNK_SIZE).fill(0x41) },
        { id: "0002", payload: new Uint8Array(CHUNK_SIZE).fill(0x42) },
        { id: "0003", payload: new Uint8Array(CHUNK_SIZE).fill(0x43) },
    ];

    const { stream } = await createInitializedStream(chunks);

    const result = await internal(stream).readRawBytesLocked(
        { chunkId: "0001", offset: CHUNK_SIZE - 1 },
        3,
    );

    assert.deepEqual(result.bytes, new Uint8Array([0x41, 0x42, 0x42]));
    assert.deepEqual(result.cursor, { chunkId: "0002", offset: 2 });
});

test("readRawBytesLocked follows a link marker before physical EOF", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: linkedPayload(encoder.encode("left")) },
        { id: "0002", payload: encoder.encode("right") },
    ]);

    const result = await internal(stream).readRawBytesLocked(
        { chunkId: "0001", offset: 0 },
        9,
    );

    assert.equal(decoder.decode(result.bytes), "leftright");
    assert.deepEqual(result.cursor, { chunkId: "0002", offset: 5 });
});

test("readRawBytesLocked follows multiple linked chunks", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: linkedPayload(encoder.encode("A")) },
        { id: "0002", payload: linkedPayload(encoder.encode("B")) },
        { id: "0003", payload: encoder.encode("C") },
    ]);

    const result = await internal(stream).readRawBytesLocked(
        { chunkId: "0001", offset: 0 },
        3,
    );

    assert.equal(decoder.decode(result.bytes), "ABC");
    assert.deepEqual(result.cursor, { chunkId: "0003", offset: 1 });
});

test("readRawBytesLocked rejects a link marker without a following chunk", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: linkedPayload(encoder.encode("only")) },
    ]);

    await rejectsWithCode(
        internal(stream).readRawBytesLocked(
            { chunkId: "0001", offset: 0 },
            5,
        ),
        "CORRUPTED_DATA",
    );
});

test("readRawBytesLocked rejects data after a link marker", async () => {
    const payload = concatBytes(
        encoder.encode("left"),
        CHUNK_LINK_MARKER,
        new Uint8Array([EMPTY_SPACE_MARKER, 0x58]),
    );

    const { stream } = await createInitializedStream([
        { id: "0001", payload },
        { id: "0002", payload: encoder.encode("right") },
    ]);

    await rejectsWithCode(
        internal(stream).readRawBytesLocked(
            { chunkId: "0001", offset: 0 },
            1,
        ),
        "CORRUPTED_DATA",
    );
});

test("readRawBytesLocked rejects multiple link markers in one chunk", async () => {
    const payload = concatBytes(
        encoder.encode("left"),
        CHUNK_LINK_MARKER,
        new Uint8Array([EMPTY_SPACE_MARKER]),
        CHUNK_LINK_MARKER,
    );

    const { stream } = await createInitializedStream([
        { id: "0001", payload },
        { id: "0002", payload: encoder.encode("right") },
    ]);

    await rejectsWithCode(
        internal(stream).readRawBytesLocked(
            { chunkId: "0001", offset: 0 },
            1,
        ),
        "CORRUPTED_DATA",
    );
});

test("readRawBytesLocked rejects truncated link-marker prefixes", async (t) => {
    for (const prefix of [
        [0xef],
        [0xef, 0xb7],
        [0xef, 0xb7, 0x90],
    ]) {
        await t.test(prefix.map((byte) => byte.toString(16)).join(" "), async () => {
            const payload = new Uint8Array(CHUNK_SIZE).fill(EMPTY_SPACE_MARKER);
            payload.set(encoder.encode("data"));
            payload.set(prefix, CHUNK_SIZE - prefix.length);
            const { stream } = await createInitializedStream([
                { id: "0001", payload },
                { id: "0002", payload: encoder.encode("next") },
            ]);

            await rejectsWithCode(
                internal(stream).readRawBytesLocked({ chunkId: "0001", offset: 0 }, 1),
                "CORRUPTED_DATA",
            );
        });
    }
});

test("link marker is valid at the final four payload bytes", async () => {
    const first = new Uint8Array(CHUNK_SIZE).fill(EMPTY_SPACE_MARKER);
    first.set(encoder.encode("start"), 0);
    first.set(CHUNK_LINK_MARKER, CHUNK_SIZE - CHUNK_LINK_MARKER.length);
    const { stream } = await createInitializedStream([
        { id: "0001", payload: first },
        { id: "0002", payload: encoder.encode("next") },
    ]);

    const result = await internal(stream).readRawBytesLocked(
        { chunkId: "0001", offset: CHUNK_SIZE - CHUNK_LINK_MARKER.length },
        4,
    );
    assert.equal(decoder.decode(result.bytes), "next");
    assert.deepEqual(result.cursor, { chunkId: "0002", offset: 4 });
});

test("chunk IDs 2, 10, and 11 retain their documented lexicographic order", async () => {
    const { stream } = await createInitializedStream([
        { id: "2", payload: encoder.encode("two") },
        { id: "10", payload: encoder.encode("ten") },
        { id: "11", payload: encoder.encode("eleven") },
    ]);

    assert.deepEqual(getChunkIds(stream), ["10", "11", "2"]);
    assert.equal(await stream.read(), "teneleventwo");
});

test("readRawBytesLocked detects a chunk deleted after initialization", async () => {
    const adapter = new MemoryDataAdapter();

    adapter.directories.add("db");
    adapter.directories.add("db/chunks");

    addChunk(adapter, "db", "0001", new Uint8Array(CHUNK_SIZE));
    addChunk(adapter, "db", "0002", new Uint8Array(CHUNK_SIZE));

    const stream = new FileStream(adapter, "db");
    await stream.initialize();

    // Simulate external deletion after application startup.
    adapter.files.delete("db/chunks/0002.md");

    await rejectsWithCode(
        internal(stream).readRawBytesLocked(
            { chunkId: "0002", offset: 0 },
            1,
        ),
        "CORRUPTED_DATA",
    );
});

test.skip("readRawBytesLocked detects a chunk deleted before initialization", async () => {
    const adapter = new MemoryDataAdapter();

    adapter.directories.add("db");
    adapter.directories.add("db/chunks");

    addChunk(adapter, "db", "0001", new Uint8Array(CHUNK_SIZE));
    addChunk(adapter, "db", "0003", new Uint8Array(CHUNK_SIZE));

    // TODO: Create persistent index metadata declaring:
    // 0001 -> 0002 -> 0003

    const stream = new FileStream(adapter, "db");
    await stream.initialize();

    await rejectsWithCode(
        internal(stream).readRawBytesLocked(
            { chunkId: "0002", offset: 0 },
            1,
        ),
        "CORRUPTED_DATA",
    );
});

test("readRawBytesLocked rejects negative offsets and lengths", async (t) => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("hello") },
    ]);

    const cases = [
        [-1, 1],
        [0, -1],
        [1.5, 1],
        [0, 1.5],
        [Number.NaN, 1],
        [0, Number.NaN],
        [Infinity, 1],
        [0, Infinity],
    ];

    for (const [offset, length] of cases) {
        await t.test(`${offset}, ${length}`, async () => {
            const cursor = {
                chunkId: "0001",
                offset,
            };
            await rejectsWithCode(
                internal(stream).readRawBytesLocked(cursor, length),
                "INVALID_ARGUMENT",
            );
        });
    }
});

test("readRawBytesLocked rejects malformed physical cursors", async (t) => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("hello") },
    ]);

    for (const cursor of [
        null,
        {},
        { chunkId: "missing", offset: 0 },
        { chunkId: "0001", offset: "0" },
    ]) {
        await t.test(JSON.stringify(cursor), async () => {
            await rejectsWithCode(
                internal(stream).readRawBytesLocked(cursor, 1),
                "INVALID_ARGUMENT",
            );
        });
    }
});

test("readRawBytesLocked rejects a range extending beyond the chunk sequence", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("hello") },
    ]);

    await rejectsWithCode(
        internal(stream).readRawBytesLocked(
            { chunkId: "0001", offset: CHUNK_SIZE - 1 },
            2,
        ),
        "CORRUPTED_DATA",
    );
});

// ---------------------------------------------------------------------------
// readBytes
// ---------------------------------------------------------------------------

test("readBytes reads ASCII bytes", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("hello") },
    ]);

    const result = await stream.readBytes(0, 5);

    assert.equal(decoder.decode(result.bytes), "hello");
    assert.equal(result.continuation, null);
});

test("readBytes reads complete Unicode characters", async () => {
    const text = "A¢€😀";
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode(text) },
    ]);

    const result = await stream.readBytes(0, encoder.encode(text).length);

    assert.equal(decoder.decode(result.bytes), text);
    assert.equal(result.continuation, null);
});

test("readBytes returns continuation bytes for an incomplete trailing character", async () => {
    const text = "A😀B";
    const bytes = encoder.encode(text);

    const { stream } = await createInitializedStream([
        { id: "0001", payload: bytes },
    ]);

    const result = await stream.readBytes(0, 4);

    assert.deepEqual(result.bytes, bytes.subarray(0, 4));
    assert.deepEqual(result.continuation.bytes, bytes.subarray(4, 5));
    assert.equal(result.continuation.length, 1);
    assert.equal(result.continuation.remove_length, 3);
});

test("readBytes rejects a position inside a UTF-8 character", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("😀") },
    ]);

    await rejectsWithCode(stream.readBytes(1, 1), "INVALID_ARGUMENT");
});

test("readBytes rejects invalid UTF-8", async (t) => {
    const invalidSequences = [
        [0x80],
        [0xc0, 0x80],
        [0xe0, 0x80, 0x80],
        [0xed, 0xa0, 0x80],
        [0xf0, 0x80, 0x80, 0x80],
        [0xf4, 0x90, 0x80, 0x80],
        [0xf5, 0x80, 0x80, 0x80],
        [0xff],
        [0x41, 0x80],
        [0xe2, 0x28, 0xa1],
    ];

    for (const bytes of invalidSequences) {
        await t.test(bytes.map((byte) => byte.toString(16)).join(" "), async () => {
            const { stream } = await createInitializedStream([
                { id: "0001", payload: new Uint8Array(bytes) },
            ]);

            await rejectsWithCode(
                stream.readBytes(0, bytes.length),
                "CORRUPTED_DATA",
            );
        });
    }
});

test("readBytes returns continuation for an incomplete UTF-8 range", async () => {
    const payload = new Uint8Array([
        0x41,       // A
        0xf0,       // 😀
        0x9f,
        0x98,
        0x80,
        0x42,       // B
    ]);

    const { stream } = await createInitializedStream([
        { id: "0001", payload },
    ]);

    const result = await stream.readBytes(0, 4);

    assert.deepEqual(
        [...result.bytes],
        [0x41, 0xf0, 0x9f, 0x98],
    );

    assert.deepEqual(result.continuation, {
        length: 1,
        bytes: new Uint8Array([0x80]),
        remove_length: 3,
    });
});

test("readBytes rejects an incomplete character at logical EOF", async () => {
    const payload = new Uint8Array(CHUNK_SIZE);
    payload[CHUNK_SIZE - 1] = 0xf0;

    const { stream } = await createInitializedStream([
        { id: "0001", payload },
    ]);

    await rejectsWithCode(
        stream.readBytes(CHUNK_SIZE - 1, 1),
        "CORRUPTED_DATA",
    );
});

test("readBytes returns an empty result for a zero-byte read", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
    ]);

    const result = await stream.readBytes(0, 0);

    assert.deepEqual(result.bytes, new Uint8Array());
    assert.equal(result.continuation, null);
});

test("readBytes stops at logical EOF when the requested range is longer", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
    ]);

    const result = await stream.readBytes(CHUNK_SIZE - 1, 10);

    assert.equal(result.bytes.byteLength, 1);
});

test("readBytes accepts a ChunkIndex position", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
        { id: "0002", payload: encoder.encode("B") },
    ]);

    const result = await stream.readBytes(
        { chunkId: "0002", offset: 0 },
        1,
    );

    assert.equal(decoder.decode(result.bytes), "B");
});

test("readBytes returns application bytes across a linked chunk", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: linkedPayload(encoder.encode("left")) },
        { id: "0002", payload: encoder.encode("right") },
    ]);

    const result = await stream.readBytes(0, 9);

    assert.equal(decoder.decode(result.bytes), "leftright");
    assert.equal(result.continuation, null);
});

test("readBytes resolves a local position at a link marker", async () => {
    const first = encoder.encode("left");
    const { stream } = await createInitializedStream([
        { id: "0001", payload: linkedPayload(first) },
        { id: "0002", payload: encoder.encode("right") },
    ]);

    const result = await stream.readBytes(
        { chunkId: "0001", offset: first.byteLength },
        5,
    );

    assert.equal(decoder.decode(result.bytes), "right");
    assert.equal(result.continuation, null);
});

test("readBytes completes UTF-8 across a link marker", async () => {
    const emoji = encoder.encode("😀");
    const { stream } = await createInitializedStream([
        {
            id: "0001",
            payload: linkedPayload(emoji.subarray(0, 2)),
        },
        { id: "0002", payload: emoji.subarray(2) },
    ]);

    const result = await stream.readBytes(0, emoji.byteLength);

    assert.deepEqual([...result.bytes], [...emoji]);
    assert.equal(result.continuation, null);
});

test("readBytes preserves NUL bytes as application data", async () => {
    const payload = new Uint8Array([0x41, 0x00, 0x42]);
    const { stream } = await createInitializedStream([
        { id: "0001", payload },
    ]);

    const result = await stream.readBytes(0, payload.byteLength);

    assert.deepEqual(result.bytes, payload);
    assert.equal(result.continuation, null);
});

test("readBytes rejects negative and fractional lengths", async (t) => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
    ]);

    for (const length of [-1, 1.5, Number.NaN]) {
        await t.test(String(length), async () => {
            await rejectsWithCode(
                stream.readBytes(0, length),
                "INVALID_ARGUMENT",
            );
        });
    }
});

test("readBytes should reject Infinity length", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
    ]);

    await rejectsWithCode(
        stream.readBytes(0, Number.POSITIVE_INFINITY),
        "INVALID_ARGUMENT",
    );
});

// ---------------------------------------------------------------------------
// Encoding, append, flush, and recovery
// ---------------------------------------------------------------------------

test("encodeBytes/decodeBytes round-trip byte arrays", () => {
    const samples = [
        new Uint8Array(),
        new Uint8Array([0]),
        encoder.encode("ASCII"),
        encoder.encode("¢€😀"),
        new Uint8Array(Array.from({ length: 256 }, (_, index) => index)),
        new Uint8Array(CHUNK_SIZE).fill(0xab),
    ];

    for (const bytes of samples) {
        assert.deepEqual(decodeBytes(encodeBytes(bytes)), bytes);
    }

    for (const invalid of ["%%%", "A", "AB=C", "====", "aGVs bG8="]) {
        assert.throws(() => decodeBytes(invalid), (error) => assertMarkDbCode(error, "CORRUPTED_DATA"));
    }
});

test("append stages UTF-8 data and flush persists exact bytes", async () => {
    const adapter = new MemoryDataAdapter();
    const stream = new FileStream(adapter, "append-db");

    await stream.initialize();
    await stream.append("Hello");
    await stream.append(" World 😀");

    assert.equal(internal(stream).pendingChunks.size, 1);
    assert.deepEqual(await stream.readBytes(0, 16).then((result) => result.bytes), encoder.encode("Hello World 😀"));

    await stream.flush();

    assert.equal(internal(stream).pendingChunks.size, 0);
    const files = [...adapter.files.keys()].filter((path) => path.includes("/chunks/") && path.endsWith(".md"));
    assert.equal(files.length, 1);

    const reopened = new FileStream(adapter, "append-db");
    await reopened.initialize();
    assert.deepEqual(await reopened.readBytes(0, 16).then((result) => result.bytes), encoder.encode("Hello World 😀"));
});

test("append creates a new chunk after a full chunk and preserves both chunks", async () => {
    const adapter = new MemoryDataAdapter();
    const stream = new FileStream(adapter, "large-append-db");
    await stream.initialize();

    await stream.append("A".repeat(CHUNK_SIZE));
    await stream.append("tail");
    await stream.flush();

    assert.equal(internal(stream).chunkManager.length, 2);

    const reopened = new FileStream(adapter, "large-append-db");
    await reopened.initialize();
    const actual = await reopened.readBytes(0, CHUNK_SIZE + 4).then((result) => result.bytes);
    assert.deepEqual(actual, encoder.encode("A".repeat(CHUNK_SIZE) + "tail"));
});

test("writeChunk creates and updates physical chunk files", async () => {
    const adapter = new MemoryDataAdapter();
    adapter.directories.add("write-db");
    adapter.directories.add("write-db/chunks");
    const stream = new FileStream(adapter, "write-db");
    await stream.initialize();

    await internal(stream).writeChunk("chunk-a", encoder.encode("abc"), "commit-a");

    const first = new Uint8Array(await adapter.readBinary("write-db/chunks/chunk-a.md"));
    assert.ok(first.byteLength > 3);

    await internal(stream).writeChunk("chunk-a", encoder.encode("xyz"), "commit-b");
    const second = new Uint8Array(await adapter.readBinary("write-db/chunks/chunk-a.md"));
    assert.ok(decoder.decode(second).includes("xyz"));

    const payload = await internal(stream).readChunk("chunk-a");
    assert.deepEqual(payload, encoder.encode("xyz"));
});

test("marker is exact and is excluded from application reads", async () => {
    const adapter = new MemoryDataAdapter();
    const first = concatBytes(
        encoder.encode("left"),
        CHUNK_LINK_MARKER,
        new Uint8Array([EMPTY_SPACE_MARKER]),
    );

    const { stream } = await createInitializedStream([
        { id: "0001", payload: first },
        { id: "0002", payload: encoder.encode("right") },
    ], { adapter });

    assert.deepEqual([...CHUNK_LINK_MARKER], [0xef, 0xb7, 0x90, 0x63]);
    const result = await stream.readBytes(0, 9);
    assert.deepEqual(result.bytes, encoder.encode("leftright"));
});

// ---------------------------------------------------------------------------
// getContinuationLocked
// ---------------------------------------------------------------------------

test("getContinuationLocked fetches continuation bytes from the next chunk", async () => {
    const first = new Uint8Array(CHUNK_SIZE);
    const second = new Uint8Array(CHUNK_SIZE);
    const emoji = encoder.encode("😀");

    first.set(emoji.subarray(0, 2), CHUNK_SIZE - 2);
    second.set(emoji.subarray(2), 0);

    const { stream } = await createInitializedStream([
        { id: "0001", payload: first },
        { id: "0002", payload: second },
    ]);

    const result = await internal(stream).getContinuationLocked(
        { chunkId: "0002", offset: 0 },
        {
            missingLength: 2,
            prefix: emoji.subarray(0, 2),
            prefixLength: 2,
        },
        CHUNK_SIZE * 2,
    );

    assert.deepEqual(result.continuation.bytes, emoji.subarray(2));
    assert.equal(result.continuation.length, 2);
    assert.equal(result.continuation.remove_length, 2);
    assert.deepEqual(result.cursor, { chunkId: "0002", offset: 2 });
});

test("getContinuationLocked rejects a sequence extending beyond EOF", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: new Uint8Array(CHUNK_SIZE) },
    ]);

    await rejectsWithCode(
        internal(stream).getContinuationLocked(
            { chunkId: "0001", offset: CHUNK_SIZE },
            {
                missingLength: 1,
                prefix: new Uint8Array([0xf0]),
                prefixLength: 1,
            },
            CHUNK_SIZE,
        ),
        "CORRUPTED_DATA",
    );
});

test("getContinuationLocked rejects invalid continuation bytes", async () => {
    const first = new Uint8Array(CHUNK_SIZE);
    const second = new Uint8Array(CHUNK_SIZE);

    first[CHUNK_SIZE - 1] = 0xf0;
    second[0] = 0x41;

    const { stream } = await createInitializedStream([
        { id: "0001", payload: first },
        { id: "0002", payload: second },
    ]);

    await rejectsWithCode(
        internal(stream).getContinuationLocked(
            { chunkId: "0002", offset: 0 },
            {
                missingLength: 3,
                prefix: new Uint8Array([0xf0]),
                prefixLength: 1,
            },
            CHUNK_SIZE * 2,
        ),
        "CORRUPTED_DATA",
    );
});
// ---------------------------------------------------------------------------
// readString
// ---------------------------------------------------------------------------

test("readString reads ASCII text", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("hello") },
    ]);

    assert.equal(await stream.readString(0, 5), "hello");
});

test("readString counts Unicode code points rather than UTF-16 code units", async () => {
    const text = "A😀B";

    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode(text) },
    ]);

    assert.equal(await stream.readString(0, 3), text);
});

test("readString reads mixed UTF-8 character widths", async () => {
    const text = "A¢€😀Z";

    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode(text) },
    ]);

    assert.equal(await stream.readString(0, 5), text);
});

test("readString follows linked chunks and skips storage markers", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: linkedPayload(encoder.encode("one")) },
        { id: "0002", payload: linkedPayload(encoder.encode("two")) },
        { id: "0003", payload: encoder.encode("three") },
    ]);

    assert.equal(await stream.readString(0, 11), "onetwothree");
});

test("readString reads requested characters across multiple batches", async () => {
    const first = new Uint8Array(CHUNK_SIZE).fill(0x41);
    const second = new Uint8Array(CHUNK_SIZE).fill(0x42);

    const { stream } = await createInitializedStream([
        { id: "0001", payload: first },
        { id: "0002", payload: second },
    ]);

    const result = await stream.readString(0, CHUNK_SIZE + 1);

    assert.equal(result.length, CHUNK_SIZE + 1);
    assert.equal(result[CHUNK_SIZE - 1], "A");
    assert.equal(result[CHUNK_SIZE], "B");
});

test("readString reads a character crossing a batch boundary", async () => {
    const first = new Uint8Array(CHUNK_SIZE).fill(0x41);
    const emoji = encoder.encode("😀");

    first.set(emoji.subarray(0, 2), CHUNK_SIZE - 2);

    const second = new Uint8Array(CHUNK_SIZE);
    second.set(emoji.subarray(2), 0);

    const { stream } = await createInitializedStream([
        { id: "0001", payload: first },
        { id: "0002", payload: second },
    ]);

    const result = await stream.readString(CHUNK_SIZE - 2, 1);

    assert.equal(result, "😀");
});

test("readString returns an empty string for zero characters", async () => {
    const { stream } = await createInitializedStream();
    assert.equal(await stream.readString(0, 0), "");
});

test("readString returns an empty string for zero characters without resolving position", async () => {
    const { stream } = await createInitializedStream();
    assert.equal(await stream.readString(-1, 0), "");
});

test("readString returns an empty string for an empty stream", async () => {
    const { stream } = await createInitializedStream();
    assert.equal(await stream.readString(0, 2), "");
});

test("readString treats unused allocated bytes as NUL characters", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("OK") },
    ]);

    assert.equal(await stream.readString(0, 4), "OK\0\0");
});

test("readString rejects a starting position inside a UTF-8 character", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("😀") },
    ]);

    await rejectsWithCode(stream.readString(1, 1), "INVALID_ARGUMENT");
});

test("readString rejects invalid UTF-8 data", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: new Uint8Array([0xe2, 0x28, 0xa1]) },
    ]);

    await rejectsWithCode(stream.readString(0, 1), "CORRUPTED_DATA");
});

test("readString rejects invalid character counts", async (t) => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("abc") },
    ]);

    for (const count of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        await t.test(String(count), async () => {
            await rejectsWithCode(stream.readString(0, count), "INVALID_ARGUMENT");
        });
    }
});

test("readString reads DEFAULT_READ_CHARACTERS by default", async () => {
    const emojiBytes = encoder.encode("😀");
    const fullEmojiChunk = new Uint8Array(CHUNK_SIZE);

    for (let offset = 0; offset < CHUNK_SIZE; offset += emojiBytes.length) {
        fullEmojiChunk.set(emojiBytes, offset);
    }

    const { stream } = await createInitializedStream([
        { id: "0001", payload: fullEmojiChunk },
        { id: "0002", payload: fullEmojiChunk },
        { id: "0003", payload: fullEmojiChunk },
        { id: "0004", payload: fullEmojiChunk },
    ]);

    const result = await stream.readString();
    assert.equal([...result].length, CHUNK_SIZE);
});

test("readString reads Unicode characters correctly from a byte offset", async () => {
    const text = "Hello 👋! 😀😁😂🤣😃😄😅😆😉😊 World 🚀";
    const bytes = encoder.encode(text);

    const { stream } = await createInitializedStream([
        { id: "0001", payload: bytes },
    ]);

    const offset = encoder.encode("Hello 👋! ").length;
    const result = await stream.readString(offset, 10);

    assert.equal(result, "😀😁😂🤣😃😄😅😆😉😊");
    assert.equal([...result].length, 10);
});

test("getChunkPayload retries after a failed disk read", async () => {
    const { adapter, stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("hello") },
    ]);

    adapter.failNext("readBinary");

    await rejectsWithCode(internal(stream).getChunkPayload("0001"), "IO_ERROR");

    const result = await internal(stream).getChunkPayload("0001");
    assert.equal(decoder.decode(result), "hello");
    assert.equal(adapter.calls.get("readBinary"), 2);
});

test("readBytes returns continuation for incomplete 2-byte UTF-8 characters", async () => {
    const payload = encoder.encode("A¢B");
    const { stream } = await createInitializedStream([{ id: "0001", payload }]);

    const result = await stream.readBytes(0, 2);
    assert.deepEqual([...result.bytes], [0x41, 0xc2]);
    assert.deepEqual([...result.continuation.bytes], [0xa2]);
    assert.equal(result.continuation.length, 1);
    assert.equal(result.continuation.remove_length, 1);
});

test("readBytes returns continuation for incomplete 3-byte UTF-8 characters", async () => {
    const payload = encoder.encode("A€B");
    const { stream } = await createInitializedStream([{ id: "0001", payload }]);

    const result = await stream.readBytes(0, 2);
    assert.deepEqual([...result.bytes], [0x41, 0xe2]);
    assert.deepEqual([...result.continuation.bytes], [0x82, 0xac]);
    assert.equal(result.continuation.length, 2);
    assert.equal(result.continuation.remove_length, 1);
});

test("readBytes completes a UTF-8 character across a chunk boundary", async () => {
    const first = new Uint8Array(CHUNK_SIZE);
    const second = new Uint8Array(CHUNK_SIZE);
    const emoji = encoder.encode("😀");

    first.set(emoji.subarray(0, 2), CHUNK_SIZE - 2);
    second.set(emoji.subarray(2), 0);

    const { stream } = await createInitializedStream([
        { id: "0001", payload: first },
        { id: "0002", payload: second },
    ]);

    const result = await stream.readBytes(CHUNK_SIZE - 2, 2);
    assert.deepEqual([...result.bytes], [...emoji.subarray(0, 2)]);
    assert.deepEqual([...result.continuation.bytes], [...emoji.subarray(2)]);
    assert.equal(result.continuation.length, 2);
    assert.equal(result.continuation.remove_length, 2);
});

test("readBytes returns an empty result at logical EOF", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
    ]);

    const result = await stream.readBytes(CHUNK_SIZE, 10);
    assert.deepEqual(result.bytes, new Uint8Array());
    assert.equal(result.continuation, null);
});

test("readBytes rejects a position beyond logical EOF", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("A") },
    ]);

    await rejectsWithCode(stream.readBytes(CHUNK_SIZE + 1, 1), "INVALID_ARGUMENT");
});

test("readString rejects an incomplete UTF-8 character at logical EOF", async () => {
    const payload = new Uint8Array(CHUNK_SIZE);
    payload[CHUNK_SIZE - 1] = 0xe2;

    const { stream } = await createInitializedStream([{ id: "0001", payload }]);
    await rejectsWithCode(stream.readString(CHUNK_SIZE - 1, 1), "CORRUPTED_DATA");
});

test("getAllChunksIds returns an empty array for an empty directory", async () => {
    const { stream } = await createInitializedStream();
    assert.deepEqual(await internal(stream).getAllChunksIds(internal(stream).chunksPath), []);
});

test("readString rejects corrupted UTF-8 at offset zero", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: new Uint8Array([0x80, 0x41]) },
    ]);

    await assert.rejects(stream.readString(0, 2), (error) => {
        assert.ok(error instanceof MarkDbError);
        assert.ok(["INVALID_ARGUMENT", "CORRUPTED_DATA"].includes(error.code));
        return true;
    });
});
// ---------------------------------------------------------------------------
// Internal UTF-8 helper coverage
// ---------------------------------------------------------------------------

// Their valid and invalid behavior is exercised indirectly through
// readBytes() and readString() above.

// ---------------------------------------------------------------------------
// Text-facing read and write APIs
// ---------------------------------------------------------------------------

test("read returns the complete stream and byte-addressed UTF-8 ranges", async () => {
    const { stream } = await createInitializedStream();
    const value = "A¢€😀Z";

    await stream.write(value);

    assert.equal(await stream.read(), value);
    assert.equal(await stream.read(1, 5), "¢€");
    assert.equal(await stream.read(encoder.encode("A¢€😀").byteLength), "Z");
    assert.equal(await stream.read(0, 0), "");
    assert.equal(await stream.getOffset(), encoder.encode(value).byteLength);
});

test("read rejects invalid offsets, lengths, and UTF-8-splitting ranges", async (t) => {
    const { stream } = await createInitializedStream();
    await stream.write("A😀Z");

    for (const position of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        await t.test(`position ${String(position)}`, async () => {
            await rejectsWithCode(stream.read(position), "INVALID_ARGUMENT");
        });
    }

    for (const length of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        await t.test(`length ${String(length)}`, async () => {
            await rejectsWithCode(stream.read(0, length), "INVALID_ARGUMENT");
        });
    }

    await rejectsWithCode(stream.read(2, 1), "INVALID_ARGUMENT");
    await rejectsWithCode(stream.read(encoder.encode("A😀Z").byteLength + 1), "INVALID_ARGUMENT");
});

test("write replaces the stream, removes obsolete chunks, and supports empty data", async () => {
    const adapter = new MemoryDataAdapter();
    const stream = new FileStream(adapter, "replace-db");

    await stream.write("A".repeat(CHUNK_SIZE + 1));
    assert.equal(internal(stream).chunkManager.length, 2);

    await stream.write("replacement");
    assert.equal(await stream.read(), "replacement");
    assert.equal(internal(stream).chunkManager.length, 1);

    await stream.write("");
    assert.equal(await stream.read(), "");
    assert.equal(await stream.getOffset(), 0);

    const persistedChunks = [...adapter.files.keys()].filter((path) =>
        path.startsWith("replace-db/chunks/") && path.endsWith(".md"),
    );
    assert.deepEqual(persistedChunks, []);
});

test("write rejects invalid overload arguments and overwrite ranges", async () => {
    const { stream } = await createInitializedStream();
    await stream.write("abc");

    await rejectsWithCode(stream.write("first", "second"), "INVALID_ARGUMENT");
    await rejectsWithCode(stream.write(0), "INVALID_ARGUMENT");
    await rejectsWithCode(stream.write(0, 42), "INVALID_ARGUMENT");
    await rejectsWithCode(stream.write(-1, "x"), "INVALID_ARGUMENT");
    await rejectsWithCode(stream.write(CHUNK_SIZE, "xy"), "INVALID_ARGUMENT");

    assert.equal(await stream.read(), "abc");
});

test("writeString and shiftWrite overwrite or insert UTF-8 text at byte offsets", async () => {
    const { adapter, stream } = await createInitializedStream();
    await stream.write("A¢€Z");

    await stream.writeString(1, "β");
    assert.equal(await stream.read(), "Aβ€Z");

    const insertionOffset = encoder.encode("Aβ").byteLength;
    await stream.shiftWrite(insertionOffset, "🙂+");
    assert.equal(await stream.read(), "Aβ🙂+€Z");

    await stream.flush();
    const reopened = new FileStream(adapter, "test-db");
    assert.equal(await reopened.read(), "Aβ🙂+€Z");
});

test("writeBytes validates data, shift flags, UTF-8, and logical bounds", async () => {
    const { stream } = await createInitializedStream();
    await stream.write("abc");

    await rejectsWithCode(stream.writeBytes(0, [0x41]), "INVALID_ARGUMENT");
    await rejectsWithCode(stream.writeBytes(0, new Uint8Array([0xf0])), "INVALID_ARGUMENT");
    await rejectsWithCode(stream.writeBytes(0, new Uint8Array(), "yes"), "INVALID_ARGUMENT");
    await rejectsWithCode(
        stream.writeBytes(CHUNK_SIZE - 1, new Uint8Array([0x41, 0x42])),
        "INVALID_ARGUMENT",
    );

    await stream.writeBytes(1, new Uint8Array([0x42]));
    assert.equal(await stream.read(), "aBc");
});

test("append rejects non-string data and treats empty strings as no-ops", async () => {
    const { stream } = await createInitializedStream();
    await rejectsWithCode(stream.append(42), "INVALID_ARGUMENT");
    await stream.append("");
    assert.equal(await stream.getOffset(), 0);
    assert.equal(internal(stream).chunkManager.length, 0);
});

test("flush retains staged changes after a chunk write failure and can retry", async () => {
    const adapter = new MemoryDataAdapter();
    const stream = new FileStream(adapter, "flush-retry-db");
    await stream.append("persist me 😀");

    adapter.failNext("writeBinary");
    await rejectsWithCode(stream.flush(), "IO_ERROR");
    assert.ok(internal(stream).pendingChunks.size > 0);

    await stream.flush();
    assert.equal(internal(stream).pendingChunks.size, 0);

    const reopened = new FileStream(adapter, "flush-retry-db");
    assert.equal(await reopened.read(), "persist me 😀");
});

test("writeChunk rejects invalid identifiers, commit IDs, payloads, and markers", async (t) => {
    const { stream } = await createInitializedStream();
    const invalidCases = [
        ["empty chunk ID", "", "commit", new Uint8Array(), "INVALID_ARGUMENT"],
        ["path chunk ID", "../chunk", "commit", new Uint8Array(), "INVALID_ARGUMENT"],
        ["empty commit ID", "chunk", "", new Uint8Array(), "INVALID_ARGUMENT"],
        ["non-byte payload", "chunk", "commit", "text", "INVALID_ARGUMENT"],
        ["oversized payload", "chunk", "commit", new Uint8Array(CHUNK_SIZE + 1), "INVALID_ARGUMENT"],
        ["data after marker", "chunk", "commit", concatBytes(CHUNK_LINK_MARKER, new Uint8Array([0x41])), "CORRUPTED_DATA"],
        ["duplicate marker", "chunk", "commit", concatBytes(CHUNK_LINK_MARKER, CHUNK_LINK_MARKER), "CORRUPTED_DATA"],
    ];

    for (const [label, chunkId, commitId, payload, code] of invalidCases) {
        await t.test(label, async () => {
            await rejectsWithCode(
                internal(stream).writeChunk(chunkId, payload, commitId),
                code,
            );
        });
    }
});

test("overwrite handles byte boundaries, physical chunks, and linked traversal", async (t) => {
    const makeFullPair = async (prefix = "A", suffix = "B") => {
        const { stream } = await createInitializedStream([
            { id: "0001", payload: new Uint8Array(CHUNK_SIZE).fill(prefix.charCodeAt(0)) },
            { id: "0002", payload: new Uint8Array(CHUNK_SIZE).fill(suffix.charCodeAt(0)) },
        ]);
        return stream;
    };

    await t.test("at byte offset zero", async () => {
        const stream = await makeFullPair();
        await stream.writeBytes(0, encoder.encode("Z"));
        assert.equal((await stream.readBytes(0, 1)).bytes[0], 0x5a);
        assert.equal(await stream.getOffset(), CHUNK_SIZE * 2);
    });

    await t.test("in the middle of a chunk", async () => {
        const stream = await makeFullPair();
        await stream.writeBytes(123, encoder.encode("XYZ"));
        assert.deepEqual((await stream.readBytes(122, 5)).bytes, encoder.encode("AXYZA"));
    });

    await t.test("at the final allocated byte", async () => {
        const stream = await makeFullPair();
        await stream.writeBytes(CHUNK_SIZE * 2 - 1, encoder.encode("Z"));
        assert.equal((await stream.readBytes(CHUNK_SIZE * 2 - 1, 1)).bytes[0], 0x5a);
    });

    await t.test("across a natural physical boundary", async () => {
        const stream = await makeFullPair();
        await stream.writeBytes(CHUNK_SIZE - 2, encoder.encode("WXYZ"));
        assert.deepEqual(
            (await stream.readBytes(CHUNK_SIZE - 2, 4)).bytes,
            encoder.encode("WXYZ"),
        );
        assert.equal(await stream.getOffset(), CHUNK_SIZE * 2);
    });

    await t.test("across a link marker without changing length", async () => {
        const { stream } = await createInitializedStream([
            { id: "0001", payload: linkedPayload(encoder.encode("left"), CHUNK_SIZE - 8) },
            { id: "0002", payload: encoder.encode("right") },
        ]);
        const beforeLength = await stream.getOffset();
        await stream.writeBytes({ chunkId: "0001", offset: 2 }, encoder.encode("XY"));
        assert.equal(decoder.decode((await stream.readBytes(0, 9)).bytes), "leXYright");
        assert.equal(await stream.getOffset(), beforeLength);
    });

    await t.test("rejects starting inside a UTF-8 character", async () => {
        const { stream } = await createInitializedStream([
            { id: "0001", payload: encoder.encode("A😀B") },
        ]);
        await rejectsWithCode(stream.writeBytes(2, encoder.encode("X")), "INVALID_ARGUMENT");
    });
});

test("overwrite fails atomically when a later physical chunk is missing", async () => {
    const adapter = new MemoryDataAdapter();
    const { stream } = await createInitializedStream([
        { id: "0001", payload: new Uint8Array(CHUNK_SIZE).fill(0x41) },
        { id: "0002", payload: new Uint8Array(CHUNK_SIZE).fill(0x42) },
    ], { adapter });
    await internal(stream).getChunkPayload("0001");
    const before = snapshotPendingState(stream);

    adapter.files.delete("test-db/chunks/0002.md");
    await rejectsWithCode(
        stream.writeBytes(CHUNK_SIZE - 1, encoder.encode("XY")),
        "CORRUPTED_DATA",
    );
    assertPendingStateMatches(stream, before);
});

test("insertion positions preserve linked traversal and reject marker interiors", async (t) => {
    await t.test("at byte offset zero", async () => {
        const { stream } = await createInitializedStream([
            { id: "0001", payload: encoder.encode("abc") },
        ]);
        await stream.writeBytes(0, encoder.encode("!"), true);
        assert.equal(decoder.decode((await stream.readBytes(0, 4)).bytes), "!abc");
    });

    await t.test("at the end of application data", async () => {
        const { stream } = await createInitializedStream([
            { id: "0001", payload: encoder.encode("abc") },
        ]);
        await stream.writeBytes(3, encoder.encode("!"), true);
        assert.equal(decoder.decode((await stream.readBytes(0, 4)).bytes), "abc!");
    });

    await t.test("at a physical chunk boundary", async () => {
        const { stream } = await createInitializedStream([
            { id: "0001", payload: new Uint8Array(CHUNK_SIZE).fill(0x41) },
            { id: "0002", payload: encoder.encode("tail") },
        ]);
        await stream.writeBytes(CHUNK_SIZE, encoder.encode("!"), true);
        const bytes = (await stream.readBytes(CHUNK_SIZE - 1, 6)).bytes;
        assert.equal(decoder.decode(bytes), "A!tail");
    });

    await t.test("immediately before a marker", async () => {
        const { stream } = await createInitializedStream([
            { id: "0001", payload: linkedPayload(encoder.encode("left"), CHUNK_SIZE - 8) },
            { id: "0002", payload: encoder.encode("right") },
        ]);
        await stream.writeBytes({ chunkId: "0001", offset: 3 }, encoder.encode("!"), true);
        assert.equal(decoder.decode((await stream.readBytes(0, 10)).bytes), "lef!tright");
    });

    await t.test("at a marker start continues at the next chunk", async () => {
        const { stream } = await createInitializedStream([
            { id: "0001", payload: linkedPayload(encoder.encode("left"), CHUNK_SIZE - 8) },
            { id: "0002", payload: encoder.encode("right") },
        ]);
        await stream.writeBytes({ chunkId: "0001", offset: 4 }, encoder.encode("!"), true);
        assert.equal(decoder.decode((await stream.readBytes(0, 10)).bytes), "left!right");
    });

    await t.test("rejects positions inside the reserved marker", async () => {
        const { stream } = await createInitializedStream([
            { id: "0001", payload: linkedPayload(encoder.encode("left"), CHUNK_SIZE - 8) },
            { id: "0002", payload: encoder.encode("right") },
        ]);
        await rejectsWithCode(
            stream.writeBytes({ chunkId: "0001", offset: 5 }, encoder.encode("!"), true),
            "INVALID_ARGUMENT",
        );
    });

    await t.test("preserves later chunk IDs and app data", async () => {
        const { stream } = await createInitializedStream([
            { id: "a0", payload: linkedPayload(encoder.encode("first")) },
            { id: "a1", payload: linkedPayload(encoder.encode("middle")) },
            { id: "a2", payload: encoder.encode("last") },
        ]);
        const idsBefore = getChunkIds(stream);
        await stream.writeBytes({ chunkId: idsBefore[0], offset: 2 }, encoder.encode("INSERT"), true);
        assert.equal(decoder.decode((await stream.readBytes(0, 21)).bytes), "fiINSERTrstmiddlelast");
        assert.deepEqual(getChunkIds(stream).slice(0, idsBefore.length), idsBefore);
    });
});

test("insertion expands by one and multiple chunks without leaking marker bytes", async (t) => {
    for (const insertedLength of [CHUNK_SIZE + 1, CHUNK_SIZE * 2 + 3]) {
        await t.test(`${insertedLength} inserted bytes`, async () => {
            const { stream } = await createInitializedStream([
                { id: "a0", payload: encoder.encode("tail") },
            ]);
            await stream.writeBytes(0, new Uint8Array(insertedLength).fill(0x41), true);
            const expected = new Uint8Array(insertedLength + 4);
            expected.fill(0x41, 0, insertedLength);
            expected.set(encoder.encode("tail"), insertedLength);
            assert.deepEqual((await stream.readBytes(0, expected.byteLength)).bytes, expected);

            const payloads = [];
            for (const chunkId of getChunkIds(stream)) {
                payloads.push(await internal(stream).getChunkPayload(chunkId));
            }
            for (const payload of payloads) {
                const markerOffset = payload.indexOf(CHUNK_LINK_MARKER[0]);
                if (markerOffset === -1) continue;
                assert.deepEqual(payload.subarray(markerOffset, markerOffset + 4), CHUNK_LINK_MARKER);
                assert.ok([...payload.subarray(markerOffset + 4)].every((byte) => byte === EMPTY_SPACE_MARKER));
            }
        });
    }
});

test("failed insertion preserves chunk order, pending maps, deletes, and cache", async () => {
    const adapter = new MemoryDataAdapter();
    const { stream } = await createInitializedStream([
        { id: "a0", payload: linkedPayload(encoder.encode("first")) },
        { id: "a1", payload: linkedPayload(encoder.encode("middle")) },
        { id: "a2", payload: encoder.encode("last") },
    ], { adapter });
    const first = getChunkIds(stream)[0];
    const idsBefore = getChunkIds(stream);
    const pendingBefore = new Map(internal(stream).pendingChunks);
    internal(stream).pendingDeletes.add("pending-delete");
    const deletesBefore = new Set(internal(stream).pendingDeletes);
    adapter.failAfter("readBinary", 2);

    await rejectsWithCode(
        stream.writeBytes({ chunkId: first, offset: 1 }, encoder.encode("insert"), true),
        "IO_ERROR",
    );
    assert.deepEqual(getChunkIds(stream), idsBefore);
    assert.deepEqual(internal(stream).pendingChunks, pendingBefore);
    assert.deepEqual(internal(stream).pendingDeletes, deletesBefore);
    assert.deepEqual(await internal(stream).getChunkPayload(idsBefore[0]), linkedPayload(encoder.encode("first")));
    assert.deepEqual(await internal(stream).getChunkPayload(idsBefore[1]), linkedPayload(encoder.encode("middle")));
});

test("failed append restores all staged state and succeeds when retried", async () => {
    const adapter = new MemoryDataAdapter();
    const { stream } = await createInitializedStream([], { adapter });
    await stream.append("initial");
    const before = snapshotPendingState(stream);
    const originalInsert = internal(stream).insertRawBytesLocked.bind(stream);
    internal(stream).insertRawBytesLocked = async (...args) => {
        await originalInsert(...args);
        throw new Error("Injected failure after insertion staging");
    };

    await assert.rejects(stream.append("tail"), /Injected failure after insertion staging/);
    assertPendingStateMatches(stream, before);

    internal(stream).insertRawBytesLocked = originalInsert;
    await stream.append("tail");
    assert.equal(await stream.read(), "initialtail");
});

test("flush persists CREATE and UPDATE records and repeated flush is a no-op", async () => {
    const adapter = new MemoryDataAdapter();
    const stream = new FileStream(adapter, "flush-actions-db");
    await stream.append("create");
    await stream.flush();
    const chunkId = getChunkIds(stream)[0];
    const firstFile = new Uint8Array(await adapter.readBinary(`flush-actions-db/chunks/${chunkId}.md`));
    const firstPayload = await internal(stream).readChunk(chunkId);
    assert.deepEqual(firstPayload, encoder.encode("create"));

    const writesBefore = adapter.calls.get("writeBinary");
    await stream.flush();
    assert.equal(adapter.calls.get("writeBinary"), writesBefore);

    await stream.writeBytes(0, encoder.encode("U"));
    await stream.flush();
    assert.deepEqual(await internal(stream).readChunk(chunkId), encoder.encode("Ureate"));
    assert.notDeepEqual(new Uint8Array(await adapter.readBinary(`flush-actions-db/chunks/${chunkId}.md`)), firstFile);
});

test("flush records CREATE, UPDATE, and DELETE actions with pending-update precedence", async () => {
    const adapter = new MemoryDataAdapter();
    const actions = [];
    const originalAppend = adapter.append.bind(adapter);
    adapter.append = async (path, data) => {
        if (path.endsWith("filestream.wal")) {
            const action = data.match(/ \| (CREATE|UPDATE|DELETE) \| /)?.[1];
            if (action) actions.push(action);
        }
        return originalAppend(path, data);
    };

    const stream = new FileStream(adapter, "wal-actions-db");
    await stream.append("created");
    await stream.flush();
    assert.deepEqual(actions, ["CREATE"]);

    actions.length = 0;
    await stream.writeBytes(0, encoder.encode("U"));
    await stream.flush();
    assert.deepEqual(actions, ["UPDATE"]);

    actions.length = 0;
    const chunkId = getChunkIds(stream)[0];
    internal(stream).pendingChunks.set(chunkId, encoder.encode("updated"));
    internal(stream).pendingDeletes.add(chunkId);
    await stream.flush();
    assert.deepEqual(actions, ["UPDATE"]);
    assert.equal(adapter.files.has(`wal-actions-db/chunks/${chunkId}.md`), true);

    actions.length = 0;
    internal(stream).pendingDeletes.add(chunkId);
    await stream.flush();
    assert.deepEqual(actions, ["DELETE"]);
    assert.equal(adapter.files.has(`wal-actions-db/chunks/${chunkId}.md`), false);
});

test("WAL creation failure preserves pending changes for a later flush", async () => {
    const adapter = new MemoryDataAdapter();
    const stream = new FileStream(adapter, "wal-create-failure-db");
    await stream.append("pending");
    adapter.failNext("write");

    await rejectsWithCode(stream.flush(), "IO_ERROR");
    assert.ok(internal(stream).pendingChunks.size > 0);
    await stream.flush();
    assert.equal(await new FileStream(adapter, "wal-create-failure-db").read(), "pending");
});

test("flush failures preserve pending state across WAL append and later chunk writes", async (t) => {
    await t.test("WAL append failure", async () => {
        const adapter = new MemoryDataAdapter();
        const stream = new FileStream(adapter, "wal-append-failure-db");
        await stream.append("pending");
        adapter.failNext("append");
        await rejectsWithCode(stream.flush(), "IO_ERROR");
        assert.ok(internal(stream).pendingChunks.size > 0);
        await stream.flush();
        assert.equal(await new FileStream(adapter, "wal-append-failure-db").read(), "pending");
    });

    await t.test("second physical chunk write fails after the first succeeds", async () => {
        const adapter = new MemoryDataAdapter();
        const stream = new FileStream(adapter, "second-chunk-failure-db");
        await stream.append("A".repeat(CHUNK_SIZE));
        await stream.append("B");
        adapter.failAfter("writeBinary", 1);
        await rejectsWithCode(stream.flush(), "IO_ERROR");
        assert.equal(internal(stream).pendingChunks.size, 2);

        const reopened = new FileStream(adapter, "second-chunk-failure-db");
        assert.equal(await reopened.read(), "A".repeat(CHUNK_SIZE) + "B");
    });

    await t.test("partial physical write is repaired by WAL recovery", async () => {
        const adapter = new MemoryDataAdapter();
        const stream = new FileStream(adapter, "partial-write-failure-db");
        await stream.append("complete value");
        adapter.failBinaryWritePartiallyAfter(0, 3);
        await rejectsWithCode(stream.flush(), "IO_ERROR");

        const reopened = new FileStream(adapter, "partial-write-failure-db");
        assert.equal(await reopened.read(), "complete value");
    });

    await t.test("WAL cleanup failure keeps pending state and can be retried", async () => {
        const adapter = new MemoryDataAdapter();
        const stream = new FileStream(adapter, "wal-close-failure-db");
        await stream.append("saved then cleanup failed");
        adapter.failNext("trashSystem");
        await rejectsWithCode(stream.flush(), "IO_ERROR");
        assert.ok(internal(stream).pendingChunks.size > 0);
        await stream.flush();
        assert.equal(await new FileStream(adapter, "wal-close-failure-db").read(), "saved then cleanup failed");
    });
});

test("flush deletes staged chunks and removes them from the cache", async () => {
    const adapter = new MemoryDataAdapter();
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("one") },
        { id: "0002", payload: encoder.encode("two") },
    ], { adapter });
    const removedId = "0002";
    await internal(stream).getChunkPayload(removedId);
    internal(stream).pendingDeletes.add(removedId);

    await stream.flush();
    assert.equal(adapter.files.has(`test-db/chunks/${removedId}.md`), false);
    assert.equal(internal(stream).chunkCache.has(removedId), false);
    await rejectsWithCode(internal(stream).getChunkPayload(removedId), "CORRUPTED_DATA");
});

test("flush retries a physical deletion failure after WAL replay", async () => {
    const adapter = new MemoryDataAdapter();
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("one") },
        { id: "0002", payload: encoder.encode("two") },
    ], { adapter });
    internal(stream).pendingDeletes.add("0002");
    adapter.failNext("remove");

    await rejectsWithCode(stream.flush(), "IO_ERROR");
    assert.ok(internal(stream).pendingDeletes.has("0002"));
    await stream.flush();
    assert.equal(adapter.files.has("test-db/chunks/0002.md"), false);
});

test("flush retries after a later deletion fails", async () => {
    const adapter = new MemoryDataAdapter();
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("one") },
        { id: "0002", payload: encoder.encode("two") },
        { id: "0003", payload: encoder.encode("three") },
    ], { adapter });
    for (const id of ["0001", "0002", "0003"]) {
        internal(stream).pendingDeletes.add(id);
    }
    adapter.failAfter("remove", 1);

    await rejectsWithCode(stream.flush(), "IO_ERROR");
    assert.equal(adapter.files.has("test-db/chunks/0001.md"), false);
    assert.equal(adapter.files.has("test-db/chunks/0002.md"), true);
    assert.equal(internal(stream).pendingDeletes.size, 3);

    await stream.flush();
    for (const id of ["0001", "0002", "0003"]) {
        assert.equal(adapter.files.has(`test-db/chunks/${id}.md`), false);
    }
});

test("append handles empty, boundary, multi-chunk, and Unicode cases", async (t) => {
    const cases = [
        ["empty initial append", "", ""],
        ["exact chunk then append", "A".repeat(CHUNK_SIZE) + "B", "A".repeat(CHUNK_SIZE) + "B"],
        ["multiple chunks", "C".repeat(CHUNK_SIZE * 2 + 7), "C".repeat(CHUNK_SIZE * 2 + 7)],
        ["Unicode across physical boundary", "x".repeat(CHUNK_SIZE - 2) + "😀", "x".repeat(CHUNK_SIZE - 2) + "😀"],
    ];

    for (const [label, value, expected] of cases) {
        await t.test(label, async () => {
            const { adapter, stream } = await createInitializedStream();
            if (value) {
                const split = Math.floor(value.length / 2);
                await stream.append(value.slice(0, split));
                await stream.append(value.slice(split));
            } else {
                await stream.append(value);
            }
            assert.equal(await stream.read(), expected);
            await stream.flush();
            assert.equal(await new FileStream(adapter, "test-db").read(), expected);
        });
    }
});

test("append handles one to three bytes of remaining payload capacity", async (t) => {
    for (const freeBytes of [1, 2, 3]) {
        await t.test(`${freeBytes} bytes remaining`, async () => {
            const adapter = new MemoryDataAdapter();
            const payload = new Uint8Array(CHUNK_SIZE - freeBytes).fill(0x61);
            const { stream } = await createInitializedStream([
                { id: "a0", payload },
            ], { adapter });
            const appended = "Z".repeat(freeBytes + 4);

            await stream.append(appended);
            const expected = "a".repeat(payload.byteLength) + appended;
            assert.equal(await stream.read(), expected);
            assert.equal(getChunkIds(stream).length, 2);

            await stream.flush();
            assert.equal(await new FileStream(adapter, "test-db").read(), expected);
        });
    }
});

test("append against a pending final-chunk deletion fails without changing state", async () => {
    const { stream } = await createInitializedStream([
        { id: "0001", payload: encoder.encode("value") },
    ]);
    internal(stream).pendingDeletes.add("0001");
    const before = snapshotPendingState(stream);

    await rejectsWithCode(stream.append("tail"), "CORRUPTED_DATA");
    assertPendingStateMatches(stream, before);
});

test("append works after staged overwrite, insertion, and linked chunks", async (t) => {
    await t.test("after overwrite and insertion", async () => {
        const { stream } = await createInitializedStream();
        await stream.write("abcdef");
        await stream.writeBytes(1, encoder.encode("X"));
        await stream.writeBytes(3, encoder.encode("+"), true);
        await stream.append("tail");
        assert.equal(await stream.read(), "aXc+deftail");
    });

    await t.test("after multiple linked chunks", async () => {
        const { adapter, stream } = await createInitializedStream([
            { id: "a0", payload: linkedPayload(encoder.encode("one")) },
            { id: "a1", payload: linkedPayload(encoder.encode("two")) },
            { id: "a2", payload: encoder.encode("three") },
        ]);
        await stream.append("tail");
        assert.equal(await stream.read(), "onetwothreetail");
        await stream.flush();
        assert.equal(await new FileStream(adapter, "test-db").read(), "onetwothreetail");
    });
});

test("recovery replays CREATE, UPDATE, DELETE in order and is idempotent", async () => {
    const adapter = new MemoryDataAdapter();
    adapter.directories.add("recover-db");
    adapter.directories.add("recover-db/chunks");
    addChunk(adapter, "recover-db", "chunk-b", encoder.encode("old"));

    await writeWalRecords(adapter, "recover-db", [
        { type: "FILESTREAM_CHUNK", action: "CREATE", path: "chunk-a", data: encodeBytes(encoder.encode("first")) },
        { type: "FILESTREAM_CHUNK", action: "UPDATE", path: "chunk-a", data: encodeBytes(encoder.encode("second")) },
        { type: "FILESTREAM_CHUNK", action: "DELETE", path: "chunk-b", data: "" },
    ]);

    const stream = new FileStream(adapter, "recover-db");
    await stream.initialize();
    assert.deepEqual(getChunkIds(stream), ["chunk-a"]);
    assert.equal(decoder.decode((await stream.readBytes(0, 6)).bytes), "second");
    assert.equal(adapter.files.has("recover-db/chunks/chunk-b.md"), false);
    assert.equal(adapter.files.has("recover-db/.wal/filestream.wal"), false);

    await internal(stream).recover();
    assert.equal(await stream.read(), "second");
});

test("recovery supports idempotent delete and CREATE replacing an existing chunk", async () => {
    const adapter = new MemoryDataAdapter();
    adapter.directories.add("recover-repeat-db");
    adapter.directories.add("recover-repeat-db/chunks");
    addChunk(adapter, "recover-repeat-db", "chunk-a", encoder.encode("old"));
    await writeWalRecords(adapter, "recover-repeat-db", [
        { type: "FILESTREAM_CHUNK", action: "CREATE", path: "chunk-a", data: encodeBytes(encoder.encode("new")) },
        { type: "FILESTREAM_CHUNK", action: "DELETE", path: "gone", data: "" },
    ]);

    const stream = new FileStream(adapter, "recover-repeat-db");
    await stream.initialize();
    assert.equal(await stream.read(), "new");
});

test("recovery preserves DELETE then CREATE and CREATE then DELETE order", async (t) => {
    await t.test("DELETE then CREATE restores the new chunk", async () => {
        const adapter = new MemoryDataAdapter();
        adapter.directories.add("recover-delete-create-db");
        adapter.directories.add("recover-delete-create-db/chunks");
        addChunk(adapter, "recover-delete-create-db", "chunk-a", encoder.encode("old"));
        await writeWalRecords(adapter, "recover-delete-create-db", [
            { type: "FILESTREAM_CHUNK", action: "DELETE", path: "chunk-a", data: "" },
            { type: "FILESTREAM_CHUNK", action: "CREATE", path: "chunk-a", data: encodeBytes(encoder.encode("new")) },
        ]);

        const stream = new FileStream(adapter, "recover-delete-create-db");
        await stream.initialize();
        assert.equal(await stream.read(), "new");
    });

    await t.test("CREATE then DELETE leaves no chunk", async () => {
        const adapter = new MemoryDataAdapter();
        adapter.directories.add("recover-create-delete-db");
        adapter.directories.add("recover-create-delete-db/chunks");
        await writeWalRecords(adapter, "recover-create-delete-db", [
            { type: "FILESTREAM_CHUNK", action: "CREATE", path: "chunk-a", data: encodeBytes(encoder.encode("new")) },
            { type: "FILESTREAM_CHUNK", action: "DELETE", path: "chunk-a", data: "" },
        ]);

        const stream = new FileStream(adapter, "recover-create-delete-db");
        await stream.initialize();
        assert.deepEqual(getChunkIds(stream), []);
        assert.equal(await stream.read(), "");
    });
});

test("recovery retries after WAL discard fails", async () => {
    const adapter = new MemoryDataAdapter();
    adapter.directories.add("recover-discard-retry-db");
    adapter.directories.add("recover-discard-retry-db/chunks");
    const walPath = await writeWalRecords(adapter, "recover-discard-retry-db", [
        { type: "FILESTREAM_CHUNK", action: "CREATE", path: "chunk-a", data: encodeBytes(encoder.encode("recovered")) },
    ]);
    adapter.failNext("trashSystem");

    const stream = new FileStream(adapter, "recover-discard-retry-db");
    await rejectsWithCode(stream.initialize(), "RECOVERY_FAILED");
    assert.equal(adapter.files.has(walPath), true);
    await stream.initialize();
    assert.equal(await stream.read(), "recovered");
    assert.equal(adapter.files.has(walPath), false);
});

test("recovery rejects UPDATE for a missing chunk and preserves WAL for retry", async () => {
    const adapter = new MemoryDataAdapter();
    adapter.directories.add("recover-missing-update-db");
    adapter.directories.add("recover-missing-update-db/chunks");
    const walPath = await writeWalRecords(adapter, "recover-missing-update-db", [
        { type: "FILESTREAM_CHUNK", action: "UPDATE", path: "missing", data: encodeBytes(encoder.encode("value")) },
    ]);

    const stream = new FileStream(adapter, "recover-missing-update-db");
    await rejectsWithCode(stream.initialize(), "RECOVERY_FAILED");
    assert.equal(adapter.files.has(walPath), true);

    addChunk(adapter, "recover-missing-update-db", "missing", encoder.encode("old"));
    await stream.initialize();
    assert.equal(await stream.read(), "value");
    assert.equal(adapter.files.has(walPath), false);
});

test("recovery rejects unsupported record types and invalid chunk paths", async (t) => {
    const cases = [
        ["unsupported type", { type: "OTHER", action: "CREATE", path: "chunk", data: "" }],
        ["path traversal", { type: "FILESTREAM_CHUNK", action: "CREATE", path: "../escape", data: encodeBytes(encoder.encode("x")) }],
    ];
    for (const [label, record] of cases) {
        await t.test(label, async () => {
            const adapter = new MemoryDataAdapter();
            adapter.directories.add("recover-invalid-db");
            adapter.directories.add("recover-invalid-db/chunks");
            await writeWalRecords(adapter, "recover-invalid-db", [record]);
            const stream = new FileStream(adapter, "recover-invalid-db");
            await rejectsWithCode(stream.initialize(), "RECOVERY_FAILED");
            assert.equal(adapter.files.has("recover-invalid-db/.wal/filestream.wal"), true);
        });
    }
});

test("recovery rejects malformed Base64 and retries after a replay failure", async () => {
    const adapter = new MemoryDataAdapter();
    adapter.directories.add("recover-retry-db");
    adapter.directories.add("recover-retry-db/chunks");
    const walPath = await writeWalRecords(adapter, "recover-retry-db", [
        { type: "FILESTREAM_CHUNK", action: "CREATE", path: "chunk-a", data: encodeBytes(encoder.encode("valid")) },
        { type: "FILESTREAM_CHUNK", action: "CREATE", path: "chunk-b", data: "%%%" },
    ]);

    const stream = new FileStream(adapter, "recover-retry-db");
    await rejectsWithCode(stream.initialize(), "RECOVERY_FAILED");
    assert.equal(internal(stream).initialized, false);
    assert.deepEqual(getChunkIds(stream), []);
    assert.equal(adapter.files.has(walPath), true);
    const walContents = await adapter.read(walPath);
    adapter.putFile(walPath, walContents.replace("%%%", encodeBytes(encoder.encode("repaired"))));

    await stream.initialize();
    assert.equal(decoder.decode((await stream.readBytes(0, 5)).bytes), "valid");
    assert.equal(decoder.decode((await internal(stream).readChunk("chunk-b"))), "repaired");
});

test("recovery rejects truncated WAL records and succeeds after repair", async (t) => {
    const cases = [
        ["missing fields", "1 | FILESTREAM_CHUNK | CREATE"],
        ["truncated encoded data", "1 | FILESTREAM_CHUNK | CREATE | chunk-a | YW"],
    ];

    for (const [label, recordLine] of cases) {
        await t.test(label, async () => {
            const adapter = new MemoryDataAdapter();
            adapter.directories.add("recover-truncated-wal-db");
            adapter.directories.add("recover-truncated-wal-db/chunks");
            const walPath = await writeWalRecords(adapter, "recover-truncated-wal-db", []);
            const header = String(adapter.files.get(walPath)).split("\n", 1)[0];
            adapter.putFile(walPath, `${header}\n${recordLine}`);

            const stream = new FileStream(adapter, "recover-truncated-wal-db");
            await rejectsWithCode(stream.initialize(), "RECOVERY_FAILED");
            assert.equal(internal(stream).initialized, false);
            assert.equal(adapter.files.has(walPath), true);

            const validWal = await writeWalRecords(adapter, "recover-truncated-wal-db", [
                { type: "FILESTREAM_CHUNK", action: "CREATE", path: "chunk-a", data: encodeBytes(encoder.encode("repaired")) },
            ], "repair");
            adapter.putFile(walPath, adapter.files.get(validWal));
            adapter.files.delete(validWal);

            await stream.initialize();
            assert.equal(await stream.read(), "repaired");
            assert.equal(internal(stream).initialized, true);
        });
    }
});

test("failed flush followed by a new stream recovers the committed WAL", async () => {
    const adapter = new MemoryDataAdapter();
    const stream = new FileStream(adapter, "flush-reopen-recovery-db");
    await stream.append("recover the write");
    adapter.failNext("writeBinary");
    await rejectsWithCode(stream.flush(), "IO_ERROR");

    const reopened = new FileStream(adapter, "flush-reopen-recovery-db");
    assert.equal(await reopened.read(), "recover the write");
    assert.equal(adapter.files.has("flush-reopen-recovery-db/.wal/filestream.wal"), false);
});

test("mixed UTF-8 writes and reads match a byte-oriented reference after reload", async () => {
    const adapter = new MemoryDataAdapter();
    const stream = new FileStream(adapter, "reference-db");
    const referenceDecoder = new TextDecoder("utf-8", { fatal: true });
    let expected = "x".repeat(CHUNK_SIZE - 1) + "😀tail";

    const assertMatches = async (target) => {
        assert.equal(await target.read(), expected);
        assert.equal(await target.getOffset(), encoder.encode(expected).byteLength);
    };

    const overwriteReference = (offset, value) => {
        const current = encoder.encode(expected);
        const replacement = encoder.encode(value);
        const updated = new Uint8Array(Math.max(current.byteLength, offset + replacement.byteLength));
        updated.set(current);
        updated.set(replacement, offset);
        expected = referenceDecoder.decode(updated);
    };

    const insertReference = (offset, value) => {
        const current = encoder.encode(expected);
        const inserted = encoder.encode(value);
        const updated = new Uint8Array(current.byteLength + inserted.byteLength);
        updated.set(current.subarray(0, offset));
        updated.set(inserted, offset);
        updated.set(current.subarray(offset), offset + inserted.byteLength);
        expected = referenceDecoder.decode(updated);
    };

    await stream.write(expected);
    await assertMatches(stream);

    await stream.write(12, "MARK");
    overwriteReference(12, "MARK");
    await assertMatches(stream);

    const insertionOffset = CHUNK_SIZE - 4;
    await stream.shiftWrite(insertionOffset, "🙂INSERT🙂");
    insertReference(insertionOffset, "🙂INSERT🙂");
    await assertMatches(stream);

    await stream.append("\nlast line");
    expected += "\nlast line";
    await assertMatches(stream);

    await stream.flush();
    const reopened = new FileStream(adapter, "reference-db");
    await assertMatches(reopened);

    await reopened.write("");
    expected = "";
    await assertMatches(reopened);
});

test("seeded mutation sequence matches an independent byte-array model", async () => {
    const adapter = new MemoryDataAdapter();
    let stream = new FileStream(adapter, "seeded-reference-db");
    let expected = "x".repeat(CHUNK_SIZE - 8);
    let seed = 0x5eed1234;
    const random = (limit) => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed % limit;
    };
    const check = async () => {
        assert.equal(await stream.read(), expected);
        assert.equal(await stream.getOffset(), encoder.encode(expected).byteLength);
    };

    await stream.write(expected);
    await check();

    for (let index = 0; index < 36; index += 1) {
        const current = encoder.encode(expected);
        const operation = random(3);

        if (operation === 0) {
            const value = String.fromCharCode(97 + random(26)).repeat(1 + random(4));
            await stream.append(value);
            expected += value;
        } else if (operation === 1) {
            const offset = random(Math.max(1, current.byteLength));
            const value = String.fromCharCode(65 + random(26));
            await stream.writeBytes(offset, encoder.encode(value));
            const updated = current.slice();
            updated[offset] = value.charCodeAt(0);
            expected = decoder.decode(updated);
        } else {
            const offset = random(current.byteLength + 1);
            const value = String.fromCharCode(48 + random(10)).repeat(1 + random(3));
            await stream.writeBytes(offset, encoder.encode(value), true);
            expected = expected.slice(0, offset) + value + expected.slice(offset);
        }

        await check();

        if (index % 9 === 8) {
            await stream.flush();
            stream = new FileStream(adapter, "seeded-reference-db");
            await check();
        }
    }

    await stream.flush();
    stream = new FileStream(adapter, "seeded-reference-db");
    await check();
});

test("concurrent append calls preserve every complete value", async () => {
    const stream = new FileStream(new MemoryDataAdapter(), "concurrent-append-db");
    const values = Array.from({ length: 32 }, (_, index) => `entry-${index}|`);

    await Promise.all(values.map((value) => stream.append(value)));

    const actualValues = (await stream.read()).split("|").filter(Boolean).sort();
    assert.deepEqual(actualValues, values.map((value) => value.slice(0, -1)).sort());
    assert.equal(await stream.getOffset(), encoder.encode(values.join("")).byteLength);
});

test("concurrent overwrites and flush do not lose staged changes", async () => {
    const adapter = new MemoryDataAdapter();
    let stream = new FileStream(adapter, "concurrent-flush-db");
    const length = 96;
    const expected = new Array(length).fill(".");
    await stream.write(expected.join(""));

    const mutations = expected.map(async (_, index) => {
        const value = String.fromCharCode(65 + (index % 26));
        expected[index] = value;
        await stream.writeBytes(index, encoder.encode(value));
    });

    await Promise.all([
        ...mutations,
        stream.flush(),
    ]);

    const expectedText = expected.join("");
    assert.equal(await stream.read(), expectedText);
    await stream.flush();

    stream = new FileStream(adapter, "concurrent-flush-db");
    assert.equal(await stream.read(), expectedText);
});

test("empty and zero-length overwrites and inserts preserve staged state", async () => {
    const { stream } = await createInitializedStream();
    await stream.write("stable 😀 value");
    const before = snapshotPendingState(stream);

    await stream.writeBytes(0, new Uint8Array());
    await stream.writeBytes(2, new Uint8Array(), true);
    await stream.writeString(2, "");
    await stream.writeString(2, "", true);
    await stream.shiftWrite(2, "");

    assertPendingStateMatches(stream, before);
    assert.equal(await stream.read(), "stable 😀 value");
});

test("seeded Unicode mutations match the reference at UTF-8 boundaries", async () => {
    const adapter = new MemoryDataAdapter();
    let stream = new FileStream(adapter, "unicode-reference-db");
    let expected = "x".repeat(CHUNK_SIZE - 12) + "a¢€😀Z";
    let seed = 0x71c0ffee;
    const random = (limit) => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed % limit;
    };
    const symbols = ["a", "¢", "€", "😀"];
    const sameWidthReplacement = new Map([
        [1, ["a", "z"]],
        [2, ["¢", "β"]],
        [3, ["€", "漢"]],
        [4, ["😀", "🚀"]],
    ]);
    const byteOffset = (characters, index) =>
        encoder.encode(characters.slice(0, index).join("")).byteLength;
    const assertMatches = async () => {
        assert.equal(await stream.read(), expected);
        assert.equal(await stream.getOffset(), encoder.encode(expected).byteLength);
    };

    await stream.write(expected);
    await assertMatches();

    for (let step = 0; step < 30; step += 1) {
        const characters = Array.from(expected);
        const operation = random(3);

        if (operation === 0) {
            const index = random(characters.length + 1);
            const value = symbols[random(symbols.length)];
            await stream.writeBytes(byteOffset(characters, index), encoder.encode(value), true);
            characters.splice(index, 0, value);
            expected = characters.join("");
        } else if (operation === 1) {
            const index = random(characters.length);
            const width = encoder.encode(characters[index]).byteLength;
            const options = sameWidthReplacement.get(width);
            const value = options[random(options.length)];
            await stream.writeBytes(byteOffset(characters, index), encoder.encode(value));
            characters[index] = value;
            expected = characters.join("");
        } else {
            const value = symbols[random(symbols.length)];
            await stream.append(value);
            expected += value;
        }

        await assertMatches();

        if (step % 10 === 9) {
            await stream.flush();
            stream = new FileStream(adapter, "unicode-reference-db");
            await assertMatches();
        }
    }

    await stream.flush();
    stream = new FileStream(adapter, "unicode-reference-db");
    await assertMatches();
});
