import type { DataAdapter } from 'obsidian';
import { normalizePath } from 'obsidian';
import { MarkDbError } from './errors';
import { MarkdbVersion } from "./index"


/**
 * Defines the type of mutation recorded in a WAL entry.
 *
 * The action represents what the consumer intends to do with a resource,
 * rather than a low-level filesystem operation. Its exact meaning and
 * handling depend on the consumer that creates and replays the WAL entry.
 *
 * - CREATE: A new resource is being created.
 * - UPDATE: An existing resource is being modified.
 * - DELETE: An existing resource is being removed.
 */
export type WALAction =
    | 'CREATE'
    | 'UPDATE'
    | `DELETE`

/**
* Represents a single operation recorded in the Write-Ahead Log (WAL).
*
* Each record stores the information required to identify and describe an
* operation performed by a WAL consumer. The record is generic, allowing
* different consumers to define their own resource types and operation
* handling during recovery.
*
* @property time - Unix timestamp in milliseconds indicating when the operation was recorded.
* @property type - Consumer-defined resource category, used to identify the kind of resource involved.
* @property action - CRUD operation performed on the resource.
* @property path - Identifier or path used to locate the target resource.
* @property data - Data associated with the operation, used when processing or recovering it.
*/
export interface WALRecord {
    time: number;
    type: string;
    action: WALAction;
    path: string;
    data: string;
}

/**
 * Defines the contract for a Write-Ahead Log (WAL) implementation.
 *
 * Provides methods to initialize a log, append operation records before
 * changes are applied, and close the log when it is no longer needed.
 * The interface is independent of the operations being recorded, allowing
 * different consumers to use the same WAL implementation.
 *
 * @remarks
 * Implementations are not necessarily thread-safe. Consumers are responsible
 * for synchronizing concurrent operations on the same WAL instance.
 */
export interface WAL {
    create(path: string, name: string): Promise<void>;
    append(record: Omit<WALRecord, 'time'>): Promise<void>;
    close(): Promise<void>;
}

/**
 * Generates the header for a WAL file.
 *
 * The header stores the WAL format version, the associated commit identifier,
 * and the timestamp indicating when the WAL was created. This information
 * helps identify the log and determine which format should be used to read it.
 *
 * @param version - Version of the WAL file format.
 * @param commitId - Identifier associated with the commit.
 * @param time - Timestamp indicating when the WAL was created.
 */
function headerGenerator(version: string, commitId: string, time: string) {
    return `MARKDB-WAL: ${version} | ${commitId} | ${time}\n`;
}

/**
 * Encodes special characters in text to make it safe for WAL storage.
 *
 * Escapes backslashes, field delimiters, and line breaks so that stored
 * records can be reliably separated and parsed without corrupting their
 * original content.
 *
 * @param data - Text to encode.
 * @returns Encoded text safe for WAL serialization.
 */
function encodeText(data: string): string {
    return data
        .replace(/\\/g, '\\\\')
        .replace(/\|/g, '\\p')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r');
}

/**
 * Decodes text previously encoded by {@link encodeText}.
 *
 * Restores escaped backslashes, field delimiters, and line breaks to their
 * original characters.
 *
 * @param data - Encoded text to decode.
 * @returns The original decoded text.
 */
function decodeText(data: string): string {
    return data.replace(/\\([\\pnr])/g, (_, char) => {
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
 * Provides the MarkDB implementation of the Write-Ahead Log (WAL).
 *
 * Responsible for managing the lifecycle and persistence of WAL files using
 * Obsidian's DataAdapter. It creates and initializes WAL files, appends
 * operation records in the defined WAL format, and handles WAL cleanup.
 *
 * Each record stores information about an operation performed by a WAL
 * consumer, including its resource type, action, target path, and associated
 * data. Consumers can use these records to recover operations after an
 * interrupted or failed process.
 *
 * When closing the WAL, the implementation attempts to move the WAL file
 * to Obsidian's system trash. If this operation fails, it falls back to
 * permanently deleting the file.
 *
 * The interpretation and recovery of recorded operations are left to
 * the respective consumers.
 */
export class MarkDbWAL implements WAL {
    private filePath?: string;
    private closed = true;

    constructor(private readonly adapter: DataAdapter) { }

    /**
     * Creates and opens a new WAL file at the specified directory.
     *
     * Generates a unique commit ID and creation timestamp for the WAL header.
     * The file is initialized with the current WAL format version before the
     * instance is marked as open.
     *
     * @param path - Directory where the WAL file will be created.
     * @param name - Name of the WAL file, without the `.wal` extension.
     * @throws {MarkDbError} If the path or name is invalid, the WAL is already
     * open, or a file with the same name already exists.
     */
    async create(path: string, name: string): Promise<void> {
        const filePath = await this.validatePath(path, name);
        const commitId = crypto.randomUUID();
        const timestamp = Date.now().toString();

        const header = headerGenerator(
            MarkdbVersion,
            commitId,
            timestamp
        );

        await this.adapter.write(filePath, header);
        this.filePath = filePath;
        this.closed = false;
    }

    /**
     * Appends an operation record to the active WAL file.
     *
     * Generates a timestamp for the record, serializes it into the WAL format,
     * and appends it to the file.
     *
     * @param record - Operation record to append, excluding the timestamp.
     * @throws {MarkDbError} If the WAL is not open or an I/O error occurs.
     */
    async append(record: Omit<WALRecord, 'time'>): Promise<void> {
        if (this.closed || !this.filePath) {
            throw MarkDbError.invalidState('WAL is not open.');
        }

        const entry: WALRecord = { ...record, time: Date.now() };
        const serialized = this.formatWAL(entry);

        try {
            await this.adapter.append(this.filePath, serialized);
        } catch (error) {
            throw MarkDbError.io('Failed to append to WAL.', error);
        }
    }

    /**
     * Closes the active WAL and removes its file from the active storage location.
     *
     * Attempts to move the WAL file to Obsidian's system trash. If the operation
     * returns false, it falls back to permanently deleting the file. If the WAL
     * is already closed or no active file exists, the method does nothing.
     *
     * @returns A promise that resolves when the WAL cleanup is complete.
     */
    async close(): Promise<void> {
        if (this.closed || !this.filePath) {
            return;
        }

        const trashed = await this.adapter.trashSystem(this.filePath);
        if (!trashed) {
            await this.adapter.remove(this.filePath);
        }

        this.closed = true;
        this.filePath = undefined;
    }

    /**
     * Serializes a WAL record into a pipe-delimited string.
     *
     * Encodes each field to escape special characters and prevent conflicts
     * with the WAL field delimiter. The encoded fields are then joined into
     * a single string for storage.
     *
     * @param entry - WAL record to serialize.
     * @returns A serialized WAL record ready to be appended to the WAL file.
     */
    private formatWAL(entry: WALRecord): string {
        return [
            entry.time,
            entry.type,
            entry.action,
            entry.path,
            entry.data
        ].map(value => encodeText(String(value)))
            .join(' | ') + '\n';
    }

    /**
     * Validates the WAL name and directory path, checks the instance state,
     * and prepares the target directory if it does not exist.
     *
     * @param path - Directory where the WAL file will be stored.
     * @param name - Name of the WAL file, without the `.wal` extension.
     * @returns The normalized full path of the WAL file.
     * @throws {MarkDbError} If the name or path is invalid, the WAL is already
     * open, or a WAL file with the same name already exists.
     */
    private async validatePath(path: string, name: string): Promise<string> {

        if (!name || name.includes('/') || name.includes('\\')) {
            throw MarkDbError.invalidArgument('Invalid WAL name.');
        }
        if (!path || path.includes('..')) {
            throw MarkDbError.invalidArgument('Invalid WAL path.');
        }
        if (!this.closed) {
            throw MarkDbError.invalidState('WAL is already open.');
        }

        const directory = path.replace(/\/+$/, '');
        const filePath = `${directory}/${name}.wal`;

        if (await this.adapter.exists(filePath)) {
            throw MarkDbError.alreadyExists(`WAL already exists: ${filePath}`);
        }

        if (!(await this.adapter.exists(directory))) {
            await this.adapter.mkdir(directory);
        }

        return normalizePath(filePath);
    }
}
