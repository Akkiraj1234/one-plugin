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

    failNext(method, error = new Error(`Simulated ${method} failure`)) {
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
