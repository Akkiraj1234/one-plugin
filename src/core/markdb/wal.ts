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
 * Represents the metadata header of a Write-Ahead Log (WAL).
 *
 * The header stores information about the WAL file itself, allowing readers
 * to identify its format version, distinguish individual log instances,
 * and determine when the log was created.
 *
 * @property version - WAL format version used to identify the structure and encoding of the log.
 * @property commitId - Unique identifier assigned to the WAL instance.
 * @property time - Unix timestamp in milliseconds indicating when the WAL was created.
 */
export interface WALHeader {
    version: string;
    commitId: string;
    time: number;
}

/**
 * Defines the contract for reading and managing an existing
 * Write-Ahead Log (WAL).
 *
 * Provides methods to load a WAL file, read its operation records,
 * access its metadata, and manage its lifecycle.
 *
 * @remarks
 * Implementations are not necessarily thread-safe. Consumers are responsible
 * for synchronizing concurrent operations on the same reader instance.
 */
export interface WALReader {
    load(filepath: string): Promise<void>;
    read(): Promise<WALRecord[]>;
    close(): Promise<void>;
    discard(): Promise<void>;
    getHeader(): WALHeader;
}

/**
 * Defines the contract for a Write-Ahead Log (WAL) implementation.
 *
 * Provides methods to create a log, append operation records before
 * changes are applied, obtain a reader for inspecting the log, and
 * close the log when it is no longer needed.
 *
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
    get(): Promise<WALReader>;
    close(): Promise<void>;
}

/**
 * Generates the serialized WAL header line.
 *
 * Formats the WAL metadata into a single line containing the format version,
 * commit ID, and creation timestamp, separated by the WAL field delimiter.
 *
 * @param header - Metadata header of the WAL.
 * @returns The serialized WAL header, terminated with a newline character.
 */
function headerGenerator(header: WALHeader): string {
    const { version, commitId, time } = header;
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
 * Validates and normalizes a WAL directory path and file name.
 *
 * Uses Obsidian's path utility to ensure a consistent path format and
 * constructs the full WAL file path.
 *
 * @param path - Directory where the WAL file will be stored.
 * @param name - Name of the WAL file, without the `.wal` extension.
 * @returns An object containing the normalized directory path and full WAL file path.
 * @throws {MarkDbError} If the directory path or file name is invalid.
 */
function normalizedPath(path: string, name: string): { directory: string; filePath: string } {
    if (!name || name.includes('/') || name.includes('\\')) {
        throw MarkDbError.invalidArgument('Invalid WAL name.');
    }

    if (!path || !path.trim()) {
        throw MarkDbError.invalidArgument('Invalid WAL path.');
    }

    const directory = normalizePath(path.trim());

    if (
        directory.startsWith('/') ||
        directory === '..' ||
        directory.startsWith('../')
    ) {
        throw MarkDbError.invalidArgument('Invalid WAL path.');
    }

    const filePath = normalizePath(`${directory}/${name}.wal`);
    return { directory, filePath };
}


/**
 * Provides the MarkDB implementation of a Write-Ahead Log (WAL) reader.
 *
 * Responsible for accessing existing WAL files through Obsidian's
 * DataAdapter, validating WAL metadata, parsing operation records,
 * and managing the reader's lifecycle.
 *
 * The reader handles the structural validation and deserialization
 * of WAL data. The interpretation and recovery of recorded operations
 * are left to the respective consumers.
 */
export class MarkDbWALReader implements WALReader {
    private filePath?: string;
    private header?: WALHeader;
    private closed = true;

    constructor(private readonly adapter: DataAdapter) { }

    /**
     * Loads an existing WAL file and prepares the reader for access.
     *
     * Validates the supplied filepath, checks that the file exists,
     * and reads its contents to extract and validate the WAL header.
     * The reader is marked as open only after the header is successfully
     * parsed.
     *
     * @param filepath - Path to the existing WAL file.
     * @throws {MarkDbError} If the reader is already open, the filepath
     * is invalid, the file does not exist, or an I/O operation fails.
     */
    async load(filepath: string): Promise<void> {
        if (!this.closed) {
            throw MarkDbError.invalidState('WAL reader is already open.');
        }

        if (!filepath || !filepath.trim()) {
            throw MarkDbError.invalidArgument('Invalid WAL filepath.');
        }

        const filePath = normalizePath(filepath.trim());

        if (
            filePath.startsWith('/') ||
            filePath === '..' ||
            filePath.startsWith('../')
        ) {
            throw MarkDbError.invalidArgument('Invalid WAL filepath.');
        }

        try {
            if (!(await this.adapter.exists(filePath))) {
                throw MarkDbError.invalidArgument(`WAL file does not exist: ${filePath}`);
            }

            const content = await this.adapter.read(filePath);
            this.header = this.parseHeader(content.split('\n')[0] ?? '');
        } catch (error) {
            if (error instanceof MarkDbError) throw error;
            throw MarkDbError.io('Failed to load WAL file.', error);
        }

        this.filePath = filePath;
        this.closed = false;
    }

    /**
     * Reads and parses all operation records from the loaded WAL file.
     *
     * Reads the current file contents, verifies that its header matches
     * the metadata obtained during loading, and parses the remaining
     * lines into structured WAL records.
     *
     * Each record is validated independently. If a record is malformed,
     * reading fails with an error identifying its line number.
     *
     * @returns An array containing all parsed WAL records in their
     * original order.
     * @throws {MarkDbError} If the reader is not open, the file cannot
     * be read, the header is invalid, or any record is malformed.
     */
    async read(): Promise<WALRecord[]> {
        if (this.closed || !this.filePath || !this.header) {
            throw MarkDbError.invalidState('WAL reader is not open.');
        }

        let content: string;

        try {
            content = await this.adapter.read(this.filePath);
        } catch (error) {
            throw MarkDbError.io('Failed to read WAL.', error);
        }

        const lines = content.split('\n');
        const expectedHeader = headerGenerator(this.header).slice(0, -1);

        if (lines[0] !== expectedHeader) {
            throw MarkDbError.corruptedData('Invalid WAL header.');
        }

        const records = lines.slice(1);

        if (records[records.length - 1] === '') {
            records.pop();
        }

        return records.map((line, index) => {
            try {
                return this.formatRead(line);
            } catch {
                throw MarkDbError.corruptedData(
                    `Invalid WAL record at line ${index + 2}.`
                );
            }
        });
    }

    /**
     * Closes the WAL reader and releases its active state.
     *
     * Clears the loaded filepath and header metadata, allowing the reader
     * instance to be reused with another WAL file.
     *
     * This operation only closes the reader; it does not modify or remove
     * the WAL file from storage.
     */
    async close(): Promise<void> {
        this.filePath = undefined;
        this.header = undefined;
        this.closed = true;
    }

    /**
     * Discards the loaded WAL file and closes the reader.
     *
     * Attempts to move the WAL file to Obsidian's system trash first.
     * If the system trash operation returns false, it falls back to
     * Obsidian's local trash.
     *
     * The reader's state is cleared only after the file has been
     * successfully moved to trash.
     *
     * @throws {MarkDbError} If the reader is not open or the file
     * cannot be moved to trash.
     */
    async discard(): Promise<void> {
        if (this.closed || !this.filePath) {
            throw MarkDbError.invalidState('WAL reader is not open.');
        }

        try {
            const trashed = await this.adapter.trashSystem(this.filePath);
            if (!trashed) await this.adapter.trashLocal(this.filePath);
        } catch (error) {
            throw MarkDbError.io('Failed to discard WAL.', error);
        }

        this.filePath = undefined;
        this.header = undefined;
        this.closed = true;
    }

    /**
     * Returns the metadata header of the currently loaded WAL file.
     *
     * Provides a copy of the header containing the WAL format version,
     * commit ID, and creation timestamp. Returning a copy prevents
     * external modifications to the reader's internal metadata.
     *
     * @returns A copy of the loaded WAL header.
     * @throws {MarkDbError} If the reader is not open or no header
     * is currently loaded.
     */
    getHeader(): WALHeader {
        if (this.closed || !this.header) {
            throw MarkDbError.invalidState('WAL reader is not open.');
        }

        return { ...this.header };
    }

    /**
     * Deserializes and validates a single WAL operation record.
     *
     * Splits the serialized line into its five fields, decodes escaped
     * characters, and validates the timestamp, record type, action,
     * resource path, and associated data.
     *
     * The action must be one of the supported WAL operations:
     * CREATE, UPDATE, or DELETE.
     *
     * @param line - Serialized WAL record read from the WAL file.
     * @returns A validated WAL record with its original field values.
     * @throws {MarkDbError} If the record has an invalid structure,
     * unsupported action, or invalid field values.
     */
    private formatRead(line: string): WALRecord {
        const fields = line.split(' | ').map(decodeText);

        if (fields.length !== 5) {
            throw MarkDbError.corruptedData('Invalid WAL record.');
        }

        const [time, type, action, path, data] = fields;

        if (
            !time ||
            !type ||
            !path ||
            data === undefined ||
            (action !== 'CREATE' && action !== 'UPDATE' && action !== 'DELETE') ||
            !/^\d+$/.test(time)
        ) {
            throw MarkDbError.corruptedData('Invalid WAL record fields.');
        }

        const timestamp = Number(time);

        if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
            throw MarkDbError.corruptedData('Invalid WAL record timestamp.');
        }

        const record: WALRecord = {
            time: timestamp,
            type,
            action,
            path,
            data
        };

        return record;
    }

    /**
     * Deserializes and validates the header of a WAL file.
     *
     * Extracts the format version, commit ID, and creation timestamp
     * from the serialized header line. Ensures the header follows the
     * expected WAL format and uses the supported MarkDB version.
     *
     * @param line - First line of the WAL file containing its header.
     * @returns The validated WAL header metadata.
     * @throws {MarkDbError} If the header is malformed, uses an
     * unsupported version, or contains invalid metadata.
     */
    private parseHeader(line: string): WALHeader {
        if (!line.startsWith('MARKDB-WAL: ')) {
            throw MarkDbError.corruptedData('Invalid WAL header.');
        }

        const fields = line.slice('MARKDB-WAL: '.length).split(' | ');

        if (fields.length !== 3) {
            throw MarkDbError.corruptedData('Invalid WAL header.');
        }

        const [version, commitId, time] = fields;

        if (
            !version ||
            !commitId ||
            !time ||
            version !== MarkdbVersion ||
            !/^\d+$/.test(time)
        ) {
            throw MarkDbError.corruptedData('Invalid WAL header.');
        }

        const timestamp = Number(time);

        if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
            throw MarkDbError.corruptedData('Invalid WAL header.');
        }

        return { version, commitId, time: timestamp };
    }
}

/**
 * Provides the MarkDB implementation of the Write-Ahead Log (WAL).
 *
 * Responsible for managing the lifecycle and persistence of WAL files using
 * Obsidian's DataAdapter. It creates and initializes WAL files, appends
 * operation records in the defined WAL format, and handleas WAL cleanup.
 *
 * Each record stores information about an operation performed by a WAL
 * consumer, including its resource type, action, target path, and associated
 * data. Consumers can use these records to recover operations after an
 * interrupted or failed process.
 *
 * When closing the WAL, the implementation attempts to move the WAL file
 * to Obsidian's system trash. If the operation returns false, it falls back
 * to moving the file to Obsidian's local trash.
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
        if (!this.closed) {
            throw MarkDbError.invalidState('WAL is already open.');
        }

        const filePath = await this.validatePath(path, name);
        const commitId = crypto.randomUUID();
        const timestamp = Date.now();

        const header = headerGenerator({
            version: MarkdbVersion,
            commitId: commitId,
            time: timestamp
        });

        try {
            await this.adapter.write(filePath, header);
        } catch (error) {
            throw MarkDbError.io('Failed to create WAL file.', error);
        }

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
     * Creates and returns a reader for the currently active WAL file.
     *
     * Initializes a new reader instance using the same DataAdapter as the writer,
     * loads the active WAL file, and returns the reader once loading is complete.
     *
     * @returns A promise that resolves to a loaded WAL reader.
     * @throws {MarkDbError} If the WAL is not open or the reader fails to load the file.
     */
    async get(): Promise<WALReader> {
        if (this.closed || !this.filePath) {
            throw MarkDbError.invalidState("WAL is not open");
        }

        const reader = new MarkDbWALReader(this.adapter);
        await reader.load(this.filePath);
        return reader;
    }

    /**
     * Closes the active WAL and moves its file to trash.
     *
     * Attempts to move the WAL file to Obsidian's system trash first.
     * If the operation returns false, it falls back to Obsidian's local trash.
     * The instance is marked as closed only after the cleanup succeeds.
     * If the WAL is already closed or no active file exists, the method does nothing.
     *
     * @returns A promise that resolves when the WAL cleanup is complete.
     * @throws {MarkDbError} If both trash operations fail.
     */
    async close(): Promise<void> {
        if (this.closed || !this.filePath) {
            return;
        }

        try {
            const trashed = await this.adapter.trashSystem(this.filePath);
            if (!trashed) await this.adapter.trashLocal(this.filePath);

        } catch (error) {
            throw MarkDbError.io('Failed to move WAL to trash.', error);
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
     * Validates the WAL name and directory path, checks whether the target
     * file already exists, and prepares the target directory if necessary.
     *
     * @param path - Directory where the WAL file will be stored.
     * @param name - Name of the WAL file, without the `.wal` extension.
     * @returns The normalized full path of the WAL file.
     * @throws {MarkDbError} If the name or path is invalid, the WAL file
     * already exists, or directory creation fails.
     */
    private async validatePath(path: string, name: string): Promise<string> {
        const { directory, filePath } = normalizedPath(path, name);

        if (await this.adapter.exists(filePath)) {
            throw MarkDbError.alreadyExists(`WAL already exists: ${filePath}`);
        }

        if (!(await this.adapter.exists(directory))) {
            try {
                await this.adapter.mkdir(directory);
            } catch (error) {
                throw MarkDbError.io('Failed to create WAL directory.', error);
            }
        }
        return filePath;
    }
}
