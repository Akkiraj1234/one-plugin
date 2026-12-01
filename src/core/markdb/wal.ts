import type { DataAdapter } from 'obsidian';
import { MarkDbError } from './errors';


export interface WAL {
    create(path: string, name: string): Promise<void>;
    append(data: string): Promise<void>;
    close(): Promise<void>;
}

/**
 * Generates the WAL file header.
 *
 * @param version - WAL format version.
 * @param commitId - Identifier associated with the transaction.
 * @param time - WAL creation timestamp.
 */
function headerGenrator(version: String, commitId: String, time: String) {
    return `MARKDB-WAL: ${version} | ${commitId} | ${time}\n`;
}

export class MarkDbWAL implements WAL {
    private filePath?: string;
    private closed = true;
    private error?: MarkDbError;

    constructor(private readonly adapter: DataAdapter) { }

    /**
     * Creates and opens a new WAL file at the specified directory.
     * Generates a unique commit ID and creation timestamp, which are
     * stored in the WAL header along with the format version.
     * The file is initialized before the instance is marked as open.
     *
     * @param path - Directory where the WAL file will be created.
     * @param name - Name of the WAL file, without the `.wal` extension.
     * @throws {MarkDbError} If validation fails or file creation fails.
     */
    async create(path: string, name: string): Promise<void> {
        const filePath = await this.validatePath(path, name);
        const commitId = crypto.randomUUID();
        const timestamp = Date.now().toString();
        const header = headerGenrator('v1', commitId, timestamp);
        await this.adapter.write(filePath, header);

        this.filePath = filePath;
        this.closed = false;
    }

    async append(data: string): Promise<void> {

    }

    async close(): Promise<void> {

    }

    /**
     * Validates the WAL name and directory path, checks the instance state,
     * and prepares the target directory if it does not exist.
     *
     * @param path - Directory where the WAL file will be stored.
     * @param name - Name of the WAL file, without the `.wal` extension.
     * @returns A tuple containing the normalized directory path and full WAL file path.
     * @throws {MarkDbError} If the name or path is invalid, the WAL is already open,
     * or a WAL file with the same name already exists.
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

        return filePath;
    }
}
