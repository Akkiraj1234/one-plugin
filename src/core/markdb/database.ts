
import { AsyncMutex } from '@/utils';
import { FileStream } from './filestream';
import { MarkDbError } from './errors';

export type DatabaseType = 'text';
type ChangeListener = () => void;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * In-memory handle for a text database.
 *
 * All positions and lengths are measured in UTF-8 bytes.
 */
export class MarkDbDatabase {
    private readonly listeners = new Set<ChangeListener>();
    private readonly mutex = new AsyncMutex();
    private dirty = false;
    private pending?: string;

    constructor(
        readonly name: string,
        readonly type: DatabaseType,
        private readonly stream: FileStream,
        private readonly save: (database: MarkDbDatabase) => Promise<void>,
        private readonly scheduleSave: () => void,
    ) { }

    async read(start = 0, length?: number): Promise<string> {
        const pending = this.pending;

        if (pending === undefined) {
            return this.stream.read(start, length);
        }

        return this.slice(
            pending,
            start,
            length === undefined ? undefined : start + length,
        );
    }

    async write(value: string): Promise<void> {
        this.assertText(value);
        await this.mutate(() => value);
    }

    async replace(start: number, length: number, value: string): Promise<void> {
        this.assertText(value);

        await this.mutate((current) => {
            const prefix = this.slice(current, 0, start);
            const suffix = this.slice(current, start + length);

            return prefix + value + suffix;
        });
    }

    async insert(offset: number, value: string): Promise<void> {
        await this.replace(offset, 0, value);
    }

    async delete(offset: number, length: number): Promise<void> {
        await this.replace(offset, length, '');
    }

    onChange(listener: ChangeListener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    async flush(): Promise<void> {
        await this.save(this);
    }

    async persistValue(value: string): Promise<void> {
        await this.stream.write(value);
    }

    get isDirty(): boolean {
        return this.dirty;
    }

    get pendingValue(): string | undefined {
        return this.pending;
    }

    /**
     * Clears the pending value only if the value that was persisted
     * is still the current pending value.
     */
    markSaved(persistedValue: string): void {
        if (this.pending !== persistedValue) return;

        this.pending = undefined;
        this.dirty = false;
    }

    private async mutate(
        updater: (current: string) => string | Promise<string>,
    ): Promise<void> {
        await this.mutex.runExclusive(async () => {
            const current = this.pending ?? await this.stream.read();
            const next = await updater(current);

            this.assertText(next);

            this.pending = next;
            this.dirty = true;

            this.scheduleSave();
        });

        for (const listener of this.listeners) {
            listener();
        }
    }

    private slice(value: string, start: number, end?: number): string {
        if (
            !Number.isSafeInteger(start) ||
            start < 0 ||
            (end !== undefined &&
                (!Number.isSafeInteger(end) || end < start))
        ) {
            throw MarkDbError.invalidArgument('Invalid logical stream range.');
        }

        const bytes = encoder.encode(value);
        const rangeEnd = end ?? bytes.byteLength;

        if (start > bytes.byteLength || rangeEnd > bytes.byteLength) {
            throw MarkDbError.invalidArgument(
                'Logical stream range exceeds database content.',
            );
        }

        try {
            return decoder.decode(bytes.subarray(start, rangeEnd));
        } catch {
            throw MarkDbError.invalidArgument(
                'Logical stream range splits a UTF-8 character.',
            );
        }
    }

    private assertText(value: unknown): asserts value is string {
        if (typeof value !== 'string') {
            throw MarkDbError.invalidArgument(
                'Database content must be a string.',
            );
        }
    }
}
