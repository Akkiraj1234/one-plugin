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
