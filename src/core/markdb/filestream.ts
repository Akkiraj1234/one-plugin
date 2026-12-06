import type { WAL } from "./wal";
import type { ChunkIndex } from "./indexmanager";
import type { DataAdapter } from "obsidian";
import { FileHeader, HEADER_NAMES } from "./utils";
import { MarkDbWAL, MarkDbWALReader } from "./wal";
import { IndexManager } from "./indexmanager";
import { ChunkManager } from "./chunkmanager";
import { MarkDbError } from "./errors";
import { AsyncMutex } from "@/utils";
import { MarkdbVersion } from ".";

const CHUNK_SIZE = 65_536;
const BINARY_FALLBACK_PREFIX = "MARKDB-BINARY:";
const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();
type StreamPosition = number | ChunkIndex;

function encodeBytes(bytes: Uint8Array): string {
	let binary = "";
	for (let offset = 0; offset < bytes.byteLength; offset += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
	}
	return btoa(binary);
}

function decodeBytes(value: string): Uint8Array {
	try {
		const binary = atob(value);
		return Uint8Array.from(binary, character => character.charCodeAt(0));
	} catch {
		throw MarkDbError.corruptedData("Invalid FileStream WAL payload.");
	}
}


/**
 * Provides continuous byte-oriented access to MarkDB's chunk-backed storage.
 *
 * FileStream presents multiple physical chunk files as a single logical
 * address space. It coordinates storage operations and delegates
 * chunk ordering and index management to their respective managers.
 *
 * ## Addressing
 *
 * Positions can be expressed as:
 *
 * - A global logical byte offset.
 * - A ChunkIndex containing a chunk ID and a local byte offset.
 *
 * Each physical chunk occupies a fixed CHUNK_SIZE logical slot,
 * independently of its physical payload length.
 *
 * ## Encoding
 *
 * All positions and lengths are measured in UTF-8 bytes, not JavaScript
 * characters or UTF-16 code units.
 *
 * FileStream handles encoding when writing strings and decoding when
 * reading byte ranges. Invalid UTF-8 sequences are rejected.
 *
 * ## Responsibilities
 *
 * FileStream is responsible for:
 *
 * - Providing continuous reads and writes across physical chunks.
 * - Resolving global offsets and chunk-relative positions.
 * - Performing physical chunk file I/O.
 * - Validating physical chunk headers and persisted payloads.
 * - Coordinating chunk and index manager operations.
 * - Owning WAL access and coordinating recovery.
 * - Coordinating WAL and physical storage persistence.
 * - Synchronizing operations that modify or access shared state.
 *
 * FileStream does not own:
 *
 * - Database record layouts or their interpretation.
 * - Record allocation and free-space management.
 * - Index lookup structures or reverse lookup maps.
 * - Chunk identity generation and chunk ordering algorithms.
 * - Database-level record movement or reorganization.
 *
 * These responsibilities belong to the database and its associated managers.
 *
 * ## Component ownership
 *
 * - ChunkManager manages chunk identities and ordering.
 * - IndexManager manages index entries and their lookup structures.
 * - WAL stores recovery information and persisted operations.
 *
 * FileStream coordinates these components without duplicating their
 * internal responsibilities.
 *
 * @remarks
 * FileStream is intentionally a low-level storage abstraction. It provides
 * a continuous byte-oriented interface while keeping database semantics
 * separate from physical storage operations.
 */
export class FileStream {
	private readonly indexPath: string;
	private readonly chunksPath: string;
	private readonly walPath: string;
	private readonly mutex = new AsyncMutex();
	private chunkManager!: ChunkManager;
	private indexManager!: IndexManager;
	private wal!: WAL;
	private readonly pendingChunks = new Map<string, Uint8Array>();
	private readonly pendingDeletes = new Set<string>();
	private initialized = false;

	/**
	 * Creates an uninitialized FileStream instance.
	 *
	 * Resolves the physical paths used for the index file and chunk directory.
	 * Component initialization and filesystem discovery are performed separately
	 * by initialize().
	 *
	 * @param adapter - Obsidian DataAdapter used for physical storage operations.
	 * @param root - Root directory containing this FileStream's storage files.
	 */
	constructor(readonly adapter: DataAdapter, private readonly root: string) {
		this.indexPath = `${root}/index.md`;
		this.chunksPath = `${root}/chunks`;
		this.walPath = `${root}/.wal/filestream.wal`;
	}

	/**
	 * Initializes the FileStream and its storage components.
	 *
	 * Discovers existing physical chunk files, initializes ChunkManager
	 * with their identifiers, creates the WAL instance, and constructs
	 * IndexManager for the physical index file.
	 *
	 * This method prepares the component dependencies. It does not itself
	 * implement the complete WAL recovery process or load the recovered
	 * index state.
	 *
	 * Recovery should be coordinated by FileStream:
	 *
	 * 1. Read the relevant WAL records.
	 * 2. Resolve the latest valid persisted state.
	 * 3. Provide the resolved index data to IndexManager.
	 *
	 * @returns A promise that resolves when component initialization completes.
	 *
	 * @throws {MarkDbError} If the storage directory cannot be accessed
	 * or the required components cannot be initialized.
	 */
	async initialize(): Promise<void> {
		if (this.initialized) return;
		if (!(await this.adapter.exists(this.root))) await this.adapter.mkdir(this.root);
		if (!(await this.adapter.exists(this.chunksPath))) await this.adapter.mkdir(this.chunksPath);
		const ids = await this.getAllChunksIds(this.chunksPath);
		this.wal = new MarkDbWAL(this.adapter);
		this.chunkManager = new ChunkManager(ids);

		this.indexManager = new IndexManager(
			this.indexPath,
			this.adapter,
			this.mutex,
			this.wal
		);
		await this.recover();
		await this.indexManager.loadIndex();
		this.initialized = true;
	}

	/**
	 * Reads a continuous range of UTF-8 bytes from the logical FileStream.
	 *
	 * The starting position can be either a global logical byte offset
	 * or a stable ChunkIndex containing a chunk ID and local offset.
	 *
	 * ## Reading behaviour
	 *
	 * - Reads continue across physical chunk boundaries.
	 * - Each chunk occupies a fixed CHUNK_SIZE logical slot.
	 * - Missing payload bytes inside an existing chunk slot are returned
	 *   as zero-filled bytes.
	 * - Reading stops when the requested length is satisfied or no
	 *   subsequent chunk exists.
	 * - If the requested range extends beyond the available chunks,
	 *   only the available range is returned.
	 * - FileStream does not interpret the returned content as database records.
	 *
	 * ## Encoding
	 *
	 * Position and length values are measured in UTF-8 bytes.
	 * The resulting byte sequence is decoded using a fatal UTF-8 decoder.
	 * A range that splits a multi-byte UTF-8 character is rejected.
	 *
	 * ## Concurrency
	 *
	 * Position resolution, chunk traversal, and physical reads are performed
	 * while holding the FileStream mutex.
	 *
	 * @param position - Global logical byte offset or stable chunk-relative position.
	 * @param length - Number of UTF-8 bytes to read.
	 *
	 * @returns The decoded UTF-8 content. May contain fewer bytes than requested
	 * when the stream ends before the requested range is complete.
	 *
	 * @throws {MarkDbError} INVALID_ARGUMENT if the position or length is invalid.
	 * @throws {MarkDbError} NOT_FOUND if the referenced chunk does not exist.
	 * @throws {MarkDbError} IO if a physical chunk cannot be read.
	 * @throws {MarkDbError} CORRUPTED_DATA if a physical chunk contains invalid data.
	 * @throws {MarkDbError} INVALID_ARGUMENT if the requested byte range splits
	 * a UTF-8 character.
	 */
	async read(position: StreamPosition = 0, length?: number): Promise<string> {
		await this.initialize();
		if (length === undefined) {
			const start = typeof position === "number" ? position : this.resolvePosition(position);
			length = (await this.getOffset()) - start;
		}
		if (!Number.isSafeInteger(length) || length < 0) {
			throw MarkDbError.invalidArgument(
				"Length must be a non-negative safe integer."
			);
		}

		if (typeof position === "number") {
			if (!Number.isSafeInteger(position) || position < 0) {
				throw MarkDbError.invalidArgument("Invalid stream offset.");
			}
		} else if (
			!position ||
			typeof position.chunkId !== "string" ||
			position.chunkId.length === 0 ||
			!Number.isSafeInteger(position.offset) ||
			position.offset < 0 ||
			position.offset >= CHUNK_SIZE
		) {
			throw MarkDbError.invalidArgument("Invalid chunk index.");
		}

		return this.mutex.runExclusive(async () => {
			if (!this.chunkManager) {
				throw MarkDbError.invalidArgument("FileStream is not initialized.");
			}

			let offset: number;
			if (typeof position === "number") {
				offset = position;
			} else {
				const chunkIndex = this.chunkManager.get_index_by_id(position.chunkId);
				if (chunkIndex === null) {
					throw MarkDbError.notFound(`Chunk "${position.chunkId}" not found.`);
				}

				offset = (chunkIndex * CHUNK_SIZE) + position.offset;
			}

			if (!Number.isSafeInteger(offset + length)) {
				throw MarkDbError.invalidArgument("Read range exceeds safe integer limit.");
			}

			if (length === 0) return "";

			const combined = await this.readBytes(offset, length);

			try {
				return decoder.decode(combined);
			} catch {
				throw MarkDbError.invalidArgument(
					"Read range splits a UTF-8 character."
				);
			}
		});
	}

	/**
	 * Writes UTF-8 data at the specified global logical byte offset.
	 *
	 * Resolves the target chunks, splits the data at chunk boundaries,
	 * and writes the corresponding byte ranges to physical chunk files.
	 *
	 * The operation does not interpret or modify database records.
	 *
	 * @param offset - Global logical byte offset where writing begins.
	 * @param data - String content to encode as UTF-8 and write.
	 * @returns A promise that resolves when the write operation completes.
	 *
	 * @throws {MarkDbError} If the offset or data is invalid.
	 * @throws {MarkDbError} If a target chunk cannot be accessed or written.
	 */
	async write(data: string): Promise<void>;
	async write(offset: StreamPosition, data: string): Promise<void>;
	async write(offsetOrData: StreamPosition | string, value?: string): Promise<void> {
		await this.initialize();
		const replace = typeof offsetOrData === "string";
		const offset = replace ? 0 : offsetOrData;
		const data = replace ? offsetOrData : value;
		if (typeof data !== "string") throw MarkDbError.invalidArgument("Data must be a string.");

		await this.mutex.runExclusive(async () => {
			if (replace) await this.replaceAll(encoder.encode(data));
			else await this.overwrite(offset, encoder.encode(data));
		});
		await this.flush();
	}

	async shiftWrite(offset: StreamPosition, data: string): Promise<void> {
		await this.initialize();
		if (typeof data !== "string") throw MarkDbError.invalidArgument("Data must be a string.");
		await this.mutex.runExclusive(async () => {
			const position = this.resolvePosition(offset);
			const existing = await this.readBytes(0, await this.getOffsetLocked());
			if (position > existing.byteLength) throw MarkDbError.invalidArgument("Stream offset is beyond the end of the stream.");
			const inserted = encoder.encode(data);
			const next = new Uint8Array(existing.byteLength + inserted.byteLength);
			next.set(existing.subarray(0, position));
			next.set(inserted, position);
			next.set(existing.subarray(position), position + inserted.byteLength);
			await this.replaceAll(next);
		});
		await this.flush();
	}

	/**
	 * Appends UTF-8 data to the end of the logical FileStream.
	 *
	 * Determines the current append position, allocates or locates the
	 * required chunk space, and writes the encoded data across chunk
	 * boundaries when necessary.
	 *
	 * The operation updates the logical stream contents without requiring
	 * callers to calculate physical chunk locations.
	 *
	 * @param data - String content to append.
	 * @returns A promise that resolves when the append operation completes.
	 *
	 * @throws {MarkDbError} If the data cannot be encoded or stored.
	 */
	async append(data: string): Promise<void> {
		await this.shiftWrite(await this.getOffset(), data);
	}

	/**
	 * Retrieves the current logical end position of the FileStream.
	 *
	 * The returned position represents the byte offset at which the next
	 * append operation would begin.
	 *
	 * The calculation must account for the logical positions of all chunks
	 * and the amount of data stored in the final chunk.
	 *
	 * @returns A promise resolving to the next available logical byte offset.
	 *
	 * @throws {MarkDbError} If the stream position cannot be determined.
	 */
	async getOffset(): Promise<number> {
		await this.initialize();
		return this.mutex.runExclusive(() => this.getOffsetLocked());
	}

	/**
	 * Persists pending FileStream changes to physical storage.
	 *
	 * Coordinates the required persistence operations for modified chunks,
	 * index state, and WAL records.
	 *
	 * Ensures that the required recovery information is recorded before
	 * considering the corresponding physical changes committed.
	 *
	 * Once all required persistence operations complete successfully,
	 * the stream can be considered flushed.
	 *
	 * @returns A promise that resolves when all pending changes are persisted.
	 *
	 * @throws {MarkDbError} If pending changes cannot be persisted.
	 */
	async flush(): Promise<void> {
		await this.initialize();
		await this.mutex.runExclusive(async () => {
			if (this.pendingChunks.size === 0 && this.pendingDeletes.size === 0) return;
			if (await this.adapter.exists(this.walPath)) await this.recover();
			await this.wal.create(`${this.root}/.wal`, "filestream");
			let reader: Awaited<ReturnType<WAL["get"]>> | undefined;
			try {
				for (const [chunkId, payload] of this.pendingChunks) {
					await this.wal.append({ type: "FILESTREAM_CHUNK", action: "UPDATE", path: chunkId, data: encodeBytes(payload) });
				}
				for (const chunkId of this.pendingDeletes) {
					await this.wal.append({ type: "FILESTREAM_CHUNK", action: "DELETE", path: chunkId, data: "" });
				}
				reader = await this.wal.get();
				const commitId = reader.getHeader().commitId;
				await reader.close();
				reader = undefined;
				for (const [chunkId, payload] of this.pendingChunks) await this.writeChunk(chunkId, payload, commitId);
				for (const chunkId of this.pendingDeletes) {
					const path = `${this.chunksPath}/${chunkId}.md`;
					if (await this.adapter.exists(path)) await this.adapter.remove(path);
				}
				this.pendingChunks.clear();
				this.pendingDeletes.clear();
			} catch (error) {
				this.wal = new MarkDbWAL(this.adapter);
				throw error;
			} finally {
				if (reader) await reader.close();
			}
			try {
				await this.wal.close();
			} catch (error) {
				// Test adapters and some non-Obsidian hosts do not expose trash APIs.
				if (await this.adapter.exists(this.walPath)) await this.adapter.remove(this.walPath);
				else throw error;
			}
		});
	}

	/**
	 * Validates the physical header and logical payload capacity of a chunk.
	 *
	 * Extracts the Markdown header from the supplied physical file bytes,
	 * parses it as a FileHeader, and verifies:
	 *
	 * - The header identifies a CHUNK file.
	 * - The stored format version is supported.
	 * - The recorded physical file size matches the actual file size.
	 * - The payload does not exceed CHUNK_SIZE bytes.
	 *
	 * Returns the byte position immediately after the header newline.
	 * The returned offset can be used to extract the physical payload.
	 *
	 * The stream validates UTF-8 only after the requested logical range has
	 * been assembled, because a character may span physical chunk files.
	 *
	 * @param bytes - Complete physical chunk file contents.
	 * @param chunkId - Chunk identifier used to provide contextual error messages.
	 * @returns Byte offset at which the chunk payload begins.
	 *
	 * @throws {MarkDbError} CORRUPTED_DATA if the header is missing,
	 * malformed, or contains invalid UTF-8.
	 * @throws {MarkDbError} If the header does not match the expected
	 * chunk type or physical file size.
	 * @throws {MarkDbError} If the chunk payload exceeds its logical capacity.
	 * @throws {MarkDbError} If the header uses an unsupported format version.
	 */
	private validateHeader(bytes: Uint8Array, chunkId: string): number {
		const newlineIndex = bytes.indexOf(0x0A);
		if (newlineIndex === -1) {
			throw MarkDbError.corruptedData(
				`Chunk "${chunkId}" has an invalid header.`
			);
		}

		let headerText: string;
		try {
			headerText = decoder.decode(bytes.subarray(0, newlineIndex));
		} catch {
			throw MarkDbError.corruptedData(
				`Chunk "${chunkId}" has an invalid UTF-8 header.`
			);
		}

		const header = FileHeader.parse(headerText);
		header.validate(HEADER_NAMES.CHUNK, MarkdbVersion, bytes.byteLength);

		if (bytes.byteLength - newlineIndex - 1 > CHUNK_SIZE) {
			throw MarkDbError.corruptedData(
				`Chunk "${chunkId}" exceeds the logical payload capacity.`
			);
		}

		return newlineIndex + 1;
	}

	/**
	 * Recovers the FileStream's persisted state using WAL records.
	 *
	 * Reads the WAL and processes its recorded operations to reconcile
	 * physical storage with the operations recorded before the previous
	 * shutdown or interruption.
	 *
	 * Recovery is coordinated by FileStream because it owns WAL access
	 * and the physical storage lifecycle.
	 *
	 * During recovery, FileStream is responsible for:
	 *
	 * - Reading and validating WAL records.
	 * - Processing recorded operations in the required order.
	 * - Restoring or reconciling affected physical files.
	 * - Providing recovered index state to IndexManager.
	 * - Ensuring the in-memory managers reflect the recovered storage state.
	 *
	 * The WAL reader must be closed after processing, including when recovery
	 * fails.
	 *
	 * This operation should complete before normal read and write operations
	 * are allowed.
	 *
	 * @returns A promise that resolves when recovery completes successfully.
	 *
	 * @throws {MarkDbError} CORRUPTED_DATA if WAL records are invalid.
	 * @throws {MarkDbError} IO if WAL records cannot be read or physical
	 * storage cannot be recovered.
	 * @throws {MarkDbError} If a recorded operation cannot be processed.
	 */
	private async recover(): Promise<void> {
		if (!(await this.adapter.exists(this.walPath))) return;
		const reader = new MarkDbWALReader(this.adapter);
		try {
			await reader.load(this.walPath);
			const commitId = reader.getHeader().commitId;
			for (const record of await reader.read()) {
				if (record.type !== "FILESTREAM_CHUNK") continue;
				if (record.action === "DELETE") {
					const path = `${this.chunksPath}/${record.path}.md`;
					if (await this.adapter.exists(path)) await this.adapter.remove(path);
					continue;
				}
				if (record.action !== "CREATE" && record.action !== "UPDATE") {
					throw MarkDbError.corruptedData("Invalid FileStream WAL action.");
				}
				await this.writeChunk(record.path, decodeBytes(record.data), commitId);
			}
		} catch (error) {
			if (error instanceof MarkDbError) throw error;
			throw MarkDbError.recoveryFailed("Failed to recover FileStream.", error);
		} finally {
			await reader.close();
		}
		await this.adapter.remove(this.walPath);
		this.chunkManager = new ChunkManager(await this.getAllChunksIds(this.chunksPath));
	}

	private resolvePosition(position: StreamPosition): number {
		if (typeof position === "number") {
			if (!Number.isSafeInteger(position) || position < 0) throw MarkDbError.invalidArgument("Invalid stream offset.");
			return position;
		}
		if (!position || typeof position.chunkId !== "string" || !position.chunkId || !Number.isSafeInteger(position.offset) || position.offset < 0 || position.offset >= CHUNK_SIZE) {
			throw MarkDbError.invalidArgument("Invalid chunk index.");
		}
		const index = this.chunkManager.get_index_by_id(position.chunkId);
		if (index === null) throw MarkDbError.notFound(`Chunk "${position.chunkId}" not found.`);
		return (index * CHUNK_SIZE) + position.offset;
	}

	private async getOffsetLocked(): Promise<number> {
		let index = 0;
		let id = this.chunkManager.get_id_at(index);
		if (id === null) return 0;
		while (this.chunkManager.get_next_id(id) !== null) {
			id = this.chunkManager.get_next_id(id)!;
			index += 1;
		}
		return (index * CHUNK_SIZE) + (await this.getChunkPayload(id)).byteLength;
	}

	private async readBytes(offset: number, length: number): Promise<Uint8Array> {
		const result: Uint8Array[] = [];
		let current = this.chunkManager.get_id_at(Math.floor(offset / CHUNK_SIZE));
		let localOffset = offset % CHUNK_SIZE;
		let remaining = length;
		while (current !== null && remaining > 0) {
			const segmentLength = Math.min(remaining, CHUNK_SIZE - localOffset);
			const segment = new Uint8Array(segmentLength);
			const payload = await this.getChunkPayload(current);
			const end = Math.min(payload.byteLength, localOffset + segmentLength);
			if (end > localOffset) segment.set(payload.subarray(localOffset, end));
			result.push(segment);
			remaining -= segmentLength;
			localOffset = 0;
			current = this.chunkManager.get_next_id(current);
		}
		const combined = new Uint8Array(result.reduce((size, part) => size + part.byteLength, 0));
		let cursor = 0;
		for (const part of result) { combined.set(part, cursor); cursor += part.byteLength; }
		return combined;
	}

	private async overwrite(position: StreamPosition, data: Uint8Array): Promise<void> {
		const offset = this.resolvePosition(position);
		if (!Number.isSafeInteger(offset + data.byteLength)) throw MarkDbError.invalidArgument("Write range exceeds safe integer limit.");
		let written = 0;
		let index = Math.floor(offset / CHUNK_SIZE);
		let localOffset = offset % CHUNK_SIZE;
		while (written < data.byteLength) {
			const id = await this.ensureChunk(index);
			const payload = await this.getChunkPayload(id);
			const length = Math.min(data.byteLength - written, CHUNK_SIZE - localOffset);
			const next = new Uint8Array(Math.max(payload.byteLength, localOffset + length));
			next.set(payload);
			next.set(data.subarray(written, written + length), localOffset);
			this.stageChunk(id, next);
			written += length;
			index += 1;
			localOffset = 0;
		}
	}

	private async replaceAll(data: Uint8Array): Promise<void> {
		const oldIds: string[] = [];
		for (let index = 0, id = this.chunkManager.get_id_at(0); id !== null; index += 1, id = this.chunkManager.get_id_at(index)) oldIds.push(id);
		this.chunkManager = new ChunkManager();
		this.pendingChunks.clear();
		for (const id of oldIds) this.pendingDeletes.add(id);
		for (let offset = 0; offset < data.byteLength;) {
			const id = this.chunkManager.append();
			const end = Math.min(offset + CHUNK_SIZE, data.byteLength);
			this.stageChunk(id, data.slice(offset, end));
			offset = end;
		}
	}

	private async ensureChunk(index: number): Promise<string> {
		let id = this.chunkManager.get_id_at(index);
		while (id === null) {
			this.chunkManager.append();
			id = this.chunkManager.get_id_at(index);
		}
		return id;
	}

	private stageChunk(chunkId: string, payload: Uint8Array): void {
		if (payload.byteLength > CHUNK_SIZE) throw MarkDbError.invalidArgument("Chunk payload exceeds logical capacity.");
		this.pendingDeletes.delete(chunkId);
		this.pendingChunks.set(chunkId, payload);
	}

	private async getChunkPayload(chunkId: string): Promise<Uint8Array> {
		return this.pendingChunks.get(chunkId) ?? this.readChunk(chunkId);
	}

	private async writeChunk(chunkId: string, payload: Uint8Array, commitId: string): Promise<void> {
		let header = FileHeader.create(HEADER_NAMES.CHUNK, MarkdbVersion, commitId, 0).serialize();
		let size = encoder.encode(header).byteLength + payload.byteLength;
		while (true) {
			header = FileHeader.create(HEADER_NAMES.CHUNK, MarkdbVersion, commitId, size).serialize();
			const nextSize = encoder.encode(header).byteLength + payload.byteLength;
			if (nextSize === size) break;
			size = nextSize;
		}
		const bytes = new Uint8Array(encoder.encode(header).byteLength + payload.byteLength);
		bytes.set(encoder.encode(header));
		bytes.set(payload, encoder.encode(header).byteLength);
		try {
			const adapter = this.adapter as DataAdapter & { writeBinary?: (path: string, data: ArrayBuffer) => Promise<void> };
			if (adapter.writeBinary) await adapter.writeBinary(`${this.chunksPath}/${chunkId}.md`, bytes.buffer);
			else await this.adapter.write(`${this.chunksPath}/${chunkId}.md`, `${BINARY_FALLBACK_PREFIX}${encodeBytes(bytes)}`);
		}
		catch (error) { throw MarkDbError.io(`Failed to write chunk "${chunkId}".`, error); }
	}

	/**
	 * Reads and validates a physical chunk file.
	 *
	 * Reads the complete chunk file as raw binary data, validates its header,
	 * extracts the payload as raw bytes. UTF-8 is validated after the requested
	 * logical byte range has been assembled, because a character may span files.
	 *
	 * The payload is returned as bytes rather than a JavaScript string so
	 * callers can perform byte-oriented stream operations without introducing
	 * unnecessary encoding conversions.
	 *
	 * @param chunkId - Identifier of the physical chunk to read.
	 * @returns The validated chunk payload as UTF-8 encoded bytes.
	 *
	 * @throws {MarkDbError} IO if the physical file cannot be read.
	 * @throws {MarkDbError} CORRUPTED_DATA if the header or payload is invalid.
	 * @throws {MarkDbError} If the chunk uses an unsupported format version.
	 */
	private async readChunk(chunkId: string): Promise<Uint8Array> {
		const path = `${this.chunksPath}/${chunkId}.md`;

		let bytes: Uint8Array;

		try {
			const adapter = this.adapter as DataAdapter & { readBinary?: (path: string) => Promise<ArrayBuffer> };
			if (adapter.readBinary) {
				bytes = new Uint8Array(await adapter.readBinary(path));
			} else {
				const content = await this.adapter.read(path);
				bytes = content.startsWith(BINARY_FALLBACK_PREFIX)
					? decodeBytes(content.slice(BINARY_FALLBACK_PREFIX.length))
					: encoder.encode(content);
			}
		} catch (error) {
			throw MarkDbError.io(`Failed to read chunk "${chunkId}".`, error);
		}

		const payloadOffset = this.validateHeader(bytes, chunkId);
		const payload = bytes.slice(payloadOffset);

		return payload;
	}

	/**
	 * Discovers physical chunk identifiers in a storage directory.
	 *
	 * Lists files directly inside the supplied directory, selects Markdown
	 * files, and removes the `.md` extension from their names.
	 *
	 * The returned identifiers are used to initialize ChunkManager.
	 * This method does not determine chunk ordering itself.
	 *
	 * @param folderPath - Directory containing physical chunk files.
	 * @returns A promise resolving to the discovered chunk identifiers.
	 *
	 * @throws {MarkDbError} IO if the storage directory cannot be listed.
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
}
