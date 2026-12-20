import type { WAL } from "./wal";
import type { ChunkIndex } from "./indexmanager";
import type { DataAdapter } from "obsidian";

import { MarkDbWAL, MarkDbWALReader } from "./wal";
import { FileHeader, HEADER_NAMES } from "./utils";
import { IndexManager } from "./indexmanager";
import { ChunkManager } from "./chunkmanager";
import { MarkDbError } from "./errors";
import { AsyncMutex } from "@/utils";
import { MarkdbVersion } from ".";
import { lru } from "tiny-lru";

const CHUNK_SIZE = 65_536;
const DEFAULT_READ_SIZE = CHUNK_SIZE;
const DEFAULT_READ_CHARACTERS = DEFAULT_READ_SIZE;
const EMPTY_SPACE_MARKER = 0x20;

const CHUNK_LINK_MARKER = new Uint8Array([
	0xEF, 0xB7, 0x90, 0x6C
] as const);

const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();
export type StreamPosition = number | ChunkIndex;


/**
 * Represents the continuation data required to complete an incomplete
 * UTF-8 sequence at the end of a requested byte range.
 *
 * When a read ends in the middle of a multi-byte UTF-8 character,
 * FileStream fetches the remaining bytes from the logical stream.
 *
 * The returned bytes contain only the fetched continuation bytes,
 * while remove_length indicates how many trailing bytes in the
 * original read belong to the incomplete character.
 *
 * @property length - Number of missing bytes fetched from the stream.
 * @property bytes - Fetched bytes required to complete the UTF-8 sequence.
 * @property remove_length - Number of trailing bytes in the original
 * read that belong to the incomplete sequence.
 */
export interface ReadContinuation {
	length: number;
	bytes: Uint8Array;
	remove_length: number;
}

/**
 * Represents the result of reading the missing bytes of an incomplete UTF-8 sequence.
 *
 * Contains the completed continuation data and the logical stream position
 * from which the next read operation should continue.
 *
 * This information is used to resume reading after completing an incomplete
 * UTF-8 sequence across physical chunk boundaries.
 *
 * @property continuation - Missing bytes required to complete the UTF-8 sequence.
 * @property cursor - Chunk position at which the next read operation should continue.
 */
interface ContinuationReadResult {
	continuation: ReadContinuation;
	cursor: ChunkIndex;
}

/**
 * Represents the result of reading raw bytes from the logical FileStream.
 *
 * A read can end in the middle of a multi-byte UTF-8 character because
 * logical read boundaries do not necessarily align with UTF-8 character
 * boundaries.
 *
 * FileStream separates the complete portion of the read from any
 * incomplete UTF-8 sequence at the end.
 *
 * The caller can decode `bytes` independently and preserve `continuation`
 * for completion during the next read.
 */
export interface ReadBytesResult {
	bytes: Uint8Array;
	continuation: ReadContinuation | null;
}

/**
 * Describes an incomplete UTF-8 sequence detected at the end of a byte range.
 *
 * Contains the available prefix and the number of bytes still required
 * to complete the UTF-8 character.
 *
 * This information is used to fetch and validate the missing bytes
 * from the logical stream.
 *
 * @property missingLength - Number of bytes required to complete the sequence.
 * @property prefix - Available bytes belonging to the incomplete sequence.
 * @property prefixLength - Number of bytes currently present in the prefix.
 */
export interface IncompleteUtf8Sequence {
	missingLength: number;
	prefix: Uint8Array;
	prefixLength: number;
}

/**
 * Represents the result of a raw byte read operation.
 *
 * Contains the bytes read from the physical storage and the cursor
 * indicating where the next read operation should continue.
 *
 * This information is used to preserve the physical read position
 * when continuing across chunk boundaries.
 *
 * @property bytes - Raw application bytes read from physical storage.
 * @property cursor - Physical position at which the next read should continue.
 */
interface RawReadResult {
	bytes: Uint8Array;
	cursor: ChunkIndex;
}

/**
 * Determines the expected UTF-8 sequence length from its leading byte.
 *
 * UTF-8 characters use between one and four bytes. The leading byte
 * determines the expected sequence length.
 *
 * This function only identifies the expected length; it does not validate
 * the remaining bytes of the sequence.
 *
 * @param b - Unsigned byte to inspect.
 * @returns Expected sequence length (1–4), or 0 for an invalid leading byte.
 */
function utf8SequenceLength(b: number): number {
	if (b <= 0x7f) return 1;
	if ((b & 0xe0) === 0xc0 && b >= 0xc2) return 2;
	if ((b & 0xf0) === 0xe0) return 3;
	if ((b & 0xf8) === 0xf0 && b <= 0xf4) return 4;
	return 0;
}

/**
 * Checks whether a byte is a UTF-8 continuation byte.
 *
 * Continuation bytes follow the binary pattern 10xxxxxx and are used
 * by multi-byte UTF-8 characters after their leading byte.
 *
 * This only checks the byte pattern, not whether the byte belongs
 * to a valid sequence.
 *
 * @param byte - Unsigned byte to inspect.
 * @returns True if the byte is a continuation byte, otherwise false.
 */
function isUtf8ContinuationByte(byte: number): boolean {
	return (byte & 0xc0) === 0x80;
}

/**
 * Validates the available bytes of a UTF-8 sequence.
 *
 * Checks continuation byte patterns and special UTF-8 restrictions
 * that prevent overlong encodings, surrogate values, and code points
 * outside the valid Unicode range.
 *
 * Incomplete sequences are allowed because the remaining bytes may
 * be available in a subsequent read.
 *
 * @param bytes - Source byte array containing the sequence.
 * @param start - Index of the sequence's leading byte.
 * @param availableLength - Number of currently available bytes, including the leading byte.
 * @throws MarkDbError.corruptedData if the available sequence prefix is invalid.
 */
function validateUtf8SequencePrefix(bytes: Uint8Array, start: number, availableLength: number): void {
	const first = bytes[start];

	for (let i = 1; i < availableLength; i++) {
		const byte = bytes[start + i];

		if (byte === undefined || (byte & 0xc0) !== 0x80) {
			throw MarkDbError.corruptedData(
				"Invalid UTF-8 continuation byte."
			);
		}

		if (i !== 1) continue;

		if (
			(first === 0xe0 && byte < 0xa0) ||
			(first === 0xed && byte > 0x9f) ||
			(first === 0xf0 && byte < 0x90) ||
			(first === 0xf4 && byte > 0x8f)
		) {
			throw MarkDbError.corruptedData(
				"Invalid UTF-8 sequence."
			);
		}
	}
}

/**
 * Inspects and validates an entire UTF-8 byte range.
 *
 * Every complete character is validated. If the range ends in the middle
 * of a multi-byte character, its available bytes are returned as a
 * continuation so they can be completed during the next read.
 *
 * Incomplete sequences are only accepted at the end of the range.
 * Invalid sequences anywhere in the range are treated as corrupted data.
 *
 * The input is expected to start at a valid UTF-8 character boundary.
 *
 * @param bytes - UTF-8 byte range to inspect.
 * @returns Continuation information if the range ends with an incomplete
 * character, otherwise null.
 * @throws MarkDbError.corruptedData if invalid UTF-8 data is encountered.
 */
function inspectUtf8Range(bytes: Uint8Array): IncompleteUtf8Sequence | null {
	const total = bytes.byteLength;
	let offset = 0;

	while (offset < total) {
		const first = bytes[offset];

		if (first === undefined) {
			throw MarkDbError.corruptedData("Unexpected end of UTF-8 data.");
		}

		// Fast path for ASCII
		if (first <= 0x7f) {
			offset++;
			continue;
		}

		const sequenceLength = utf8SequenceLength(first);

		if (sequenceLength === 0) {
			throw MarkDbError.corruptedData(
				"Invalid UTF-8 leading byte."
			);
		}

		const remaining = total - offset;

		// Incomplete sequence at the end
		if (remaining < sequenceLength) {
			validateUtf8SequencePrefix(bytes, offset, remaining);

			return {
				missingLength: sequenceLength - remaining,
				prefix: bytes.slice(offset),
				prefixLength: remaining
			};
		}

		// Validate complete sequence
		validateUtf8SequencePrefix(bytes, offset, sequenceLength);

		offset += sequenceLength;
	}

	return null;
}

/**
 * Calculates the UTF-8 byte length required to represent the first
 * requested number of Unicode code points.
 *
 * Since UTF-8 characters can occupy different numbers of bytes,
 * this function converts a code point count into the corresponding
 * byte length without splitting multi-byte characters.
 *
 * Each complete sequence is validated before advancing. If fewer
 * complete code points are available than requested, the function
 * returns the byte length of all available complete characters.
 *
 * This counts Unicode code points, not JavaScript UTF-16 code units
 * or user-perceived grapheme clusters.
 *
 * @param bytes - UTF-8 encoded source data.
 * @param count - Maximum number of Unicode code points to process.
 * @returns Number of UTF-8 bytes consumed.
 * @throws MarkDbError.corruptedData if invalid UTF-8 or an incomplete
 * character is encountered before the requested count is reached.
 */
function getUtf8ByteLengthForCodePoints(bytes: Uint8Array, count: number): number {
	const total = bytes.byteLength;
	let offset = 0;

	while (count > 0 && offset < total) {
		const first = bytes[offset];

		if (first === undefined) {
			throw MarkDbError.corruptedData("Unexpected end of UTF-8 data.");
		}

		// ASCII fast path
		if (first <= 0x7f) {
			offset++;
			count--;
			continue;
		}

		const sequenceLength = utf8SequenceLength(first);

		if (sequenceLength === 0) {
			throw MarkDbError.corruptedData(
				"Invalid UTF-8 leading byte."
			);
		}

		if (sequenceLength > total - offset) {
			throw MarkDbError.corruptedData(
				"The stream ends inside a UTF-8 character."
			);
		}

		validateUtf8SequencePrefix(bytes, offset, sequenceLength);

		offset += sequenceLength;
		count--;
	}

	return offset;
}

/**
 * Inspects a physical chunk for its chunk link marker.
 *
 * Application data may exist before the marker. Once the marker is found,
 * only bytes matching EMPTY_SPACE_MARKER are permitted in the remaining
 * payload. Any additional marker or unexpected data after the marker
 * indicates corrupted chunk data.
 *
 * The marker identifies the physical transition to the next chunk;
 * it is not application data and must not be passed to UTF-8 decoding.
 *
 * @param data - Physical chunk payload to inspect.
 * @returns The marker's byte offset, or null if no marker is present.
 * @throws MarkDbError.corruptedData if multiple markers or unexpected
 * data are found after the first marker.
 */
function inspectChunkLinkMarker(data: Uint8Array): number | null {
	const first = CHUNK_LINK_MARKER[0]!;

	let offset = data.indexOf(first);

	while (offset !== -1) {
		if (
			data[offset + 1] === CHUNK_LINK_MARKER[1] &&
			data[offset + 2] === CHUNK_LINK_MARKER[2] &&
			data[offset + 3] === CHUNK_LINK_MARKER[3]
		) {
			for (let i = offset + CHUNK_LINK_MARKER.length; i < data.length; i++) {
				const byte = data[i]!;

				if (byte === EMPTY_SPACE_MARKER) {
					continue;
				}

				// Another complete marker.
				if (
					byte === first &&
					data[i + 1] === CHUNK_LINK_MARKER[1] &&
					data[i + 2] === CHUNK_LINK_MARKER[2] &&
					data[i + 3] === CHUNK_LINK_MARKER[3]
				) {
					throw MarkDbError.corruptedData(
						"Multiple chunk link markers found."
					);
				}

				throw MarkDbError.corruptedData(
					"Data found after the chunk link marker."
				);
			}

			return offset;
		}

		offset = data.indexOf(first, offset + 1);
	}

	return null;
}


/**
 * Provides continuous UTF-8 text access to MarkDB's chunk-backed storage.
 *
 * FileStream presents multiple physical Markdown chunk files as a single
 * logical address space. Stored content is valid UTF-8 text and remains
 * human-readable when physical files are opened directly in a text editor.
 *
 * MarkDB does not use binary or Base64 encoding for its stored text content.
 * Its physical storage format is designed to keep user data directly
 * accessible without requiring MarkDB or a special decoder to read it.
 *
 * FileStream coordinates storage operations and delegates chunk ordering
 * and index management to their respective managers.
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
 * MarkDB uses UTF-8 as its only text encoding.
 *
 * - All positions and lengths are measured in UTF-8 bytes, not JavaScript
 *   characters or UTF-16 code units.
 * - Strings are encoded into UTF-8 bytes when calculating byte positions
 *   and performing storage operations.
 * - Persisted text is stored directly as UTF-8, keeping Markdown files
 *   human-readable and independently accessible.
 * - Invalid UTF-8 data is rejected rather than silently replaced or
 *   interpreted using another encoding.
 * - Byte ranges used for text decoding and mutation must respect UTF-8
 *   character boundaries.
 *
 * ## Responsibilities
 *
 * FileStream is responsible for:
 *
 * - Providing continuous reads and writes across physical chunks.
 * - Resolving global offsets and chunk-relative positions.
 * - Performing physical chunk file I/O.
 * - Validating physical chunk headers and persisted UTF-8 content.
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
 * ## Storage principles
 *
 * MarkDB treats human-readable storage as a core requirement.
 * Physical Markdown files must expose their stored text directly,
 * without requiring Base64 decoding, proprietary binary formats,
 * or plugin-specific tooling to access user content.
 *
 * @remarks
 * FileStream is intentionally a low-level UTF-8 storage abstraction.
 * It provides a continuous byte-addressed interface over human-readable
 * text storage while keeping database semantics separate from physical
 * storage operations.
 */
export class FileStream {
	private readonly indexPath: string;
	private readonly chunksPath: string;
	private readonly walPath: string;
	private readonly mutex = new AsyncMutex();
	private chunkManager!: ChunkManager;
	private indexManager!: IndexManager;
	private wal!: WAL;
	private readonly chunkCache = lru<Uint8Array>(32);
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
	 * Initialization is serialized through the shared AsyncMutex to prevent
	 * concurrent initialization attempts and ensure component state remains
	 * consistent.
	 *
	 * Once the components are initialized, FileStream coordinates recovery:
	 *
	 * 1. Recovers the latest valid persisted state from the WAL.
	 * 2. Loads the physical index state through IndexManager.
	 * 3. Marks the FileStream as initialized after all steps succeed.
	 *
	 * Repeated calls are safe and return immediately once initialization
	 * has completed.
	 *
	 * @returns A promise that resolves when component initialization
	 * and recovery complete.
	 *
	 * @throws {MarkDbError} If the storage directory cannot be accessed,
	 * recovery fails, or the required components cannot be initialized.
	 */
	async initialize(): Promise<void> {
		// for fast boolean check
		if (this.initialized) return;

		await this.mutex.runExclusive(async () => {
			if (this.initialized) return;

			if (!(await this.adapter.exists(this.root))) {
				await this.adapter.mkdir(this.root);
			}
			if (!(await this.adapter.exists(this.chunksPath))) {
				await this.adapter.mkdir(this.chunksPath);
			}

			const ids = await this.getAllChunksIds(this.chunksPath);
			this.wal = new MarkDbWAL(this.adapter);
			this.chunkManager = new ChunkManager(ids);

			this.indexManager = new IndexManager(
				this.indexPath,
				this.adapter,
				this.wal
			);

			// await this.recover();
			await this.indexManager.loadIndex();
			this.initialized = true;
		});
	}

	/**
	 * Reads a byte-counted range from the logical FileStream.
	 *
	 * Reads up to the requested number of bytes, stopping at logical EOF.
	 * The requested length is measured in UTF-8 bytes, not characters.
	 *
	 * The starting position must be a UTF-8 character boundary.
	 *
	 * Complete UTF-8 sequences are validated. If the range ends in the
	 * middle of a valid multi-byte character, the incomplete sequence
	 * is returned as continuation metadata so it can be completed
	 * using bytes from a subsequent read.
	 *
	 * Invalid UTF-8 sequences are treated as corrupted data.
	 *
	 * @param position - Absolute byte offset or chunk-relative position.
	 *                   Defaults to the beginning of the stream.
	 * @param length   - Maximum number of bytes to read.
	 *                   Defaults to DEFAULT_READ_SIZE.
	 *
	 * @returns The available bytes and any incomplete trailing UTF-8 sequence.
	 *
	 * @throws {MarkDbError} If the position or length is invalid.
	 * @throws {MarkDbError} If the starting position is not a UTF-8
	 * character boundary.
	 * @throws {MarkDbError} If invalid UTF-8 data is encountered.
	 *
	 * @remarks
	 * The operation is serialized through the FileStream mutex.
	 * The returned bytes may contain an incomplete trailing UTF-8 sequence.
	 */
	async readBytes(position: StreamPosition = 0, length: number = DEFAULT_READ_SIZE): Promise<ReadBytesResult> {
		if (!Number.isSafeInteger(length) || length < 0) {
			throw MarkDbError.invalidArgument("Invalid byte read length.");
		}
		await this.initialize();

		return this.mutex.runExclusive(async () => {

			const offset = this.resolvePosition(position);
			const logicalEOF = this.getLogicalEOFLocked();
			const available = logicalEOF - offset;
			const actualLength = Math.min(length, available);

			if (actualLength === 0) {
				return {
					bytes: new Uint8Array(0),
					continuation: null
				};
			}

			const cursor = this.resolveReadCursor(position);
			const result = await this.readRawBytesLocked(
				cursor,
				actualLength
			);

			const bytes = result.bytes;


			// A continuation byte at a non-zero position identifies an invalid
			// interior character boundary. At offset zero it is corrupted UTF-8,
			// so range validation must classify it instead.
			const firstByte = bytes[0];

			if (offset > 0 && firstByte !== undefined && isUtf8ContinuationByte(firstByte)) {
				throw MarkDbError.invalidArgument(
					"Read position is not a UTF-8 character boundary."
				);
			}

			const incomplete = inspectUtf8Range(bytes);

			const continuationResult = incomplete
				? await this.getContinuationLocked(
					result.cursor,
					incomplete,
					logicalEOF
				)
				: null;

			return {
				bytes,
				continuation: continuationResult?.continuation ?? null
			};
		});
	}

	/**
	 * Reads a specified number of Unicode code points from the logical FileStream
	 * and decodes them into a string.
	 *
	 * Unlike readBytes(), characterCount represents Unicode code points
	 * rather than UTF-8 bytes.
	 *
	 * Each code point occupies between one and four bytes in UTF-8.
	 *
	 * Reads additional batches until the requested number of code points
	 * is available or logical EOF is reached.
	 *
	 * The starting position must be a valid UTF-8 character boundary.
	 *
	 * @param position - Absolute byte offset or chunk-relative position.
	 *                   Defaults to the beginning of the stream.
	 * @param characterCount - Maximum number of Unicode code points to read.
	 *                         Defaults to DEFAULT_READ_CHARACTERS.
	 *
	 * @returns A string containing the available requested code points.
	 *
	 * @throws {MarkDbError} If the position or character count is invalid.
	 * @throws {MarkDbError} If the starting position is not a UTF-8
	 * character boundary.
	 * @throws {MarkDbError} If invalid or incomplete UTF-8 data is encountered.
	 *
	 * @remarks
	 * The operation is serialized through the FileStream mutex.
	 */
	async readString(
		position: StreamPosition = 0,
		characterCount: number = DEFAULT_READ_CHARACTERS
	): Promise<string> {
		if (!Number.isSafeInteger(characterCount) || characterCount < 0) {
			throw MarkDbError.invalidArgument("Invalid character read count.");
		}

		if (characterCount === 0) return "";

		await this.initialize();

		return this.mutex.runExclusive(async () => {
			let logicalProgress = this.resolvePosition(position);
			const logicalEOF = this.getLogicalEOFLocked();
			if (logicalProgress >= logicalEOF) return "";

			let cursor = this.resolveReadCursor(position);

			let remaining = characterCount;
			const parts: string[] = [];

			while (logicalProgress < logicalEOF && remaining > 0) {
				const length = Math.min(
					DEFAULT_READ_SIZE,
					logicalEOF - logicalProgress
				);

				// Read application bytes across physical chunks.
				const result = await this.readRawBytesLocked(
					cursor,
					length
				);

				const bytes = result.bytes;

				// Validate the starting UTF-8 boundary.
				if (parts.length === 0) {
					const firstByte = bytes[0];

					if (
						firstByte !== undefined &&
						isUtf8ContinuationByte(firstByte)
					) {
						throw MarkDbError.invalidArgument(
							"Read position is not a UTF-8 character boundary."
						);
					}
				}

				// Inspect the trailing UTF-8 sequence.
				const incomplete = inspectUtf8Range(bytes);

				let completeBytes = bytes;
				cursor = result.cursor;

				// Fetch missing bytes when a character spans the read boundary.
				if (incomplete !== null) {
					const continuationResult = await this.getContinuationLocked(
						cursor,
						incomplete,
						logicalEOF
					);

					const continuation = continuationResult.continuation;

					completeBytes = new Uint8Array(
						bytes.byteLength + continuation.bytes.byteLength
					);

					completeBytes.set(bytes);
					completeBytes.set(
						continuation.bytes,
						bytes.byteLength
					);

					cursor = continuationResult.cursor;
				}

				// Determine how many bytes represent the requested code points.
				const byteLength = getUtf8ByteLengthForCodePoints(
					completeBytes,
					remaining
				);

				let text: string;

				try {
					text = decoder.decode(
						completeBytes.subarray(0, byteLength)
					);
				} catch {
					throw MarkDbError.corruptedData(
						"The requested range contains invalid UTF-8 data."
					);
				}

				parts.push(text);

				let count = 0;

				for (const _ of text) {
					count++;
				}

				remaining -= count;

				// Advance logical progress by application bytes consumed.
				logicalProgress += byteLength;
			}

			return parts.join("");
		});
	}

	async writeBytes(position: StreamPosition, data: Uint8Array, shift: boolean = false): Promise<void> {
		if (!Number.isSafeInteger(length) || length < 0) {
			throw MarkDbError.invalidArgument("Invalid byte read length.");
		}
		await this.initialize();

		if (!(data instanceof Uint8Array)) {
			throw MarkDbError.invalidArgument("Data must be a Uint8Array.");
		}

		if (inspectUtf8Range(data) !== null) {
			throw MarkDbError.invalidArgument(
				"Data contains an incomplete UTF-8 sequence."
			);
		}

		const lenght = data.byteLength;

		return this.mutex.runExclusive(async () => {
			// we need a startgey here 
			// read up to last of that phsyical file
			const shiftdata = shift
				? this.readBytes(lenght)
				: null;

			// if shift allowed then overwrite till last of that file
			// then insert a file between those and write later data there
			// then insert another file after it and write data there
			// with &(continues)& escpae sequence
			// where continues means its end read from next file now 
			// if there is alreaddy continues in that file we will just
			// write ahead of it and put continues there again if its not 
			// end of that phsyical file remmber logical eof and physical eof is differnt

			// if shift not allowed then we will just overwrite data without 
			// shifting or perserving anything tho it will also resepct the continues
			// and insted of writing after continues it will go to next file
		})

		// now why continues here is the thing
		// we have 2 posisiones file level posiones called local possiones
		// and global possione whichh can change at any moment with bytes offset
		// when we write something we add a file its  not nessary that added file will have same offset
		// and tho to fix it that file from global persepctive will contan same amount of bytes data as 
		// other file but there bytes say to read 2nd file from here
		// that menas only file stream know how to use global offset application should alwas use local
		// posiiones okay 
		// the continues file work is to say its contain less data but have same size and can be written there
		// but also its means if continues read from 2nd file after reading my current data okay so
		// read and write strema will act as continues
		// in future we might try to establise the global offset but not now okay its remain not establise
		// we also do need to modifiy existing read stream functions to support continues
	}

	async writeString(position: StreamPosition, data: string, shift: boolean = false): Promise<void> {
		if (!Number.isSafeInteger(length) || length < 0) {
			throw MarkDbError.invalidArgument("Invalid byte read length.");
		}
		await this.initialize();

		return this.mutex.runExclusive(async () => {

		})
	}

	/**
	 * Resolves a stream position into a physical chunk cursor.
	 *
	 * Unlike resolvePosition(), this method preserves the physical chunk
	 * identity and local offset instead of converting the position into
	 * a global logical offset.
	 *
	 * @param position - Absolute byte offset or chunk-relative position.
	 * @returns The physical chunk ID and local byte offset.
	 *
	 * @throws {MarkDbError} If the position cannot be resolved.
	 *
	 * @remarks
	 * The caller must already hold the FileStream mutex.
	 */
	private resolveReadCursor(position: StreamPosition): ChunkIndex {
		if (typeof position !== "number") {
			return {
				chunkId: position.chunkId,
				offset: position.offset
			};
		}

		const chunkIndex = Math.floor(position / CHUNK_SIZE);
		const chunkId = this.chunkManager.get_id_at(chunkIndex);

		if (chunkId === null) {
			throw MarkDbError.invalidArgument(
				"Cannot resolve physical chunk for stream position."
			);
		}

		return {
			chunkId,
			offset: position % CHUNK_SIZE
		};
	}

	/**
	* Reads a logical byte range across physical chunks.
	*
	* Tracks physical traversal independently from logical read progress.
	* When a chunk link marker is encountered, the marker and remaining
	* unused space are skipped and reading continues from the next chunk.
	*
	* Only application bytes contribute to the requested read length.
	*
	* @param cursor - Starting physical chunk and local offset.
	* @param length - Number of application bytes to read.
	* @returns Read bytes and the updated physical cursor.
	*
	* @throws MarkDbError.invalidArgument if the requested range is invalid.
	* @throws MarkDbError.corruptedData if a required chunk is missing.
	*
	* @remarks
	* The caller must already hold the FileStream mutex.
	* This method does not perform UTF-8 validation or decoding.
	*/
	private async readRawBytesLocked(cursor: ChunkIndex, length: number): Promise<RawReadResult> {
		if (!Number.isSafeInteger(length) || length < 0) {
			throw MarkDbError.invalidArgument("Invalid logical read length.");
		}

		if (
			!cursor || typeof cursor.chunkId !== "string" || !cursor.chunkId ||
			!Number.isSafeInteger(cursor.offset) || cursor.offset < 0 ||
			cursor.offset >= CHUNK_SIZE ||
			this.chunkManager.get_index_by_id(cursor.chunkId) === null
		) {
			throw MarkDbError.invalidArgument("Invalid physical read cursor.");
		}

		if (length === 0) {
			return {
				bytes: new Uint8Array(0),
				cursor: { ...cursor }
			};
		}

		const result = new Uint8Array(length);
		let current = cursor.chunkId;
		let localOffset = cursor.offset;
		let remaining = length;
		let written = 0;

		while (remaining > 0) {
			if (current === null) {
				throw MarkDbError.corruptedData(
					"Unexpected end of logical chunk sequence."
				);
			}

			const payload = await this.getChunkPayload(current);
			const markerOffset = inspectChunkLinkMarker(payload);

			// A marker has already been reached at this local position.
			if (markerOffset !== null && localOffset >= markerOffset) {
				const next = this.chunkManager.get_next_id(current);

				if (next === null) {
					throw MarkDbError.corruptedData(
						"Chunk link marker has no following chunk."
					);
				}

				current = next;
				localOffset = 0;
				continue;
			}

			const physicalRemaining = CHUNK_SIZE - localOffset;

			const readableUntilMarker =
				markerOffset !== null
					? markerOffset - localOffset
					: physicalRemaining;

			const segmentLength = Math.min(
				remaining,
				physicalRemaining,
				readableUntilMarker
			);

			// A zero-length segment means the marker was reached.
			if (segmentLength === 0) {
				const next = this.chunkManager.get_next_id(current);

				if (next === null) {
					throw MarkDbError.corruptedData(
						"Chunk link marker has no following chunk."
					);
				}

				current = next;
				localOffset = 0;
				continue;
			}

			const available = Math.min(
				segmentLength,
				Math.max(0, payload.byteLength - localOffset)
			);

			if (available > 0) {
				result.set(
					payload.subarray(
						localOffset,
						localOffset + available
					),
					written
				);
			}
			// Missing payload bytes remain zero-filled.
			localOffset += segmentLength;
			written += segmentLength;
			remaining -= segmentLength;

			// Physical chunk boundary.
			if (localOffset >= CHUNK_SIZE) {
				const next = this.chunkManager.get_next_id(current);

				if (next === null && remaining > 0) {
					throw MarkDbError.corruptedData(
						"Unexpected end of logical chunk sequence."
					);
				}

				if (next !== null) {
					current = next;
					localOffset = 0;
				}
			}
		}

		return {
			bytes: result,
			cursor: {
				chunkId: current,
				offset: localOffset
			}
		};
	}

	/**
	 * Retrieves a chunk payload from pending changes, cache or persistent storage.
	 *
	 * Resolves the payload in the following order:
	 * 1. Pending chunks.
	 * 2. Cached payloads.
	 * 3. Physical storage through readChunk().
	 *
	 * @param chunkId - Identifier of the chunk.
	 * @returns The chunk payload as raw bytes.
	 *
	 * @throws {MarkDbError} If the physical chunk cannot be read or its
	 * header or payload capacity is invalid.
	 *
	 * @remarks
	 * TODO: Revisit this method when implementing write operations.
	 * Pending chunks and deletions may represent partial modifications rather
	 * than complete chunk payloads. The current resolution logic assumes
	 * pendingChunks contains the complete payload and does not account for
	 * pending deletions or merging partial modifications with persisted data.
	 */
	// TODO: implemnet this
	private async getChunkPayload(chunkId: string): Promise<Uint8Array> {
		return (
			this.pendingChunks.get(chunkId) ??
			this.chunkCache.get(chunkId) ??
			await this.readChunk(chunkId)
		);
	}

	/**
	 * Reads a physical chunk file and extracts its payload.
	 *
	 * Reads the complete file as raw bytes, validates its header and payload
	 * capacity, extracts the payload, and stores it in the chunk cache.
	 *
	 * The payload is returned without UTF-8 validation. It may contain
	 * malformed or incomplete UTF-8 sequences, which must be checked after
	 * logical byte ranges have been assembled, since multi-byte characters
	 * may span physical chunks.
	 *
	 * @param chunkId - Identifier of the physical chunk to read.
	 * @returns The extracted payload as raw bytes.
	 *
	 * @throws {MarkDbError} If the physical file cannot be read.
	 * @throws {MarkDbError} If the chunk header or payload capacity is invalid.
	 *
	 * @remarks
	 * This method does not guarantee that the returned payload contains valid
	 * UTF-8 data. Callers must ensure that UTF-8 validation is performed at
	 * the appropriate logical read boundary.
	 */
	private async readChunk(chunkId: string): Promise<Uint8Array> {
		const path = `${this.chunksPath}/${chunkId}.md`;

		try {
			if (!(await this.adapter.exists(path))) {
				throw MarkDbError.corruptedData(`Missing chunk: ${chunkId}`);
			}
		} catch (error) {
			if (error instanceof MarkDbError) throw error;
			throw MarkDbError.io(`Failed to check chunk "${chunkId}".`, error);
		}

		let bytes: Uint8Array;

		try {
			bytes = new Uint8Array(await this.adapter.readBinary(path));
		} catch (error) {
			try {
				// rejecting when file delted without code being known
				// curption error becuse file deleted somewhere else
				if (!(await this.adapter.exists(path))) {
					throw MarkDbError.corruptedData(`Missing chunk: ${chunkId}`);
				}
			} catch (checkError) {
				if (checkError instanceof MarkDbError) throw checkError;
			}
			throw MarkDbError.io(`Failed to read chunk "${chunkId}".`, error);
		}

		const payloadOffset = this.validateHeader(bytes, chunkId);
		const payload = bytes.slice(payloadOffset);
		this.chunkCache.set(chunkId, payload);

		return payload;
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
	 * The stream validates UTF-8 only after the requested logical range has been
	 * assembled, because a character may span physical chunk files.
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
	 * Resolves a stream position into an absolute byte offset.
	 *
	 * Accepts either a global byte offset or a chunk-relative position.
	 * Chunk-relative positions are resolved using the chunk's logical index.
	 *
	 * The resolved offset must be within the allocated logical stream,
	 * including the exact logical EOF boundary.
	 *
	 * @param position - Absolute offset or chunk ID with a local byte offset.
	 * @returns The resolved absolute byte offset.
	 *
	 * @throws {MarkDbError} If the position is invalid, outside the allocated
	 * logical range, or exceeds the safe integer limit.
	 *
	 * @remarks
	 * The caller must already hold the FileStream mutex.
	 */
	private resolvePosition(position: StreamPosition): number {
		let absoluteOffset: number;

		if (typeof position === "number") {
			if (!Number.isSafeInteger(position) || position < 0) {
				throw MarkDbError.invalidArgument("Invalid stream offset.");
			}
			absoluteOffset = position;

		} else {
			if (
				!position || typeof position.chunkId !== "string" ||
				!position.chunkId || !Number.isSafeInteger(position.offset) ||
				position.offset < 0 || position.offset >= CHUNK_SIZE
			) {
				throw MarkDbError.invalidArgument("Invalid chunk index.");
			}

			const chunkIndex = this.chunkManager.get_index_by_id(position.chunkId);
			if (chunkIndex === null) {
				throw MarkDbError.invalidArgument(
					`Unknown chunk ID: ${position.chunkId}`
				);
			}

			absoluteOffset = chunkIndex * CHUNK_SIZE + position.offset;
		}

		if (!Number.isSafeInteger(absoluteOffset)) {
			throw MarkDbError.invalidArgument(
				"Resolved position exceeds safe integer limit."
			);
		}

		if (absoluteOffset > this.getLogicalEOFLocked()) {
			throw MarkDbError.invalidArgument(
				"Position is outside the allocated logical range."
			);
		}

		return absoluteOffset;
	}

	/**
	 * Gets the logical end-of-file offset.
	 *
	 * Each physical chunk occupies one complete logical slot of CHUNK_SIZE bytes.
	 * Therefore, logical EOF is determined by the number of allocated chunks,
	 * regardless of their physical payload lengths.
	 *
	 * @returns The absolute byte offset immediately after the final logical slot.
	 *
	 * @remarks
	 * The caller must already hold the FileStream mutex.
	 */
	private getLogicalEOFLocked(): number {
		return this.chunkManager.length * CHUNK_SIZE;
	}

	/**
	 * Gets the absolute end offset of the physically written chunk payload.
	 *
	 * Calculates the offset using the final chunk's logical index and its
	 * current physical payload length.
	 *
	 * The calculation assumes all preceding chunks are completely filled.
	 * Its relationship with logical EOF and chunk link marker traversal
	 * has not yet been finalized.
	 *
	 * @returns The absolute offset immediately after the final chunk's
	 * physical payload. Returns 0 when no chunks exist.
	 *
	 * @throws {MarkDbError.corruptedData} If the final chunk cannot be found.
	 *
	 * @remarks
	 * This calculation is provisional and must not be treated as a confirmed
	 * logical EOF calculation.
	 * The implementation is intentionally unchanged until the relationship
	 * between written data, physical traversal, and logical EOF is finalized.
	 * The caller must already hold the FileStream mutex.
	 */
	private async getWrittenEndLocked(): Promise<number> {
		const length = this.chunkManager.length;
		if (length === 0) return 0;

		const lastId = this.chunkManager.get_id_at(length - 1);
		if (lastId === null) {
			throw MarkDbError.corruptedData("Missing final chunk.");
		}

		const payload = await this.getChunkPayload(lastId);
		return ((length - 1) * CHUNK_SIZE) + payload.byteLength;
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

	/**
	 * Fetches and validates the missing bytes of an incomplete UTF-8 sequence.
	 *
	 * Continues reading from the supplied physical cursor, following chunk
	 * link markers when necessary. The marker and unused space are skipped
	 * by readRawBytesLocked() and are not included in the returned bytes.
	 *
	 * The fetched bytes are combined with the incomplete sequence prefix
	 * and validated as a complete UTF-8 sequence.
	 *
	 * @param cursor - Physical position immediately after the previous raw read.
	 * @param continuation - Information about the incomplete UTF-8 sequence.
	 * @param logicalEOF - Current logical end of the stream.
	 *
	 * @returns The continuation metadata and updated physical cursor.
	 *
	 * @throws MarkDbError.corruptedData if the stream ends before the UTF-8
	 * sequence can be completed or the completed sequence is invalid.
	 *
	 * @remarks
	 * The caller must already hold the FileStream mutex.
	 * Only the missing application bytes count toward logical read progress.
	 */
	private async getContinuationLocked(
		cursor: ChunkIndex,
		continuation: IncompleteUtf8Sequence,
		logicalEOF: number
	): Promise<ContinuationReadResult> {
		const chunkIndex = this.chunkManager.get_index_by_id(cursor.chunkId);

		if (chunkIndex === null) {
			throw MarkDbError.corruptedData(
				"Cannot resolve the continuation cursor."
			);
		}

		const globalOffset = chunkIndex * CHUNK_SIZE + cursor.offset;

		if (
			globalOffset > logicalEOF ||
			continuation.missingLength > logicalEOF - globalOffset
		) {
			throw MarkDbError.corruptedData(
				"The stream ends inside a UTF-8 character."
			);
		}

		const result = await this.readRawBytesLocked(
			cursor,
			continuation.missingLength
		);

		const completeSequence = new Uint8Array(
			continuation.prefixLength + result.bytes.byteLength
		);

		completeSequence.set(continuation.prefix);
		completeSequence.set(result.bytes, continuation.prefixLength);

		validateUtf8SequencePrefix(
			completeSequence,
			0,
			completeSequence.byteLength
		);

		return {
			continuation: {
				length: result.bytes.byteLength,
				bytes: result.bytes,
				remove_length: continuation.prefixLength
			},
			cursor: result.cursor
		};
	}


















	// async shiftWrite(offset: StreamPosition, data: string): Promise<void> {
	// 	await this.initialize();
	// 	if (typeof data !== "string") throw MarkDbError.invalidArgument("Data must be a string.");
	// 	await this.mutex.runExclusive(async () => {
	// 		const position = this.resolvePosition(offset);
	// 		const existing = await this.readBytes(0, await this.getOffsetLocked());
	// 		if (position > existing.byteLength) throw MarkDbError.invalidArgument("Stream offset is beyond the end of the stream.");
	// 		const inserted = encoder.encode(data);
	// 		const next = new Uint8Array(existing.byteLength + inserted.byteLength);
	// 		next.set(existing.subarray(0, position));
	// 		next.set(inserted, position);
	// 		next.set(existing.subarray(position), position + inserted.byteLength);
	// 		await this.replaceAll(next);
	// 	});
	// 	await this.flush();
	// }

	// /**
	//  * Appends UTF-8 data to the end of the logical FileStream.
	//  *
	//  * Determines the current append position, allocates or locates the
	//  * required chunk space, and writes the encoded data across chunk
	//  * boundaries when necessary.
	//  *
	//  * The operation updates the logical stream contents without requiring
	//  * callers to calculate physical chunk locations.
	//  *
	//  * @param data - String content to append.
	//  * @returns A promise that resolves when the append operation completes.
	//  *
	//  * @throws {MarkDbError} If the data cannot be encoded or stored.
	//  */
	// async append(data: string): Promise<void> {
	// 	await this.shiftWrite(await this.getOffset(), data);
	// }

	// /**
	//  * Retrieves the current logical end position of the FileStream.
	//  *
	//  * The returned position represents the byte offset at which the next
	//  * append operation would begin.
	//  *
	//  * The calculation must account for the logical positions of all chunks
	//  * and the amount of data stored in the final chunk.
	//  *
	//  * @returns A promise resolving to the next available logical byte offset.
	//  *
	//  * @throws {MarkDbError} If the stream position cannot be determined.
	//  */
	// async getOffset(): Promise<number> {
	// 	await this.initialize();
	// 	return this.mutex.runExclusive(() => this.getOffsetLocked());
	// }

	// /**
	//  * Persists pending FileStream changes to physical storage.
	//  *
	//  * Coordinates the required persistence operations for modified chunks,
	//  * index state, and WAL records.
	//  *
	//  * Ensures that the required recovery information is recorded before
	//  * considering the corresponding physical changes committed.
	//  *
	//  * Once all required persistence operations complete successfully,
	//  * the stream can be considered flushed.
	//  *
	//  * @returns A promise that resolves when all pending changes are persisted.
	//  *
	//  * @throws {MarkDbError} If pending changes cannot be persisted.
	//  */
	// async flush(): Promise<void> {
	// 	await this.initialize();
	// 	await this.mutex.runExclusive(async () => {
	// 		if (this.pendingChunks.size === 0 && this.pendingDeletes.size === 0) return;
	// 		if (await this.adapter.exists(this.walPath)) await this.recover();
	// 		await this.wal.create(`${this.root}/.wal`, "filestream");
	// 		let reader: Awaited<ReturnType<WAL["get"]>> | undefined;
	// 		try {
	// 			for (const [chunkId, payload] of this.pendingChunks) {
	// 				await this.wal.append({ type: "FILESTREAM_CHUNK", action: "UPDATE", path: chunkId, data: encodeBytes(payload) });
	// 			}
	// 			for (const chunkId of this.pendingDeletes) {
	// 				await this.wal.append({ type: "FILESTREAM_CHUNK", action: "DELETE", path: chunkId, data: "" });
	// 			}
	// 			reader = await this.wal.get();
	// 			const commitId = reader.getHeader().commitId;
	// 			await reader.close();
	// 			reader = undefined;
	// 			for (const [chunkId, payload] of this.pendingChunks) await this.writeChunk(chunkId, payload, commitId);
	// 			for (const chunkId of this.pendingDeletes) {
	// 				const path = `${this.chunksPath}/${chunkId}.md`;
	// 				if (await this.adapter.exists(path)) await this.adapter.remove(path);
	// 			}
	// 			this.pendingChunks.clear();
	// 			this.pendingDeletes.clear();
	// 		} catch (error) {
	// 			this.wal = new MarkDbWAL(this.adapter);
	// 			throw error;
	// 		} finally {
	// 			if (reader) await reader.close();
	// 		}
	// 		try {
	// 			await this.wal.close();
	// 		} catch (error) {
	// 			// Test adapters and some non-Obsidian hosts do not expose trash APIs.
	// 			if (await this.adapter.exists(this.walPath)) await this.adapter.remove(this.walPath);
	// 			else throw error;
	// 		}
	// 	});
	// }


	// /**
	//  * Recovers the FileStream's persisted state using WAL records.
	//  *
	//  * Reads the WAL and processes its recorded operations to reconcile
	//  * physical storage with the operations recorded before the previous
	//  * shutdown or interruption.
	//  *
	//  * Recovery is coordinated by FileStream because it owns WAL access
	//  * and the physical storage lifecycle.
	//  *
	//  * During recovery, FileStream is responsible for:
	//  *
	//  * - Reading and validating WAL records.
	//  * - Processing recorded operations in the required order.
	//  * - Restoring or reconciling affected physical files.
	//  * - Providing recovered index state to IndexManager.
	//  * - Ensuring the in-memory managers reflect the recovered storage state.
	//  *
	//  * The WAL reader must be closed after processing, including when recovery
	//  * fails.
	//  *
	//  * This operation should complete before normal read and write operations
	//  * are allowed.
	//  *
	//  * @returns A promise that resolves when recovery completes successfully.
	//  *
	//  * @throws {MarkDbError} CORRUPTED_DATA if WAL records are invalid.
	//  * @throws {MarkDbError} IO if WAL records cannot be read or physical
	//  * storage cannot be recovered.
	//  * @throws {MarkDbError} If a recorded operation cannot be processed.
	//  */
	// private async recover(): Promise<void> {
	// 	if (!(await this.adapter.exists(this.walPath))) return;
	// 	const reader = new MarkDbWALReader(this.adapter);
	// 	try {
	// 		await reader.load(this.walPath);
	// 		const commitId = reader.getHeader().commitId;
	// 		for (const record of await reader.read()) {
	// 			if (record.type !== "FILESTREAM_CHUNK") continue;
	// 			if (record.action === "DELETE") {
	// 				const path = `${this.chunksPath}/${record.path}.md`;
	// 				if (await this.adapter.exists(path)) await this.adapter.remove(path);
	// 				continue;
	// 			}
	// 			if (record.action !== "CREATE" && record.action !== "UPDATE") {
	// 				throw MarkDbError.corruptedData("Invalid FileStream WAL action.");
	// 			}
	// 			await this.writeChunk(record.path, decodeBytes(record.data), commitId);
	// 		}
	// 	} catch (error) {
	// 		if (error instanceof MarkDbError) throw error;
	// 		throw MarkDbError.recoveryFailed("Failed to recover FileStream.", error);
	// 	} finally {
	// 		await reader.close();
	// 	}
	// 	await this.adapter.remove(this.walPath);
	// 	this.chunkManager = new ChunkManager(await this.getAllChunksIds(this.chunksPath));
	// }


	// private async overwrite(position: StreamPosition, data: Uint8Array): Promise<void> {
	// 	const offset = this.resolvePosition(position);
	// 	if (!Number.isSafeInteger(offset + data.byteLength)) throw MarkDbError.invalidArgument("Write range exceeds safe integer limit.");
	// 	let written = 0;
	// 	let index = Math.floor(offset / CHUNK_SIZE);
	// 	let localOffset = offset % CHUNK_SIZE;
	// 	while (written < data.byteLength) {
	// 		const id = await this.ensureChunk(index);
	// 		const payload = await this.getChunkPayload(id);
	// 		const length = Math.min(data.byteLength - written, CHUNK_SIZE - localOffset);
	// 		const next = new Uint8Array(Math.max(payload.byteLength, localOffset + length));
	// 		next.set(payload);
	// 		next.set(data.subarray(written, written + length), localOffset);
	// 		this.stageChunk(id, next);
	// 		written += length;
	// 		index += 1;
	// 		localOffset = 0;
	// 	}
	// }

	// private async replaceAll(data: Uint8Array): Promise<void> {
	// 	const oldIds: string[] = [];
	// 	for (let index = 0, id = this.chunkManager.get_id_at(0); id !== null; index += 1, id = this.chunkManager.get_id_at(index)) oldIds.push(id);
	// 	this.chunkManager = new ChunkManager();
	// 	this.pendingChunks.clear();
	// 	for (const id of oldIds) this.pendingDeletes.add(id);
	// 	for (let offset = 0; offset < data.byteLength;) {
	// 		const id = this.chunkManager.append();
	// 		const end = Math.min(offset + CHUNK_SIZE, data.byteLength);
	// 		this.stageChunk(id, data.slice(offset, end));
	// 		offset = end;
	// 	}
	// }

	// private async ensureChunk(index: number): Promise<string> {
	// 	let id = this.chunkManager.get_id_at(index);
	// 	while (id === null) {
	// 		this.chunkManager.append();
	// 		id = this.chunkManager.get_id_at(index);
	// 	}
	// 	return id;
	// }

	// private stageChunk(chunkId: string, payload: Uint8Array): void {
	// 	if (payload.byteLength > CHUNK_SIZE) throw MarkDbError.invalidArgument("Chunk payload exceeds logical capacity.");
	// 	this.pendingDeletes.delete(chunkId);
	// 	this.pendingChunks.set(chunkId, payload);
	// }

	// private async writeChunk(chunkId: string, payload: Uint8Array, commitId: string): Promise<void> {
	// 	let header = FileHeader.create(HEADER_NAMES.CHUNK, MarkdbVersion, commitId, 0).serialize();
	// 	let size = encoder.encode(header).byteLength + payload.byteLength;
	// 	while (true) {
	// 		header = FileHeader.create(HEADER_NAMES.CHUNK, MarkdbVersion, commitId, size).serialize();
	// 		const nextSize = encoder.encode(header).byteLength + payload.byteLength;
	// 		if (nextSize === size) break;
	// 		size = nextSize;
	// 	}
	// 	const bytes = new Uint8Array(encoder.encode(header).byteLength + payload.byteLength);
	// 	bytes.set(encoder.encode(header));
	// 	bytes.set(payload, encoder.encode(header).byteLength);
	// 	try {
	// 		const adapter = this.adapter as DataAdapter & { writeBinary?: (path: string, data: ArrayBuffer) => Promise<void> };
	// 		if (adapter.writeBinary) await adapter.writeBinary(`${this.chunksPath}/${chunkId}.md`, bytes.buffer);
	// 		else await this.adapter.write(`${this.chunksPath}/${chunkId}.md`, `${BINARY_FALLBACK_PREFIX}${encodeBytes(bytes)}`);
	// 	}
	// 	catch (error) { throw MarkDbError.io(`Failed to write chunk "${chunkId}".`, error); }
	// }


}
