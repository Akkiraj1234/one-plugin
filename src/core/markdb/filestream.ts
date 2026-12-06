import type { WAL, WALReader, WALRecord } from "./wal";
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
const decoder = new TextDecoder("utf-8", { fatal: true });
type StreamPosition = number | ChunkIndex;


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
	private readonly mutex = new AsyncMutex();
	private chunkManager!: ChunkManager;
	private indexManager!: IndexManager;
	private wal!: WAL;

	/**
	 * Creates an uninitialized FileStream instance.
	 *
	 * Resolves the physical paths used for the index file and chunk directory.
	 * Component initialization and filesystem discovery are performed separately
	 * by initialize().
	 *
	 * Instances must be created through the appropriate construction flow
	 * because this constructor is private.
	 *
	 * @param adapter - Obsidian DataAdapter used for physical storage operations.
	 * @param root - Root directory containing this FileStream's storage files.
	 */
	private constructor(readonly adapter: DataAdapter, private readonly root: string) {
		this.indexPath = `${root}/index.md`;
		this.chunksPath = `${root}/chunks`;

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
		const ids = await this.getAllChunksIds(this.chunksPath);
		this.wal = new MarkDbWAL(this.adapter);
		this.chunkManager = new ChunkManager(ids);

		this.indexManager = new IndexManager(
			this.indexPath,
			this.adapter,
			this.mutex,
			this.wal
		)

		// look for recover here and call recovery
		// wal should have a function which return
		// entry by its enrty type so we can pass it to
		// index manager and other
		// then filestream will recover itself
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
	async read(position: StreamPosition, length: number): Promise<string> {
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

			const chunkIndex = Math.floor(offset / CHUNK_SIZE);
			const result: Uint8Array[] = [];
			let current = this.chunkManager.get_id_at(chunkIndex);
			let localOffset = offset % CHUNK_SIZE;
			let remaining = length;

			while (current !== null && remaining > 0) {
				const segmentLength = Math.min(
					remaining,
					CHUNK_SIZE - localOffset
				);
				const segment = new Uint8Array(segmentLength);
				const payload = await this.readChunk(current);
				const payloadStart = Math.min(localOffset, payload.byteLength);
				const payloadEnd = Math.min(
					localOffset + segmentLength,
					payload.byteLength
				);

				if (payloadEnd > payloadStart) {
					segment.set(
						payload.subarray(payloadStart, payloadEnd),
						payloadStart - localOffset
					);
				}

				result.push(segment);
				remaining -= segmentLength;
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
	async write(offset: StreamPosition, data: string): Promise<void> {
		// its find the offset first then from start to lenght of data
		//  in bytes write  in chunks acording to the size
		// but insted of writing its overwrite them but not phsyclaly cashe it
		// before cash its save in wal then cashed it

		// now at flush it be save
		// or when the cashse data for that enetry is removed save it on phsycal file
		// update chunk manager and all index maager too
	}

	// same as write but its shift the bytes and so index should be change too
	// for that file bytes and also file name changes happen since new file
	// will be appended after
	async shiftWrite(offset: StreamPosition, data: string): Promise<void> {
		// shift write is same as write but differnce is that
		// if the given offset has already content it will shift them 
		// and write in placec and shift means overrirting on whitespace for tha file
		// and if its encounder a content that be shift too and if its 
		// overflow the file its add a new file next to the file and write there
		// follow same wal rules and cahse rules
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
		// append is same as shift just its write at last of chunk stream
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
		// as written in jsdocs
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
		// save all pending saves safely no need wal here since all write
		// opertaon uses wal all of them should use adapter.process and 
		// make sure even indexmanager uses adapter.process okay 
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
	 * Payload UTF-8 validation is performed separately by readChunk().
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

	}

	/**
	 * Reads and validates a physical chunk file.
	 *
	 * Reads the complete chunk file as raw binary data, validates its header,
	 * extracts the payload, and verifies that the payload contains valid UTF-8.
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

		let buffer: ArrayBuffer;

		try {
			buffer = await this.adapter.readBinary(path);
		} catch (error) {
			throw MarkDbError.io(`Failed to read chunk "${chunkId}".`, error);
		}

		const bytes = new Uint8Array(buffer);
		const payloadOffset = this.validateHeader(bytes, chunkId);
		const payload = bytes.slice(payloadOffset);

		try {
			decoder.decode(payload);
		} catch {
			throw MarkDbError.corruptedData(
				`Chunk "${chunkId}" contains invalid UTF-8.`
			);
		}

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
