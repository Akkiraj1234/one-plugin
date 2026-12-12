import { MarkDbError } from "./errors";
import { normalizePath } from "obsidian";

/**
 * Identifies the type of physical file represented by a MarkDB header.
 *
 * These names are stored in the header and distinguish chunk, index,
 * and WAL files during parsing and validation.
 */
export const HEADER_NAMES = {
    CHUNK: "CHUNK_HEADER",
    INDEX: "FILESTREAM-INDEX",
    WAL: "MARKDB-WAL",
} as const;

export type HeaderName = typeof HEADER_NAMES[
    keyof typeof HEADER_NAMES
];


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
 * Represents the header metadata stored at the beginning of a MarkDB
 * physical file.
 *
 * FileHeader provides a shared format for chunk, index, and WAL files,
 * including header creation, parsing, validation, and serialization.
 *
 * The serialized format is:
 *
 * ```text
 * <name> | <version> | <fileSize> | <commitID>\n
 * <name> | <version> | <commitID>\n
 * ```
 *
 * The `fileSize` field represents the total physical file size in bytes,
 * including the header and its payload.
 *
 * Index and WAL headers omit `fileSize`; chunk headers include it.
 * Instances are immutable and must be created through {@link create}
 * or {@link parse}.
 */
export class FileHeader {

    /**
     * Creates an immutable FileHeader instance.
     *
     * @param name - Physical file type.
     * @param version - MarkDB format version.
        * @param fileSize - Total physical file size in bytes, including the header, or undefined for index and WAL headers.
     * @param commitID - Identifier of the WAL commit associated with this file.
     */
    private constructor(
        readonly name: HeaderName,
        readonly version: string,
        readonly fileSize: number | undefined,
        readonly commitID: string,
    ) { }

    /**
     * Creates a FileHeader from individual metadata values.
     * Validates the supplied values before constructing the header.
     *
     * @param name - Physical file type.
     * @param version - MarkDB format version.
    * @param fileSize - Total physical file size in bytes for chunk headers.
     * @param commitID - Identifier of the associated WAL commit.
     * @returns A validated FileHeader instance.
    * @throws {MarkDbError} INVALID_ARGUMENT if required values are missing,
    * or a supplied physical file size is not a non-negative safe integer.
     */
    static create(
        name: HeaderName,
        version: string,
        commitID: string,
        fileSize?: number,
    ): FileHeader {
        if (
            !version ||
            !commitID ||
            (fileSize !== undefined && (!Number.isSafeInteger(fileSize) || fileSize < 0)) ||
            (name === HEADER_NAMES.CHUNK && fileSize === undefined) ||
            (name !== HEADER_NAMES.CHUNK && fileSize !== undefined)
        ) {
            throw MarkDbError.invalidArgument("Invalid file header values.");
        }

        return new FileHeader(name, version, fileSize, commitID);
    }

    /**
     * Parses a serialized header into a FileHeader instance.
     *
     * Extracts the file type, format version, physical file size, and
     * commit ID from the pipe-delimited header representation.
     *
     * @param rawHeader - Serialized physical file header.
     * @returns A parsed FileHeader instance.
     * @throws {MarkDbError} CORRUPTED_DATA if the header has an invalid
     * field count, missing fields, unsupported file type, or invalid file size.
     */
    static parse(rawHeader: string): FileHeader {
        const text = rawHeader.trim();
        const fields = text.split("|").map(field => field.trim());
        if (fields.length !== 3 && fields.length !== 4) {
            throw MarkDbError.corruptedData("Corrupted header: invalid field count.");
        }

        const [name, version, thirdField, fourthField] = fields;

        if (!name || !version || !thirdField || (fields.length === 4 && !fourthField)) {
            throw MarkDbError.corruptedData("Corrupted header: missing fields.");
        }

        if (
            name !== HEADER_NAMES.CHUNK &&
            name !== HEADER_NAMES.INDEX &&
            name !== HEADER_NAMES.WAL
        ) {
            throw MarkDbError.corruptedData("Corrupted header: invalid file type.");
        }

        if (name !== HEADER_NAMES.CHUNK) {
            if (fields.length !== 3) {
                throw MarkDbError.corruptedData("Corrupted header: invalid field count.");
            }
            return new FileHeader(name, version, undefined, thirdField);
        }

        if (fields.length !== 4) {
            throw MarkDbError.corruptedData("Corrupted header: missing physical file size.");
        }

        const fileSize = Number(thirdField);
        if (!Number.isSafeInteger(fileSize) || fileSize < 0) {
            throw MarkDbError.corruptedData("Corrupted header: invalid file size.");
        }

        return new FileHeader(name, version, fileSize, fourthField!);
    }

    /**
     * Validates this header against the expected file metadata.
     *
     * Checks the physical file type and format version. Optionally verifies
     * that the recorded file size matches the actual physical file size.
     *
     * @param name - Expected physical file type.
     * @param version - Expected MarkDB format version.
     * @param physicalFileSize - Actual physical file size in bytes, if available.
     * @throws {MarkDbError} CORRUPTED_DATA if the file type or physical size
     * does not match the expected values.
     * @throws {MarkDbError} UNSUPPORTED if the header uses an unsupported version.
     */
    validate(name: HeaderName, version: string, physicalFileSize?: number): void {
        if (this.name !== name) {
            throw MarkDbError.corruptedData(`Invalid file type: expected ${name}.`);
        }

        if (this.version !== version) {
            throw MarkDbError.unsupported(`Unsupported file version: ${this.version}`);
        }

        if (this.name !== HEADER_NAMES.CHUNK) {
            if (physicalFileSize !== undefined) {
                throw MarkDbError.invalidArgument("This header does not contain a physical file size.");
            }
            return;
        }

        if (physicalFileSize === undefined || this.fileSize !== physicalFileSize) {
            throw MarkDbError.corruptedData("Incorrect physical file size recorded in header.");
        }
    }

    /**
     * Serializes this header into its pipe-delimited representation.
     *
     * The returned string is terminated with a newline character so that
     * the physical payload can immediately follow it.
     *
     * @returns Serialized header string.
     */
    serialize(): string {
        if (this.fileSize === undefined) {
            return `${this.name} | ${this.version} | ${this.commitID}\n`;
        }

        return `${this.name} | ${this.version} | ${this.fileSize} | ${this.commitID}\n`;
    }
}
/**
 * Normalizes and validates a relative directory path within MarkDB storage.
 *
 * Trims surrounding whitespace and applies Obsidian's path normalization.
 * Absolute paths and paths that resolve to or begin with a parent-directory
 * traversal are rejected.
 *
 * @param path - Relative directory path within MarkDB storage.
 * @returns The validated and normalized directory path.
 * @throws {MarkDbError} INVALID_ARGUMENT if the path is empty or attempts
 * to reference a location outside the storage directory.
 */
export function normalizeStorageDirectory(path: string): string {
    if (!path || !path.trim()) {
        throw MarkDbError.invalidArgument("Invalid storage directory.");
    }

    const directory = normalizePath(path.trim());

    if (
        directory.startsWith("/") ||
        directory === ".." ||
        directory.startsWith("../")
    ) {
        throw MarkDbError.invalidArgument("Invalid storage directory.");
    }

    return directory;
}

/**
 * Constructs a WAL file path inside a validated storage directory.
 *
 * The WAL filename must be a single path segment. Path separators are
 * rejected to prevent the filename from referencing another directory.
 * The `.wal` extension is appended automatically.
 *
 * @param directory - Relative directory where the WAL file will be stored.
 * @param name - WAL filename without the `.wal` extension.
 * @returns The normalized directory and complete WAL file path.
 * @throws {MarkDbError} INVALID_ARGUMENT if the filename is empty or
 * contains a path separator.
 * @throws {MarkDbError} INVALID_ARGUMENT if the directory is invalid.
 */
export function createWALFilePath(directory: string, name: string): { directory: string; filePath: string } {
    if (!name || name.includes("/") || name.includes("\\")) {
        throw MarkDbError.invalidArgument("Invalid WAL name.");
    }

    let normalizedDirectory: string;
    try {
        normalizedDirectory = normalizeStorageDirectory(directory);
    } catch (error) {
        if (error instanceof MarkDbError && error.code === "INVALID_ARGUMENT") {
            throw MarkDbError.invalidArgument("Invalid WAL path.");
        }
        throw error;
    }

    const filePath = normalizePath(`${normalizedDirectory}/${name}.wal`);

    return {
        directory: normalizedDirectory,
        filePath,
    };
}

/**
 * Escapes special characters in text to make it safe for delimiter-based
 * serialization.
 *
 * The following characters are escaped:
 * - `\` becomes `\\`
 * - `|` becomes `\p`
 * - Line feed (`\n`) becomes `\n`
 * - Carriage return (`\r`) becomes `\r`
 *
 * Escaping backslashes first ensures that existing escape sequences
 * are preserved correctly.
 *
 * @param data - Text to encode.
 * @returns Encoded text with special characters escaped.
 */
export function encodeText(data: string): string {
    return data
        .replace(/\\/g, '\\\\')
        .replace(/\|/g, '\\p')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r');
}

/**
 * Decodes text previously encoded using {@link encodeText}.
 *
 * Restores escaped backslashes, delimiters, and line breaks to their
 * original characters.
 *
 * @param data - Encoded text to decode.
 * @returns The original decoded text.
 */
export function decodeText(data: string): string {
    return data.replace(/\\([\\pnr])/g, (_match: string, char: string): string => {
        switch (char) {
            case '\\': return '\\';
            case 'p': return '|';
            case 'n': return '\n';
            case 'r': return '\r';
            default: return char;
        }
    });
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
export function utf8SequenceLength(b: number): number {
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
export function isUtf8ContinuationByte(byte: number): boolean {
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
export function validateUtf8SequencePrefix(bytes: Uint8Array, start: number, availableLength: number): void {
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
export function inspectUtf8Range(bytes: Uint8Array): IncompleteUtf8Sequence | null {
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

            const partial = bytes.slice(offset);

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
export function getUtf8ByteLengthForCodePoints(bytes: Uint8Array, count: number): number {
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
