import type { WAL, WALReader, WALRecord, WALHeader } from "./wal";
import type { DataAdapter } from "obsidian";
import { MarkDbWALReader, MarkDbWAL } from "./wal";
import { ChunkManager } from "./chunkManager";
import { MarkDbError } from "./errors";
import { AsyncMutex } from "@/utils";
import { MarkdbVersion } from ".";

const CHUNK_HEADER = "CHUNK_HEADER";
const INDEX_HEADER = "INDEX_HEADER";
const encoder = new TextEncoder();


type FileStreamName = typeof CHUNK_HEADER | typeof INDEX_HEADER;

interface FileStreamHeader {
    name: FileStreamName;
    version: string;
    fileSize: number;
    commitID: string;
}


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

export class FileStream {
    private readonly indexPath: string;
    private readonly chunksPath: string;
    private readonly mutex = new AsyncMutex();
    private indexs: ChunkManager;

    constructor() {
        const chunksId = this.getAllChunksIds();
        this.indexs = ChunkManager(chunksId);
    }

    getAllChunksIds(): string[] {

    }
}
