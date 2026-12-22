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
	0xEF, 0xB7, 0x90, 0x63
] as const);

export { CHUNK_SIZE, CHUNK_LINK_MARKER };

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
		let matchedLength = 0;
		while (
			matchedLength < CHUNK_LINK_MARKER.length &&
			data[offset + matchedLength] === CHUNK_LINK_MARKER[matchedLength]
		) {
			matchedLength++;
		}

		if (
			matchedLength > 0 &&
			matchedLength < CHUNK_LINK_MARKER.length &&
			offset + matchedLength === data.length
		) {
			throw MarkDbError.corruptedData(
				"Truncated chunk link marker."
			);
		}

		if (
			matchedLength === CHUNK_LINK_MARKER.length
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
 * Encodes a byte array into a Base64 string.
 *
 * This is used to store binary chunk data safely inside WAL records,
 * which store their data as strings.
 *
 * @param bytes - The byte array to encode.
 * @returns The Base64-encoded representation of the bytes.
 */
export function encodeBytes(bytes: Uint8Array): string {
	let binary = "";

	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]!);
	}

	return btoa(binary);
}

/**
 * Decodes a Base64 string into a byte array.
 *
 * This is used to restore the original chunk data from WAL records
 * during recovery.
 *
 * @param value - The Base64-encoded string to decode.
 * @returns The decoded byte array.
 * @throws {MarkDbError} If the provided string is not valid Base64 data.
 */
export function decodeBytes(value: string): Uint8Array {
	if (typeof value !== "string") {
		throw MarkDbError.corruptedData("Invalid WAL chunk data.");
	}

	if (
		value.length % 4 !== 0 ||
		!/^[A-Za-z0-9+/]*={0,2}$/.test(value) ||
		(value.includes("=") && !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))
	) {
		throw MarkDbError.corruptedData("Invalid WAL chunk data.");
	}

	let binary: string;

	try {
		binary = atob(value);
	} catch {
		throw MarkDbError.corruptedData("Invalid WAL chunk data.");
	}

	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}

	if (encodeBytes(bytes) !== value) {
		throw MarkDbError.corruptedData("Invalid WAL chunk data.");
	}

	return bytes;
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

			await this.recover();
			await this.indexManager.loadIndex();
			this.initialized = true;
		});
	}

	/**
	 * Collects the application bytes in physical chunk order.
	 *
	 * This compatibility helper is used by the legacy text-facing FileStream
	 * methods. It follows storage markers and never exposes marker or reserved
	 * bytes to callers.
	 *
	 * The caller must already hold the FileStream mutex.
	 */
	private async collectApplicationBytesLocked(): Promise<Uint8Array> {
		const parts: Uint8Array[] = [];
		let totalLength = 0;

		for (let index = 0; index < this.chunkManager.length; index++) {
			const chunkId = this.chunkManager.get_id_at(index);
			if (chunkId === null) {
				throw MarkDbError.corruptedData("Missing chunk during traversal.");
			}

			const payload = await this.getChunkPayload(chunkId);
			const markerOffset = inspectChunkLinkMarker(payload);
			const part = markerOffset === null
				? payload
				: payload.subarray(0, markerOffset);

			if (!Number.isSafeInteger(totalLength + part.byteLength)) {
				throw MarkDbError.invalidArgument("Stream exceeds the safe byte limit.");
			}

			parts.push(part);
			totalLength += part.byteLength;
		}

		const result = new Uint8Array(totalLength);
		let offset = 0;
		for (const part of parts) {
			result.set(part, offset);
			offset += part.byteLength;
		}
		return result;
	}

	/**
	 * Replaces the complete logical stream with staged physical chunks.
	 *
	 * The caller must already hold the FileStream mutex.
	 */
	private stageReplacementLocked(data: Uint8Array): void {
		const existingIds = Array.from(
			{ length: this.chunkManager.length },
			(_, index) => this.chunkManager.get_id_at(index)!
		);
		const requiredChunks = data.byteLength === 0
			? 0
			: Math.ceil(data.byteLength / CHUNK_SIZE);
		const ids = existingIds.slice(0, requiredChunks);
		const nextManager = new ChunkManager(ids);

		while (ids.length < requiredChunks) {
			ids.push(nextManager.append());
		}

		const nextChunks = new Map<string, Uint8Array>();
		for (let index = 0; index < ids.length; index++) {
			const start = index * CHUNK_SIZE;
			const end = Math.min(start + CHUNK_SIZE, data.byteLength);
			const segment = data.subarray(start, end);
			const hasNext = index < ids.length - 1;

			if (!hasNext || segment.byteLength === CHUNK_SIZE) {
				nextChunks.set(ids[index]!, segment.slice());
				continue;
			}

			const payload = new Uint8Array(CHUNK_SIZE);
			payload.fill(EMPTY_SPACE_MARKER);
			payload.set(segment);
			payload.set(CHUNK_LINK_MARKER, segment.byteLength);
			nextChunks.set(ids[index]!, payload);
		}

		this.pendingChunks.clear();
		this.pendingDeletes.clear();
		this.chunkCache.clear();

		for (const [chunkId, payload] of nextChunks) {
			this.pendingChunks.set(chunkId, payload);
			this.chunkCache.set(chunkId, payload.slice());
		}
		for (const chunkId of existingIds.slice(requiredChunks)) {
			this.pendingDeletes.add(chunkId);
		}

		this.chunkManager = nextManager;
	}

	/**
	 * Reads text using the legacy FileStream API.
	 *
	 * Positions and lengths are UTF-8 byte offsets, matching the MarkDB
	 * application contract. The complete range is decoded only after it has
	 * been assembled, so a character cannot be split silently.
	 */
	async read(position: number = 0, length?: number): Promise<string> {
		if (!Number.isSafeInteger(position) || position < 0) {
			throw MarkDbError.invalidArgument("Invalid stream offset.");
		}
		if (length !== undefined && (!Number.isSafeInteger(length) || length < 0)) {
			throw MarkDbError.invalidArgument("Length must be a non-negative safe integer.");
		}

		await this.initialize();
		return this.mutex.runExclusive(async () => {
			const bytes = await this.collectApplicationBytesLocked();
			if (position > bytes.byteLength) {
				throw MarkDbError.invalidArgument("Invalid stream offset.");
			}
			const end = length === undefined
				? bytes.byteLength
				: Math.min(position + length, bytes.byteLength);

			try {
				return decoder.decode(bytes.subarray(position, end));
			} catch {
				throw MarkDbError.invalidArgument("Requested range splits a UTF-8 character.");
			}
		});
	}

	/** Returns the number of application bytes currently staged or persisted. */
	async getOffset(): Promise<number> {
		await this.initialize();
		return this.mutex.runExclusive(async () =>
			(await this.collectApplicationBytesLocked()).byteLength
		);
	}

	/**
	 * Writes either a complete stream or an overwrite at a byte offset.
	 */
	async write(value: string): Promise<void>;
	async write(position: number, value: string): Promise<void>;
	async write(positionOrValue: number | string, value?: string): Promise<void> {
		if (typeof positionOrValue === "string") {
			if (value !== undefined) {
				throw MarkDbError.invalidArgument("Invalid write arguments.");
			}
			if (positionOrValue.length === 0) {
				await this.initialize();
				await this.mutex.runExclusive(async () => {
					this.stageReplacementLocked(new Uint8Array(0));
				});
				await this.flush();
				return;
			}
			await this.initialize();
			await this.mutex.runExclusive(async () => {
				this.stageReplacementLocked(encoder.encode(positionOrValue));
			});
			await this.flush();
			return;
		}

		if (value === undefined) {
			throw MarkDbError.invalidArgument("Missing write value.");
		}
		await this.writeString(positionOrValue, value, false);
		await this.flush();
	}

	/** Inserts text at a byte offset using the legacy FileStream API. */
	async shiftWrite(position: number, value: string): Promise<void> {
		await this.writeString(position, value, true);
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

	/**
	 * Writes UTF-8 bytes at the specified stream position.
	 *
	 * When shift is false, existing bytes are overwritten.
	 * When shift is true, the existing data is shifted forward to make room.
	 *
	 * Changes are staged in memory and persisted separately through flush().
	 *
	 * @param position - Global byte offset or physical chunk position.
	 * @param data - Complete UTF-8 byte sequence to write.
	 * @param shift - Whether existing data should be shifted forward.
	 */
	async writeBytes(position: StreamPosition, data: Uint8Array, shift: boolean = false): Promise<void> {
		if (!(data instanceof Uint8Array)) {
			throw MarkDbError.invalidArgument(
				"Data must be a Uint8Array."
			);
		}

		if (typeof shift !== "boolean") {
			throw MarkDbError.invalidArgument(
				"Shift must be a boolean."
			);
		}

		await this.initialize();

		await this.mutex.runExclusive(async () => {
			// Validate and resolve the supplied position.
			this.resolvePosition(position);

			const cursor = this.resolveReadCursor(position);
			if (data.byteLength > 0) {
				const current = await this.readRawBytesLocked(cursor, 1);
				if (isUtf8ContinuationByte(current.bytes[0] ?? 0)) {
					throw MarkDbError.invalidArgument(
						"Write position is not a UTF-8 character boundary."
					);
				}
			}

			if (shift) {
				await this.insertRawBytesLocked(cursor, data);
			} else {
				await this.writeRawBytesLocked(cursor, data);
			}
		});
	}

	/**
	 * Writes a string at the specified stream position.
	 *
	 * The string is encoded as UTF-8 before being passed to writeBytes().
	 *
	 * @param position - Global byte offset or physical chunk position.
	 * @param data - String content to write.
	 * @param shift - Whether existing data should be shifted forward.
	 */
	async writeString(position: StreamPosition, data: string, shift: boolean = false): Promise<void> {
		if (typeof data !== "string") {
			throw MarkDbError.invalidArgument(
				"Data must be a string."
			);
		}

		const bytes = encoder.encode(data);

		await this.writeBytes(position, bytes, shift);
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
	private async getChunkPayload(chunkId: string): Promise<Uint8Array> {
		if (this.pendingDeletes.has(chunkId) && !this.pendingChunks.has(chunkId)) {
			throw MarkDbError.corruptedData(`Chunk is pending deletion: ${chunkId}`);
		}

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

	private async writeChunk(chunkId: string, data: Uint8Array, commitId: string): Promise<void> {
		if (!(data instanceof Uint8Array)) {
			throw MarkDbError.invalidArgument("Chunk data must be a Uint8Array.");
		}

		if (!chunkId || chunkId.includes("/") || chunkId.includes("\\") || chunkId.includes("\0") || chunkId === "." || chunkId === "..") {
			throw MarkDbError.invalidArgument("Invalid chunk ID.");
		}

		if (!commitId) {
			throw MarkDbError.invalidArgument("Invalid WAL commit ID.");
		}

		if (data.byteLength > CHUNK_SIZE) {
			throw MarkDbError.invalidArgument(`Chunk data cannot exceed ${CHUNK_SIZE} bytes.`);
		}

		inspectChunkLinkMarker(data);
		// UTF-8 validation is deliberately deferred until logical bytes from
		// adjacent chunks have been assembled. A payload may begin or end with
		// part of a character at a physical boundary.

		const path = `${this.chunksPath}/${chunkId}.md`;

		try {
			let fileSize = data.byteLength;
			let headerBytes: Uint8Array;

			while (true) {
				const header = FileHeader.create(
					HEADER_NAMES.CHUNK,
					MarkdbVersion,
					commitId,
					fileSize
				);

				headerBytes = encoder.encode(header.serialize());
				const nextFileSize = headerBytes.byteLength + data.byteLength;
				if (nextFileSize === fileSize) break;
				fileSize = nextFileSize;
			}

			const fileBytes = new Uint8Array(headerBytes!.byteLength + data.byteLength);
			fileBytes.set(headerBytes!);
			fileBytes.set(data, headerBytes!.byteLength);

			await this.adapter.writeBinary(path, fileBytes.buffer.slice(
				fileBytes.byteOffset,
				fileBytes.byteOffset + fileBytes.byteLength
			));
		} catch (error) {
			if (error instanceof MarkDbError) throw error;
			throw MarkDbError.io(`Failed to write chunk "${chunkId}".`, error);
		}
	}

	/**
	 * Overwrites application bytes across physical chunks without shifting
	 * subsequent data.
	 *
	 * Follows chunk link markers when necessary. Link markers and unused
	 * space are preserved and never overwritten.
	 *
	 * Modified chunk payloads are collected locally and added to
	 * pendingChunks only after the complete operation succeeds.
	 *
	 * @param cursor - Physical chunk and local byte offset to begin writing.
	 * @param data - Complete UTF-8 byte sequence to write.
	 *
	 * @throws {MarkDbError} If the cursor or data is invalid.
	 * @throws {MarkDbError} If the write exceeds logical EOF.
	 * @throws {MarkDbError} If a required subsequent chunk is missing.
	 *
	 * @remarks
	 * The caller must already hold the FileStream mutex.
	 * WAL persistence is handled during flush(), not here.
	 */
	private async writeRawBytesLocked(cursor: ChunkIndex, data: Uint8Array): Promise<void> {
		if (!(data instanceof Uint8Array)) {
			throw MarkDbError.invalidArgument("Data must be a Uint8Array.");
		}

		if (inspectUtf8Range(data) !== null) {
			throw MarkDbError.invalidArgument("Data contains an incomplete UTF-8 sequence.");
		}

		if (
			!cursor || typeof cursor.chunkId !== "string" ||
			!cursor.chunkId || !Number.isSafeInteger(cursor.offset) ||
			cursor.offset < 0 || cursor.offset >= CHUNK_SIZE
		) {
			throw MarkDbError.invalidArgument("Invalid physical write cursor.");
		}

		const chunkIndex = this.chunkManager.get_index_by_id(
			cursor.chunkId
		);

		if (chunkIndex === null) {
			throw MarkDbError.invalidArgument(
				"Unknown chunk ID."
			);
		}

		// Ensure the requested write stays within logical EOF.
		const logicalOffset = chunkIndex * CHUNK_SIZE + cursor.offset;

		if (!Number.isSafeInteger(logicalOffset)) {
			throw MarkDbError.invalidArgument(
				"Resolved write position exceeds safe integer limit."
			);
		}

		const logicalEOF = this.getLogicalEOFLocked();

		if (
			logicalOffset > logicalEOF ||
			data.byteLength > logicalEOF - logicalOffset
		) {
			throw MarkDbError.invalidArgument(
				"Write range exceeds logical EOF."
			);
		}

		if (data.byteLength === 0) return;

		// Keep changes local until the entire write succeeds.
		const updates = new Map<string, Uint8Array>();

		let currentChunkId = cursor.chunkId;
		let localOffset = cursor.offset;

		let written = 0;
		const totalLength = data.byteLength;

		while (written < totalLength) {
			// Prefer an already modified payload during traversal.
			const payload =
				updates.get(currentChunkId) ??
				await this.getChunkPayload(currentChunkId);

			const markerOffset = inspectChunkLinkMarker(payload);

			// If the cursor has reached or passed the marker,
			// continue from the next physical chunk.
			if (
				markerOffset !== null &&
				localOffset >= markerOffset
			) {
				const next = this.chunkManager.get_next_id(
					currentChunkId
				);

				if (next === null) {
					throw MarkDbError.corruptedData(
						"Chunk link marker has no following chunk."
					);
				}

				currentChunkId = next;
				localOffset = 0;
				continue;
			}

			const physicalRemaining = CHUNK_SIZE - localOffset;

			// Never allow application data to overwrite a link marker.
			const markerRemaining = markerOffset !== null
				? markerOffset - localOffset
				: physicalRemaining;

			const segmentLength = Math.min(
				totalLength - written,
				physicalRemaining,
				markerRemaining
			);

			if (segmentLength <= 0) {
				throw MarkDbError.corruptedData(
					"Invalid physical write range."
				);
			}

			// Create a complete updated payload.
			const nextPayload = new Uint8Array(
				Math.max(
					payload.byteLength,
					localOffset + segmentLength
				)
			);

			nextPayload.set(payload);

			nextPayload.set(
				data.subarray(
					written,
					written + segmentLength
				),
				localOffset
			);

			updates.set(currentChunkId, nextPayload);

			written += segmentLength;
			localOffset += segmentLength;

			if (written >= totalLength) break;

			// Move to the next chunk when reaching either
			// the link marker or the physical chunk boundary.
			const reachedMarker =
				markerOffset !== null &&
				localOffset >= markerOffset;

			const reachedPhysicalEnd =
				localOffset >= CHUNK_SIZE;

			if (reachedMarker || reachedPhysicalEnd) {
				const next = this.chunkManager.get_next_id(
					currentChunkId
				);

				if (next === null) {
					throw MarkDbError.corruptedData(
						reachedMarker
							? "Chunk link marker has no following chunk."
							: "Unexpected end of logical chunk sequence."
					);
				}

				currentChunkId = next;
				localOffset = 0;
			}
		}

		// Commit the completed payloads to pending state.
		for (const [chunkId, payload] of updates) {
			this.pendingChunks.set(chunkId, payload);
			this.chunkCache.set(chunkId, payload);
		}
	}


	/**
	 * Inserts application bytes at a physical position and shifts all
	 * subsequent application data forward.
	 *
	 * Existing chunk IDs are reused wherever possible. Additional chunks
	 * are appended when the inserted data exceeds the available capacity.
	 *
	 * Link markers are regenerated to represent transitions between
	 * partially filled physical chunks. Markers and unused space are
	 * never included in application data.
	 *
	 * @param cursor - Physical chunk and local offset where data is inserted.
	 * @param data - Complete UTF-8 byte sequence to insert.
	 *
	 * @throws {MarkDbError} If the cursor or data is invalid.
	 * @throws {MarkDbError} If existing chunk data is corrupted.
	 * @throws {MarkDbError} If the resulting stream exceeds the safe
	 * integer limit.
	 *
	 * @remarks
	 * The caller must already hold the FileStream mutex.
	 * Modified chunks are staged in pendingChunks. Physical persistence
	 * is handled separately by flush().
	 */
	private async insertRawBytesLocked(
		cursor: ChunkIndex,
		data: Uint8Array
	): Promise<void> {
		if (!(data instanceof Uint8Array)) {
			throw MarkDbError.invalidArgument(
				"Data must be a Uint8Array."
			);
		}

		if (inspectUtf8Range(data) !== null) {
			throw MarkDbError.invalidArgument(
				"Data contains an incomplete UTF-8 sequence."
			);
		}

		if (
			!cursor ||
			typeof cursor.chunkId !== "string" ||
			!cursor.chunkId ||
			!Number.isSafeInteger(cursor.offset) ||
			cursor.offset < 0 ||
			cursor.offset >= CHUNK_SIZE
		) {
			throw MarkDbError.invalidArgument(
				"Invalid physical insertion cursor."
			);
		}

		if (this.chunkManager.get_index_by_id(cursor.chunkId) === null) {
			throw MarkDbError.invalidArgument(
				"Unknown chunk ID."
			);
		}

		if (data.byteLength === 0) return;

		// Find the insertion chunk and collect all following chunk IDs.
		let startIndex = this.chunkManager.get_index_by_id(
			cursor.chunkId
		)!;

		let startOffset = cursor.offset;

		const chunkIds: string[] = [];

		for (
			let index = startIndex;
			index < this.chunkManager.length;
			index++
		) {
			const id = this.chunkManager.get_id_at(index);

			if (id === null) {
				throw MarkDbError.corruptedData(
					"Invalid chunk ordering."
				);
			}

			chunkIds.push(id);
		}

		// Load the first chunk to determine whether the cursor
		// points before or after its link marker.
		let firstPayload = await this.getChunkPayload(
			cursor.chunkId
		);

		const firstMarker = inspectChunkLinkMarker(firstPayload);

		if (firstMarker !== null) {
			const markerEnd = firstMarker + CHUNK_LINK_MARKER.length;

			// A cursor cannot point inside the reserved marker.
			if (
				startOffset > firstMarker &&
				startOffset < markerEnd
			) {
				throw MarkDbError.invalidArgument(
					"Insertion position is inside a chunk link marker."
				);
			}

			// A position at or beyond the marker continues in
			// the following physical chunk.
			if (startOffset >= firstMarker) {
				const next = this.chunkManager.get_next_id(
					cursor.chunkId
				);

				if (next === null) {
					throw MarkDbError.corruptedData(
						"Chunk link marker has no following chunk."
					);
				}

				startIndex++;
				startOffset = 0;
				chunkIds.shift();
				firstPayload = await this.getChunkPayload(next);
			}
		}

		if (chunkIds.length === 0) {
			throw MarkDbError.invalidArgument(
				"No physical chunk available for insertion."
			);
		}

		// Preserve the bytes before the insertion position.
		const prefix = new Uint8Array(startOffset);

		prefix.set(
			firstPayload.subarray(
				0,
				Math.min(startOffset, firstPayload.byteLength)
			)
		);

		// Collect the existing application data after the cursor.
		// Link markers and their unused space are excluded.
		const suffixParts: Uint8Array[] = [];
		let suffixLength = 0;

		for (let i = 0; i < chunkIds.length; i++) {
			const chunkId = chunkIds[i]!;
			const payload = await this.getChunkPayload(chunkId);

			const markerOffset = inspectChunkLinkMarker(payload);
			const offset = i === 0 ? startOffset : 0;
			const hasNext = i < chunkIds.length - 1;

			let segment: Uint8Array;

			if (markerOffset !== null) {
				if (offset > markerOffset) {
					throw MarkDbError.corruptedData(
						"Invalid chunk traversal position."
					);
				}

				segment = payload.slice(offset, markerOffset);
			} else if (hasNext) {
				// Without a marker, the physical chunk boundary
				// remains part of the logical byte range.
				segment = new Uint8Array(CHUNK_SIZE - offset);

				segment.set(
					payload.subarray(
						offset,
						Math.min(payload.byteLength, CHUNK_SIZE)
					)
				);
			} else {
				// The final chunk ends at its physical payload length.
				segment = payload.slice(offset);
			}

			if (!Number.isSafeInteger(suffixLength + segment.byteLength)) {
				throw MarkDbError.invalidArgument(
					"Insertion range exceeds safe integer limit."
				);
			}

			suffixParts.push(segment);
			suffixLength += segment.byteLength;
		}

		const totalLength = data.byteLength + suffixLength;

		if (!Number.isSafeInteger(totalLength + prefix.byteLength)) {
			throw MarkDbError.invalidArgument(
				"Insertion range exceeds safe integer limit."
			);
		}

		// Combine the inserted bytes and the existing suffix.
		const shiftedData = new Uint8Array(totalLength);

		shiftedData.set(data);

		let suffixOffset = data.byteLength;

		for (const part of suffixParts) {
			shiftedData.set(part, suffixOffset);
			suffixOffset += part.byteLength;
		}

		// Work with a temporary manager so the original ordering
		// is not changed until all payloads have been prepared.
		const nextChunkManager = new ChunkManager(
			Array.from(
				{ length: this.chunkManager.length },
				(_, index) => this.chunkManager.get_id_at(index)!
			)
		);

		const updates = new Map<string, Uint8Array>();

		let consumed = 0;

		for (let i = 0; ; i++) {
			const chunkId = chunkIds[i];

			if (chunkId === undefined) {
				throw MarkDbError.corruptedData(
					"Missing chunk during insertion."
				);
			}

			const chunkPrefix = i === 0
				? prefix
				: new Uint8Array(0);

			const capacity = CHUNK_SIZE - chunkPrefix.byteLength;
			const remaining = totalLength - consumed;

			// Add a chunk when the final available chunk cannot
			// hold all remaining application data.
			if (i === chunkIds.length - 1 && remaining > capacity) {
				const newId = nextChunkManager.append();
				chunkIds.push(newId);
			}

			const hasNext = i < chunkIds.length - 1;

			let payload: Uint8Array;

			if (!hasNext) {
				// Final chunk: no marker is required.
				const segment = shiftedData.subarray(
					consumed,
					consumed + remaining
				);

				payload = new Uint8Array(
					chunkPrefix.byteLength + segment.byteLength
				);

				payload.set(chunkPrefix);
				payload.set(segment, chunkPrefix.byteLength);

				consumed += segment.byteLength;
			} else if (remaining >= capacity) {
				// The chunk is completely filled, so the next
				// physical chunk follows naturally at the boundary.
				const segment = shiftedData.subarray(
					consumed,
					consumed + capacity
				);

				payload = new Uint8Array(CHUNK_SIZE);
				payload.set(chunkPrefix);
				payload.set(segment, chunkPrefix.byteLength);

				consumed += capacity;
			} else {
				// A partial chunk needs a link marker.
				// Reserve four bytes for the marker and move any
				// remaining application bytes to the next chunk.
				const markerCapacity = capacity - CHUNK_LINK_MARKER.length;

				if (markerCapacity < 0) {
					throw MarkDbError.corruptedData(
						"Insufficient space for a chunk link marker."
					);
				}

				const segmentLength = Math.min(
					remaining,
					markerCapacity
				);

				const segment = shiftedData.subarray(
					consumed,
					consumed + segmentLength
				);

				payload = new Uint8Array(CHUNK_SIZE);
				payload.fill(EMPTY_SPACE_MARKER);

				payload.set(chunkPrefix);
				payload.set(segment, chunkPrefix.byteLength);

				const markerOffset =
					chunkPrefix.byteLength + segmentLength;

				payload.set(
					CHUNK_LINK_MARKER,
					markerOffset
				);

				consumed += segmentLength;
			}

			updates.set(chunkId, payload);

			if (consumed >= totalLength && !hasNext) {
				break;
			}
		}

		// Apply the staged payloads and the new chunk ordering.
		for (const [chunkId, payload] of updates) {
			this.pendingChunks.set(chunkId, payload);
			this.chunkCache.set(chunkId, payload);
		}

		this.chunkManager = nextChunkManager;
	}

	/**
	 * Appends string data to the logical end of the FileStream.
	 *
	 * Writes the data into the remaining space of the final chunk or creates
	 * additional chunks when required. Changes are staged in memory and
	 * persisted when {@link flush} is called.
	 *
	 * @param data - The string data to append.
	 * @throws {MarkDbError} If the data cannot be appended.
	 */
	async append(data: string): Promise<void> {
		if (typeof data !== "string") {
			throw MarkDbError.invalidArgument("Data must be a string.");
		}

		const bytes = encoder.encode(data);
		if (bytes.byteLength === 0) return;

		await this.initialize();

		await this.mutex.runExclusive(async () => {
			const managerIds = Array.from(
				{ length: this.chunkManager.length },
				(_, index) => this.chunkManager.get_id_at(index)!
			);
			const previousManager = new ChunkManager(managerIds);
			const previousPendingChunks = new Map<string, Uint8Array>();

			for (const [chunkId, payload] of this.pendingChunks) {
				previousPendingChunks.set(chunkId, payload.slice());
			}

			const previousPendingDeletes = new Set(this.pendingDeletes);
			const previousCacheEntries: [string, Uint8Array][] = [];
			for (const [chunkId, payload] of this.chunkCache.entries()) {
				if (typeof chunkId === "string" && payload !== undefined) {
					previousCacheEntries.push([chunkId, payload.slice()]);
				}
			}

			try {
				let cursor: ChunkIndex;

				if (this.chunkManager.length === 0) {
					const createdId = this.chunkManager.append();
					this.pendingChunks.set(createdId, new Uint8Array(0));
					cursor = { chunkId: createdId, offset: 0 };
				} else {
					const lastId = this.chunkManager.get_id_at(
						this.chunkManager.length - 1
					);

					if (lastId === null) {
						throw MarkDbError.corruptedData("Missing final chunk.");
					}

					if (this.pendingDeletes.has(lastId) && !this.pendingChunks.has(lastId)) {
						throw MarkDbError.corruptedData("Final chunk is pending deletion.");
					}

					const payload = await this.getChunkPayload(lastId);
					if (payload.byteLength > CHUNK_SIZE) {
						throw MarkDbError.corruptedData("Final chunk exceeds its capacity.");
					}

					if (inspectChunkLinkMarker(payload) !== null) {
						throw MarkDbError.corruptedData(
							"Final chunk contains a link marker without a following chunk."
						);
					}

					if (payload.byteLength === CHUNK_SIZE) {
						const createdId = this.chunkManager.append();
						this.pendingChunks.set(createdId, new Uint8Array(0));
						cursor = { chunkId: createdId, offset: 0 };
					} else {
						cursor = { chunkId: lastId, offset: payload.byteLength };
					}
				}

				await this.insertRawBytesLocked(cursor, bytes);
			} catch (error) {
				this.chunkManager = previousManager;
				this.pendingChunks.clear();
				for (const [chunkId, payload] of previousPendingChunks) {
					this.pendingChunks.set(chunkId, payload);
				}
				this.pendingDeletes.clear();
				for (const chunkId of previousPendingDeletes) {
					this.pendingDeletes.add(chunkId);
				}
				this.chunkCache.clear();
				for (const [chunkId, payload] of previousCacheEntries) {
					this.chunkCache.set(chunkId, payload);
				}
				throw error;
			}
		});
	}

	/**
	 * Persists all pending chunk changes using the write-ahead log.
	 *
	 * Records pending chunk creations, updates, and deletions in the WAL
	 * before applying those changes to disk. Once all operations succeed,
	 * the WAL is closed and the pending changes are cleared.
	 *
	 * @throws {MarkDbError} If flushing or persisting the pending changes fails.
	 */
	async flush(): Promise<void> {
		await this.initialize();

		await this.mutex.runExclusive(async () => {
			if (this.pendingChunks.size === 0 && this.pendingDeletes.size === 0) {
				return;
			}

			if (await this.adapter.exists(this.walPath)) {
				await this.recover();
				this.wal = new MarkDbWAL(this.adapter);
			}

			try {
				await this.wal.create(`${this.root}/.wal`, "filestream");
			} catch (error) {
				if (error instanceof MarkDbError) throw error;
				throw MarkDbError.io("Failed to create FileStream WAL.", error);
			}

			try {
				const commitId = this.wal.getCommitId();

				for (const [chunkId, payload] of this.pendingChunks) {
					const path = `${this.chunksPath}/${chunkId}.md`;
					const exists = await this.adapter.exists(path);

					await this.wal.append({
						type: "FILESTREAM_CHUNK",
						action: exists ? "UPDATE" : "CREATE",
						path: chunkId,
						data: encodeBytes(payload)
					});
				}

				for (const chunkId of this.pendingDeletes) {
					if (this.pendingChunks.has(chunkId)) continue;

					await this.wal.append({
						type: "FILESTREAM_CHUNK",
						action: "DELETE",
						path: chunkId,
						data: ""
					});
				}

				for (const [chunkId, payload] of this.pendingChunks) {
					await this.writeChunk(chunkId, payload, commitId);
					this.chunkCache.set(chunkId, payload.slice());
				}

				for (const chunkId of this.pendingDeletes) {
					if (this.pendingChunks.has(chunkId)) continue;

					const path = `${this.chunksPath}/${chunkId}.md`;
					if (await this.adapter.exists(path)) {
						await this.adapter.remove(path);
					}
					this.chunkCache.delete(chunkId);
				}

				await this.wal.close();
				this.pendingChunks.clear();
				this.pendingDeletes.clear();
			} catch (error) {
				if (error instanceof MarkDbError) throw error;
				throw MarkDbError.io("Failed to flush FileStream.", error);
			}
		});
	}

	/**
	 * Recovers FileStream state by replaying pending operations from the WAL.
	 *
	 * Reapplies chunk creations, updates, and deletions in the order they
	 * were recorded. After replaying all operations, rebuilds the
	 * ChunkManager from the recovered physical chunk files.
	 *
	 * The WAL is discarded only after replay and state restoration succeed,
	 * allowing recovery to be retried if an operation fails.
	 *
	 * @throws {MarkDbError} If the WAL is corrupted or recovery fails.
	 */
	private async recover(): Promise<void> {
		let walExists = false;
		try {
			walExists = await this.adapter.exists(this.walPath);
		} catch (error) {
			throw MarkDbError.recoveryFailed("Failed to check for FileStream WAL.", error);
		}

		if (!walExists) return;

		const reader = new MarkDbWALReader(this.adapter);

		try {
			await reader.load(this.walPath);
			const commitId = reader.getHeader().commitId;

			if (!commitId) {
				throw MarkDbError.corruptedData("Missing commit ID in WAL header.");
			}

			const records = await reader.read();

			for (const record of records) {
				if (record.type !== "FILESTREAM_CHUNK") {
					throw MarkDbError.corruptedData("Invalid WAL record type.");
				}

				const chunkId = record.path;
				if (
					!chunkId || chunkId === "." || chunkId === ".." ||
					chunkId.includes("/") || chunkId.includes("\\") || chunkId.includes("\0")
				) {
					throw MarkDbError.corruptedData("Invalid chunk ID in WAL.");
				}

				const path = `${this.chunksPath}/${chunkId}.md`;

				if (record.action === "DELETE") {
					if (await this.adapter.exists(path)) {
						await this.adapter.remove(path);
					}
					this.chunkCache.delete(chunkId);
					continue;
				}

				if (record.action !== "CREATE" && record.action !== "UPDATE") {
					throw MarkDbError.corruptedData("Invalid FileStream WAL action.");
				}

				if (record.action === "UPDATE" && !(await this.adapter.exists(path))) {
					throw MarkDbError.corruptedData(`Missing target chunk for WAL UPDATE: ${chunkId}`);
				}

				const payload = decodeBytes(record.data);
				await this.writeChunk(chunkId, payload, commitId);
				this.chunkCache.set(chunkId, payload.slice());
			}

			const chunkIds = await this.getAllChunksIds(this.chunksPath);
			this.chunkManager = new ChunkManager(chunkIds);

			await reader.discard();
		} catch (error) {
			try {
				await reader.close();
			} catch {
				// Keep the original recovery error and preserve the WAL.
			}

			if (error instanceof MarkDbError) {
				throw error.code === "RECOVERY_FAILED"
					? error
					: MarkDbError.recoveryFailed(error.message, error);
			}

			throw MarkDbError.recoveryFailed("Failed to recover FileStream from WAL.", error);
		}
	}
}
