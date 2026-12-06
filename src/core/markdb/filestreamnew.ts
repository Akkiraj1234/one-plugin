import type { WAL, WALReader, WALRecord, WALHeader } from "./wal";
import type { DataAdapter } from "obsidian";
import { MarkDbWALReader, MarkDbWAL } from "./wal";
import { ChunkManager } from "./chunkManager";
import { Vault } from "obsidian";
import { MarkDbError } from "./errors";
import { AsyncMutex } from "@/utils";
import { MarkDB, MarkdbVersion } from ".";

const CHUNK_HEADER = "CHUNK_HEADER";
const INDEX_HEADER = "INDEX_HEADER";
const CHUNK_SIZE = 65_536;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });


type FileStreamName =
    typeof CHUNK_HEADER |
    typeof INDEX_HEADER;

interface FileStreamHeader {
    name: FileStreamName;
    version: string;
    fileSize: number;
    commitID: string;
}

type ChunkIndex = {
    chunkId: string;
    offset: number;
};

type StreamPosition =
    number |
    ChunkIndex;


/**
 * Generates a serialized FileStream header.
 *
 * The header contains the file type, MarkDB format version, current file size,
 * and commit identifier. Each field is separated by a pipe (`|`), and the
 * header is terminated with a newline character.
 *
 * @param name - The type of FileStream, either CHUNK_HEADER or INDEX_HEADER.
 * @param file_size - The current size of the file in bytes.
 * @param commitID - The identifier of the commit associated with the file.
 * @returns A serialized header string terminated with a newline character.
 */
function generateHeader(name: FileStreamName, file_size: number, commitID: string): string {
    return `${name} | ${MarkdbVersion} | ${file_size} | ${commitID}\n`
}

/**
 * Parses and validates a serialized FileStream header.
 *
 * Extracts the file type, format version, file size, and commit identifier
 * from the provided header string.
 *
 * The parser validates the field count, required fields, supported file type,
 * and file size before returning the parsed header.
 *
 * @param raw_text - The serialized FileStream header to parse.
 * @returns A validated FileStreamHeader containing the extracted metadata.
 * @throws {MarkDbError} Throws CORRUPTED_DATA if the header is malformed,
 * contains missing fields, has an unsupported file type, or contains
 * an invalid file size.
 */
function parse_header(raw_text: string): FileStreamHeader {
    const data = raw_text.trim().split("|").map(x => x.trim());

    if (data.length !== 4) {
        throw MarkDbError.corruptedData("Corrupted header: invalid field count");
    }

    const [name, version, fileSize, commitID] = data;
    const parsedFileSize = Number(fileSize);

    if (!name || !version || !fileSize || !commitID) {
        throw MarkDbError.corruptedData("Corrupted header: missing fields");
    }

    if (name !== CHUNK_HEADER && name !== INDEX_HEADER) {
        throw MarkDbError.corruptedData("Corrupted header: invalid file type");
    }

    if (!Number.isSafeInteger(parsedFileSize) || parsedFileSize < 0) {
        throw MarkDbError.corruptedData("Corrupted header: invalid file size");
    }

    return { name, version, fileSize: parsedFileSize, commitID };
}


/**
 * Provides low-level read and write access to MarkDB's continuous,
 * chunk-backed storage stream.
 *
 * FileStream presents multiple physical chunk files as one logical
 * address space. It handles position resolution, chunk traversal,
 * byte-level reading and writing, and physical file access.
 *
 * ## Addressing
 *
 * The stream uses fixed logical chunk boundaries defined by CHUNK_SIZE.
 * A global byte offset can be resolved into a chunk index and a
 * relative offset within that chunk.
 *
 * Positions can also be provided as a ChunkIndex:
 *
 * {
 *     chunkId: string;
 *     offset: number;
 * }
 *
 * ChunkIndex provides a stable reference to a physical chunk and a
 * relative byte position. Its global position can change when chunks
 * are inserted before it, but the reference itself remains valid.
 *
 * ## Encoding
 *
 * All logical offsets and lengths are measured in UTF-8 bytes,
 * not characters or JavaScript UTF-16 code units.
 *
 * FileStream handles UTF-8 encoding and decoding when interacting
 * with the string-based storage adapter.
 *
 * ## Responsibilities
 *
 * FileStream is responsible for:
 * - Reading and writing across chunk boundaries.
 * - Resolving global offsets and chunk-relative positions.
 * - Accessing physical chunk files.
 * - Maintaining a continuous logical stream over multiple chunks.
 * - Validating chunk headers and persisted chunk data.
 * - Synchronizing operations where required.
 *
 * FileStream does NOT manage:
 * - Database records or their layouts.
 * - Record allocation or free-space management.
 * - Index structures or index synchronization.
 * - Record reorganization or movement.
 * - The meaning or interpretation of stored data.
 *
 * These responsibilities belong to the database and its
 * associated managers.
 *
 * ## Chunk management
 *
 * ChunkManager owns chunk identities and their ordering.
 * FileStream relies on it to locate chunks and traverse the stream.
 *
 * Physical chunk files are storage containers. FileStream does not
 * interpret their contents or decide how the database should use
 * available storage regions.
 *
 * @remarks
 * This class is intentionally a low-level storage abstraction.
 * Its goal is to provide continuous byte-oriented access without
 * coupling storage operations to database-level implementation details.
 */
export class FileStream {
    private readonly indexPath: string;
    private readonly chunksPath: string;
    private readonly mutex = new AsyncMutex();

    private WALwritter: WAL;
    private chunkManager!: ChunkManager;

    /**
     * Creates a FileStream instance with the provided storage adapter and root directory.
     *
     * Initializes the paths used for the index and chunk storage directories,
     * and creates a WAL writer associated with the provided adapter.
     *
     * This constructor is private. Instances must be created through the
     * appropriate initialization flow.
     *
     * @param adapter - Obsidian DataAdapter used for filesystem operations.
     * @param root - Root directory where FileStream data is stored.
     */
    private constructor(readonly adapter: DataAdapter, private readonly root: string) {
        this.indexPath = `${root}/index.md`;
        this.chunksPath = `${root}/chunks`;

        this.WALwritter = new MarkDbWAL(this.adapter);
    }

    /**
     * Creates and initializes a FileStream instance.
     *
     * Loads existing chunk IDs from the filesystem and initializes
     * the ChunkManager before returning the instance.
     *
     * @param adapter - Obsidian data adapter.
     * @param root - Root directory of the FileStream.
     * @returns An initialized FileStream instance.
     */
    async initialize(): Promise<void> {
        const ids = await this.getAllChunksIds(this.chunksPath);
        this.chunkManager = new ChunkManager(ids);
    }

    /**
     * Reads a continuous range of bytes from the FileStream.
     *
     * The starting position can be provided as either:
     * - A numeric global byte offset within the logical stream.
     * - A ChunkIndex containing a chunk ID and a relative byte offset.
     *
     * ChunkIndex positions are resolved to their current global offset using
     * the current chunk ordering. This allows callers to retain stable physical
     * references even when chunks are inserted or reordered.
     *
     * ## Reading behaviour
     *
     * - Reads are performed continuously across chunk boundaries.
     * - CHUNK_SIZE defines the logical byte capacity of each chunk.
     * - Chunk boundaries are determined by fixed logical offsets, not by the
     *   actual amount of content stored in a chunk.
     * - Empty or unused regions are still part of the logical address space.
     * - FileStream does not interpret, organize, or validate database records.
     *   Those responsibilities belong to the database layer.
     * - Reading stops when the requested length is satisfied or no subsequent
     *   chunk exists.
     * - If the requested range extends beyond the available chunks, the
     *   available bytes are returned.
     *
     * ## Encoding
     *
     * All offsets and lengths are measured in UTF-8 bytes, not characters
     * or JavaScript UTF-16 code units.
     *
     * The returned data is decoded as UTF-8. Invalid UTF-8 sequences cause
     * decoding to fail because the decoder uses fatal mode.
     *
     * ## Concurrency
     *
     * The actual read operation runs under the FileStream mutex to prevent
     * concurrent operations from interfering with the read.
     *
     * @param position - Global byte offset or stable chunk-relative position.
     * @param length - Number of bytes to read.
     *
     * @returns The decoded UTF-8 content read from the stream.
     *
     * @throws {MarkDbError} If the position or length is invalid.
     * @throws {MarkDbError} If the requested range exceeds the safe integer limit.
     * @throws {MarkDbError} If a referenced chunk cannot be resolved or read.
     * @throws {TypeError} If the resulting bytes contain invalid UTF-8.
     */
    async read(position: StreamPosition, length: number): Promise<string> {
        if (!Number.isSafeInteger(length) || length < 0) {
            throw MarkDbError.invalidArgument(
                "Length must be a non-negative safe integer."
            );
        }

        const offset = typeof position === "number"
            ? position
            : await this.getGlobalOffset(position);

        if (!Number.isSafeInteger(offset) || offset < 0) {
            throw MarkDbError.invalidArgument("Invalid stream offset.");
        }

        if (!Number.isSafeInteger(offset + length)) {
            throw MarkDbError.invalidArgument("Read range exceeds safe integer limit.");
        }

        if (length === 0) return "";

        return this.mutex.runExclusive(async () => {
            const chunkIndex = Math.floor(offset / CHUNK_SIZE);
            const result: Uint8Array[] = [];

            let current = this.chunkManager.get_id_at(chunkIndex);
            let localOffset = offset % CHUNK_SIZE;
            let remaining = length;


            while (current !== null && remaining > 0) {
                const payload = await this.readChunk(current);
                const bytes = encoder.encode(payload);

                const available = Math.min(
                    remaining,
                    CHUNK_SIZE - localOffset
                );

                if (available > 0) {
                    result.push(bytes.slice(localOffset, localOffset + available));
                    remaining -= available;
                }
                localOffset = 0;
                current = this.chunkManager.get_next_id(current);
            }

            const totalLength = result.reduce((sum, part) => sum + part.length, 0);
            const combined = new Uint8Array(totalLength);

            let cursor = 0;
            for (const part of result) {
                combined.set(part, cursor);
                cursor += part.length;
            }

            return decoder.decode(combined);
        });
    }

    async write(offset: number, length: number): Promise<void> {

    }

    async append(data: string): Promise<void> {

    }

    async getOffset(): Promise<number> {

    }

    async flush(): Promise<void> {

    }

    /**
     * Reads and validates a physical chunk file.
     *
     * Reads the file as raw bytes, extracts and validates its Markdown header,
     * and returns the payload without converting it into a string.
     *
     * The header is validated for:
     * - Correct file type.
     * - Supported MarkDB version.
     * - Valid recorded physical file size.
     * - Valid UTF-8 encoding.
     *
     * The payload is also checked for valid UTF-8, but returned as raw bytes
     * so FileStream can perform byte-oriented operations without unnecessary
     * encoding conversions.
     *
     * @param chunkId - ID of the physical chunk to read.
     * @returns The chunk payload as UTF-8 encoded bytes.
     *
     * @throws {MarkDbError} If the file cannot be read.
     * @throws {MarkDbError} If the chunk header or file data is corrupted.
     * @throws {MarkDbError} If the chunk uses an unsupported format version.
     */
    private async readChunk(chunkId: string): Promise<Uint8Array> {
        const path = `${this.chunksPath}/${chunkId}.md`;

        let buffer: ArrayBuffer;

        try {
            buffer = await this.adapter.readBinary(path);
        } catch (error) {
            throw MarkDbError.io(`Failed to read chunk "${chunkId}".`, error);
        }

        const bytes = new Uint8Array(buffer);

        if (bytes.byteLength > CHUNK_SIZE) {
            throw MarkDbError.corruptedData(
                `Chunk "${chunkId}" exceeds the maximum file size.`
            );
        }

        const newlineIndex = bytes.indexOf(0x0A);

        if (newlineIndex === -1) {
            throw MarkDbError.corruptedData(
                `Chunk "${chunkId}" has an invalid header.`
            );
        }

        let headerText: string;

        try {
            headerText = decoder.decode(bytes.subarray(0, newlineIndex));

            // Validate payload UTF-8 without retaining a decoded copy.
            decoder.decode(bytes.subarray(newlineIndex + 1));
        } catch {
            throw MarkDbError.corruptedData(
                `Chunk "${chunkId}" contains invalid UTF-8.`
            );
        }

        const header = parse_header(headerText);

        if (header.name !== CHUNK_HEADER) {
            throw MarkDbError.corruptedData(
                `Invalid file type for chunk "${chunkId}".`
            );
        }

        if (header.version !== MarkdbVersion) {
            throw MarkDbError.unsupported(
                `Unsupported chunk version: ${header.version}`
            );
        }

        if (header.fileSize !== bytes.byteLength) {
            throw MarkDbError.corruptedData(
                `Incorrect file size recorded in chunk "${chunkId}".`
            );
        }

        return bytes.subarray(newlineIndex + 1);
    }

    /**
     * Resolves a stable chunk-relative position into its current global
     * byte offset within the logical stream.
     *
     * The global offset is calculated using the chunk's current logical
     * position and its relative byte offset.
     *
     * Chunk ordering is managed by ChunkManager. If chunks are inserted
     * or removed before the referenced chunk, its global offset may change,
     * but its ChunkIndex remains valid as long as the chunk still exists.
     *
     * @param index - Stable chunk reference containing the chunk ID and
     *                relative byte offset.
     *
     * @returns The current global byte offset within the stream.
     *
     * @throws {MarkDbError} If the chunk index is invalid.
     * @throws {MarkDbError} If the referenced chunk does not exist.
     */
    async getGlobalOffset(index: ChunkIndex): Promise<number> {
        if (
            typeof index.chunkId !== "string" ||
            typeof index.offset !== "number" ||
            !Number.isSafeInteger(index.offset)
        ) {
            throw MarkDbError.invalidArgument("Invalid chunk index.");
        }

        const chunkidx = this.chunkManager.get_index_by_id(index.chunkId);
        if (chunkidx === null) {
            throw MarkDbError.notFound(`Chunk "${index.chunkId}" not found.`);
        }

        return (chunkidx * CHUNK_SIZE) + index.offset;
    }

    /**
     * Retrieves all Markdown chunk IDs from the specified directory.
     *
     * Only files directly inside the specified directory are considered.
     * The `.md` extension is removed from each returned ID.
     *
     * @param folderPath - Path to the directory containing chunk files.
     * @returns A promise resolving to an array of chunk IDs.
     * @private
     */
    private async getAllChunksIds(folderPath: string): Promise<string[]> {
        const { files } = await this.adapter.list(folderPath);

        return files
            .filter(path => path.endsWith(".md"))
            .map(path => path.slice(
                path.lastIndexOf("/") + 1,
                -3
            ));
    }

    /**
     * Resolves a global byte offset into its corresponding chunk ID
     * and chunk-relative byte offset.
     *
     * Uses the fixed logical capacity defined by CHUNK_SIZE to determine
     * the chunk position. Actual payload size does not affect addressing.
     *
     * @param offset - Global byte offset within the stream.
     * @returns The chunk ID and relative byte offset.
     *
     * @throws {MarkDbError} If no chunk exists at the requested offset.
     */
    private get_fileID_by_offset(offset: number): { chunk: string; chunk_offset: number } {
        const idx = Math.floor(offset / CHUNK_SIZE);
        const chunk_offset = offset % CHUNK_SIZE;
        const chunk = this.chunkManager.get_id_at(idx);

        if (chunk === null) {
            throw MarkDbError.notFound(`no chunk found at the offset ${offset}`);
        }

        return { chunk, chunk_offset };
    }
}
