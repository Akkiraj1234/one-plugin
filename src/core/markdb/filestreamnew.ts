import type { WAL, WALReader, WALRecord, WALHeader } from "./wal";
import type { DataAdapter } from "obsidian";
import { MarkDbWALReader, MarkDbWAL } from "./wal";
import { ChunkManager } from "./chunkManager";
import { Vault } from "obsidian";
import { MarkDbError } from "./errors";
import { AsyncMutex } from "@/utils";
import { MarkDB, MarkdbVersion } from ".";
import { date } from "zod";

const CHUNK_HEADER = "CHUNK_HEADER";
const INDEX_HEADER = "INDEX_HEADER";
const MAX_FILE_SIZE = 65_536;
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


function verifyHeader() {

}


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

    async read(offset: number, length: number): Promise<string[]> {
        const { chunk, chunk_offset } = this.get_fileID_by_offset(offset);
        const result: string[] = []

        let curr = chunk;
        let remainlenght = length;
        let startoffset = chunk_offset;

        while (remainlenght <= 0) {
            const data = await this.adapter.read(
                // not adapter.join function??
                `${this.chunksPath}/${curr}.md`
            )

            const header = parse_header(data.split("/n", 1)[0] ?? "");

            result.push(
                data.slice(
                    startoffset,
                    remainlenght % MAX_FILE_SIZE
                )
            )

            startoffset = 0;
            remainlenght = remainlenght - remainlenght % MAX_FILE_SIZE;

            if (remainlenght) {
                const next = this.chunkManager.get_next_id(curr);
                if (next == null) {
                    throw MarkDbError.corruptedData("lenght excted")
                }
                curr = next;
            }
        }
        return date;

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

    private get_fileID_by_offset(offset: number): { chunk: string; chunk_offset: number } {
        const idx = Math.floor(offset / MAX_FILE_SIZE);
        const chunk_offset = offset % MAX_FILE_SIZE;
        const chunk = this.chunkManager.get_id_at(idx);

        if (chunk === null) {
            throw MarkDbError.notFound(`no chunk found at the offset ${offset}`);
        }

        return { chunk, chunk_offset };
    }
}
