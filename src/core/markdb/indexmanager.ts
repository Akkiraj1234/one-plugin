import type { DataAdapter } from "obsidian";
import type { WAL } from "./wal";

import { normalizePath } from "obsidian";
import { MarkdbVersion } from "./index";
import { MarkDbError } from "./errors";
import { AsyncMutex } from "@/utils";

import {
    FileHeader,
    HEADER_NAMES,
    encodeText,
    decodeText
} from "./utils";


export type ChunkIndex = {
    chunkId: string;
    offset: number;
};

const CHUNK_SIZE = 65_536;


/**
 * Parses and validates a complete physical index file.
 *
 * The file contains a FileHeader followed by newline-separated index
 * entries. Each entry contains three pipe-delimited fields:
 *
 * ```text
 * INDEX_HEADER | v1 | <commitId>
 * <indexName> | <chunkId> | <offset>
 * <indexName> | <chunkId> | <offset>
 * ```
 *
 * Text fields are decoded using `decodeText()` before being stored.
 * Every entry is validated for required fields, a valid chunk offset,
 * and a unique index name.
 *
 * @param data - Complete contents of the physical index file.
 * @returns A map of index names to their corresponding chunk positions.
 *
 * @throws {MarkDbError} If the header is missing, invalid, or unsupported.
 * @throws {MarkDbError} If an entry is malformed or contains an invalid offset.
 * @throws {MarkDbError} If duplicate index names are encountered.
 */
function parseIndex(data: string): Map<string, ChunkIndex> {
    const newlineIndex = data.indexOf("\n");

    if (newlineIndex === -1) {
        throw MarkDbError.corruptedData(
            "Index file is missing its header.",
        );
    }

    const rawHeader = data.slice(0, newlineIndex);
    const payload = data.slice(newlineIndex + 1);
    const header = FileHeader.parse(rawHeader);

    header.validate(
        HEADER_NAMES.INDEX,
        MarkdbVersion,
    );

    const indexes = new Map<string, ChunkIndex>();
    const entries = payload.split("\n");

    for (const entry of entries) {
        if (!entry.trim()) continue;

        const fields = entry.split("|")
            .map(field => decodeText(field.trim()));

        if (fields.length !== 3) {
            throw MarkDbError.corruptedData(
                `Corrupted index entry: ${entry}`,
            );
        }

        const [indexName, chunkId, rawOffset] = fields;
        const offset = Number(rawOffset);

        if (!indexName || !chunkId || !rawOffset ||
            !indexName.trim() || !chunkId.trim() ||
            !Number.isSafeInteger(offset) ||
            offset < 0 ||
            offset >= CHUNK_SIZE
        ) {
            throw MarkDbError.corruptedData(
                `Invalid index entry: ${entry}`,
            );
        }

        if (indexes.has(indexName)) {
            throw MarkDbError.corruptedData(
                `Duplicate index name: ${indexName}`,
            );
        }

        indexes.set(indexName, { chunkId, offset });
    }

    return indexes;
}


/**
 * Serializes index entries into a complete physical index file.
 *
 * Each entry is serialized into a pipe-delimited line containing
 * the index name, chunk ID, and local chunk offset.
 *
 * Text fields are encoded using `encodeText()` to preserve special
 * characters and prevent field delimiters from corrupting the format.
 *
 * The generated file begins with an INDEX FileHeader containing
 * the current format version and associated WAL commit ID.
 * INDEX headers do not contain a physical file size.
 *
 * A trailing newline is added when at least one entry exists.
 *
 * @param indexes - Index entries to serialize.
 * @param commitID - Commit identifier associated with this snapshot.
 * @returns Complete serialized index file contents.
 *
 * @throws {MarkDbError} If an entry contains an empty name, empty chunk ID,
 * an invalid offset, or if the header cannot be created.
 */
function formatIndex(indexes: ReadonlyMap<string, ChunkIndex>, commitID: string): string {
    const entries: string[] = [];

    for (const [indexName, position] of indexes) {
        if (
            !indexName.trim() ||
            !position.chunkId.trim() ||
            !Number.isSafeInteger(position.offset) ||
            position.offset < 0 ||
            position.offset >= CHUNK_SIZE
        ) {
            throw MarkDbError.invalidArgument(
                `Invalid index entry: ${indexName}`,
            );
        }

        entries.push([
            encodeText(indexName),
            encodeText(position.chunkId),
            String(position.offset),
        ].join(" | "));
    }

    const payload = entries.length > 0
        ? `${entries.join("\n")}\n`
        : "";

    const header = FileHeader.create(
        HEADER_NAMES.INDEX,
        MarkdbVersion,
        commitID,
    ).serialize();

    return header + payload;
}

/**
 * Manages named indexes and their references to physical chunks.
 *
 * Maintains two in-memory lookup structures:
 *
 * - A primary map from index name to chunk position.
 * - A reverse map from chunk ID to the names associated with that chunk.
 *
 * The primary map supports direct index lookups, while the reverse map
 * allows callers to find all indexes belonging to a particular chunk
 * without scanning the complete index collection.
 *
 * All entries are stored in a single physical index file. Changes are
 * maintained in memory and marked dirty until the physical snapshot
 * is successfully saved.
 *
 * Access to state-changing operations is serialized through the
 * provided AsyncMutex.
 */
export class IndexManager {
    private indexes = new Map<string, ChunkIndex>();
    private indexesByChunk = new Map<string, Set<string>>();
    private readonly path: string;
    private dirty = false;

    /**
     * Creates an IndexManager for a physical index file.
     *
     * The supplied path must be relative and must not contain parent-directory
     * traversal segments. The path is normalized before being stored.
     *
     * @param indexPath - Relative path of the physical index file.
     * @param adapter - Storage adapter used to read and write the index file.
     * @param mutex - Shared mutex used to serialize state-changing operations.
     * @param wal - WAL instance used to record index creation and obtain
     * the commit ID associated with a physical index snapshot.
     *
     * @throws {MarkDbError} INVALID_ARGUMENT if the path is empty, absolute,
     * or contains parent-directory traversal segments.
     */
    constructor(
        indexPath: string,
        private readonly adapter: DataAdapter,
        private readonly mutex: AsyncMutex,
        private readonly wal: WAL,
    ) {
        if (!indexPath || !indexPath.trim()) {
            throw MarkDbError.invalidArgument("Invalid index file path.");
        }

        const rawPath = indexPath.trim();

        // Reject traversal before normalization removes its segments.
        if (
            rawPath.startsWith("/") ||
            rawPath.split(/[\\/]/).includes("..")
        ) {
            throw MarkDbError.invalidArgument("Invalid index file path.");
        }

        this.path = normalizePath(rawPath);
    }

    /**
     * Reconstructs the reverse chunk-to-index lookup map from the primary map.
     *
     * Clears the existing reverse map and groups every index name by its
     * associated chunk ID.
     *
     * This is required after replacing or clearing the primary index map,
     * such as during index loading.
     *
     * @returns Nothing.
     *
     * @complexity O(n), where n is the number of index entries.
     */
    private rebuildIndexesByChunk(): void {
        this.indexesByChunk.clear();

        for (const [name, position] of this.indexes) {
            let names = this.indexesByChunk.get(position.chunkId);

            if (!names) {
                names = new Set<string>();
                this.indexesByChunk.set(position.chunkId, names);
            }

            names.add(name);
        }
    }

    /**
     * Loads the physical index file and reconstructs the in-memory lookup maps.
     *
     * If the index file exists, its contents are parsed and validated before
     * replacing the current primary index map.
     *
     * If the file does not exist, the manager starts with an empty index.
     *
     * After loading, the reverse lookup map is rebuilt and the dirty flag
     * is cleared.
     *
     * This method only loads the physical index file. WAL recovery and replay
     * are handled outside IndexManager.
     *
     * @returns A promise that resolves when loading is complete.
     *
     * @throws {MarkDbError} CORRUPTED_DATA if the file contains invalid data.
     * @throws {MarkDbError} If the file header uses an unsupported version.
     * @throws {MarkDbError} IO if the storage adapter cannot access the file.
     */
    async loadIndex(): Promise<void> {
        await this.mutex.runExclusive(async () => {
            try {
                if (await this.adapter.exists(this.path)) {
                    this.indexes = parseIndex(await this.adapter.read(this.path));
                } else {
                    this.indexes.clear();
                }

                this.rebuildIndexesByChunk();
                this.dirty = false;

            } catch (error) {
                if (error instanceof MarkDbError) {
                    throw error;
                }

                throw MarkDbError.io(
                    `Unable to load index: ${this.path}`,
                    error,
                );
            }
        });
    }

    /**
     * Creates a named index pointing to a position within a physical chunk.
     *
     * The index name and chunk ID are trimmed before being stored.
     * Duplicate index names are not allowed.
     *
     * A creation record is appended to the WAL before the entry is added
     * to the in-memory lookup maps. If the WAL operation fails, the
     * in-memory state remains unchanged.
     *
     * The physical index file is not written immediately. The updated
     * snapshot is persisted when saveIndex() is called.
     *
     * @param name - Unique name identifying the index.
     * @param position - Physical chunk ID and local byte offset.
     * @returns A promise that resolves when the index has been recorded
     * and added to the in-memory maps.
     *
     * @throws {MarkDbError} INVALID_ARGUMENT if the name or position is invalid.
     * @throws {MarkDbError} ALREADY_EXISTS if the index name is already present.
     * @throws {MarkDbError} IO if the WAL record cannot be appended.
     */
    async addIndex(name: string, position: ChunkIndex): Promise<void> {
        if (
            typeof name !== "string" ||
            !name.trim() ||
            !position ||
            typeof position.chunkId !== "string" ||
            !position.chunkId.trim() ||
            !Number.isSafeInteger(position.offset) ||
            position.offset < 0 ||
            position.offset >= CHUNK_SIZE
        ) {
            throw MarkDbError.invalidArgument("Invalid index name or chunk position.");
        }

        await this.mutex.runExclusive(async () => {
            const indexName = name.trim();
            const chunkId = position.chunkId.trim();

            if (this.indexes.has(indexName)) {
                throw MarkDbError.alreadyExists(`Index already exists: ${indexName}`);
            }

            const storedPosition = { chunkId, offset: position.offset };
            try {
                await this.wal.append({
                    type: "filestream-index",
                    action: "CREATE",
                    path: indexName,
                    data: `${encodeText(chunkId)} | ${position.offset}`,
                });
            } catch (error) {
                if (error instanceof MarkDbError) throw error;
                throw MarkDbError.io(`Unable to write index to WAL: ${indexName}`, error);
            }

            this.indexes.set(indexName, storedPosition);

            let names = this.indexesByChunk.get(storedPosition.chunkId);
            if (!names) {
                names = new Set<string>();
                this.indexesByChunk.set(storedPosition.chunkId, names);
            }
            names.add(indexName);
            this.dirty = true;
        });
    }

    /**
     * Persists the current in-memory indexes to the physical index file.
     *
     * Does nothing when the index state is not dirty.
     *
     * For a dirty index, the method obtains the active WAL commit ID,
     * serializes the current index map into a complete snapshot, and
     * overwrites the physical index file.
     *
     * The dirty flag is cleared only after the physical write succeeds.
     * If the operation fails, the dirty state is retained so that the
     * operation can be retried.
     *
     * @returns A promise that resolves when the snapshot has been saved,
     * or immediately when there are no pending changes.
     *
     * @throws {MarkDbError} IO if the WAL reader cannot be obtained or
     * the physical index file cannot be written.
     * @throws {MarkDbError} If serialization or header creation fails.
     */
    async saveIndex(): Promise<void> {
        await this.mutex.runExclusive(async () => {
            if (!this.dirty) return;

            let reader: Awaited<ReturnType<WAL["get"]>> | undefined;

            try {
                reader = await this.wal.get();

                const commitID = reader.getHeader().commitId;
                const data = formatIndex(this.indexes, commitID);
                await reader.close();
                reader = undefined;

                await this.adapter.write(this.path, data);
                this.dirty = false;

            } catch (error) {
                if (error instanceof MarkDbError) {
                    throw error;
                }

                throw MarkDbError.io(
                    `Unable to save index: ${this.path}`,
                    error,
                );

            } finally {
                if (reader) {
                    await reader.close();
                }
            }
        });
    }

    /**
     * Retrieves the physical position associated with an index name.
     *
     * Returns a shallow copy of the stored position so callers cannot
     * modify the manager's internal index state.
     *
     * @param name - Name of the index to retrieve.
     * @returns A copy of the chunk position, or undefined if the index
     * does not exist.
     *
     * @complexity O(1) average.
     */
    getIndex(name: string): ChunkIndex | undefined {
        const position = this.indexes.get(name);
        return position ? { ...position } : undefined;
    }

    /**
     * Returns a snapshot of all currently registered indexes.
     *
     * Creates a new Map and copies each ChunkIndex value so modifications
     * to the returned map or its position objects cannot affect internal state.
     *
     * @returns A copy of the complete index collection.
     *
     * @complexity O(n), where n is the number of index entries.
     */
    getIndexes(): Map<string, ChunkIndex> {
        return new Map(
            [...this.indexes].map(([name, position]) => [name, { ...position }]),
        );
    }

    /**
     * Retrieves all index names referencing a particular physical chunk.
     *
     * Returns a new array, leaving the internal reverse lookup set unchanged.
     *
     * @param chunkId - Identifier of the physical chunk.
     * @returns An array of associated index names, or an empty array
     * when no indexes reference the chunk.
     *
     * @complexity O(1) average lookup, O(k) to copy k index names.
     */
    getIndexesByChunk(chunkId: string): string[] {
        const names = this.indexesByChunk.get(chunkId);
        return names ? [...names] : [];
    }

    /**
     * Retrieves all index names pointing to an exact offset within a chunk.
     *
     * Uses the reverse lookup map to inspect only indexes associated with
     * the requested chunk rather than scanning the complete index collection.
     *
     * Matching is based on both the chunk ID and the exact offset.
     *
     * @param chunkId - Identifier of the physical chunk.
     * @param offset - Zero-based byte offset within the chunk.
     * @returns An array of index names pointing to the requested position.
     * Returns an empty array when no indexes match.
     *
     * @complexity O(k), where k is the number of indexes associated with
     * the requested chunk.
     */
    getIndexesByOffset(chunkId: string, offset: number): string[] {
        const names = this.indexesByChunk.get(chunkId);

        if (!names) {
            return [];
        }

        const matches: string[] = [];

        for (const name of names) {
            const position = this.indexes.get(name);

            if (position?.offset === offset) {
                matches.push(name);
            }
        }

        return matches;
    }
}