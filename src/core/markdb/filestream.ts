import type { DataAdapter } from 'obsidian';
import { AsyncMutex } from '@/utils';
import { MarkDbError } from './errors';

const CHUNK_HEADER = 'MARKDB-CHUNK | v1\n';
const INDEX_HEADER = 'FILESTREAM-INDEX | v1';
const MAX_FILE_SIZE = 65_536;
const encoder = new TextEncoder();

interface Chunk {
	id: string;
	offset: number;
	size: number;
	path: string;
}

interface StreamIndex {
	revision: number;
	totalSize: number;
	chunks: Chunk[];
}

const byteLength = (value: string): number => encoder.encode(value).byteLength;

function escapeField(value: string): string {
	return value.replaceAll('\\', '\\\\').replaceAll('|', '\\|').replaceAll('\n', '\\n');
}

function unescapeField(value: string): string {
	let result = '';
	for (let index = 0; index < value.length; index += 1) {
		if (value[index] === '\\' && index + 1 < value.length) {
			index += 1;
			result += value[index] === 'n' ? '\n' : value[index];
		} else result += value[index];
	}
	return result;
}

function fields(line: string): string[] {
	const values: string[] = [];
	let field = '';
	let escaped = false;
	for (const character of line) {
		if (escaped) {
			field += `\\${character}`;
			escaped = false;
		} else if (character === '\\') escaped = true;
		else if (character === '|') {
			values.push(unescapeField(field.trim()));
			field = '';
		} else field += character;
	}
	if (escaped) throw new MarkDbError('Invalid FileStream index escape sequence.');
	values.push(unescapeField(field.trim()));
	return values;
}

function wrap(language: string, contents: string): string {
	return ['```' + language, contents, '```'].join('\n');
}

function unwrap(language: string, value: string): string {
	const prefix = `\`\`\`${language}\n`;
	const suffix = '\n```';
	if (!value.startsWith(prefix) || !value.endsWith(suffix)) {
		throw new MarkDbError(`Invalid ${language} storage wrapper.`);
	}
	return value.slice(prefix.length, -suffix.length);
}

function splitAtUtf8Boundaries(value: string, capacity: number): string[] {
	const chunks: string[] = [];
	let chunk = '';
	let size = 0;
	for (const character of value) {
		const characterSize = byteLength(character);
		if (characterSize > capacity) throw new MarkDbError('A character exceeds the FileStream chunk capacity.');
		if (size + characterSize > capacity && chunk) {
			chunks.push(chunk);
			chunk = '';
			size = 0;
		}
		chunk += character;
		size += characterSize;
	}
	if (chunk) chunks.push(chunk);
	return chunks;
}

/** Markdown-backed logical UTF-8 stream. Physical layout is private to MarkDB. */
export class FileStream {
	private readonly indexPath: string;
	private readonly chunksPath: string;
	private readonly mutex = new AsyncMutex();
	private index: StreamIndex = { revision: 0, totalSize: 0, chunks: [] };
	private loaded = false;
	private readonly wal: WAL,

	constructor(private readonly adapter: DataAdapter, private readonly root: string) {
		this.indexPath = `${root}/index.md`;
		this.chunksPath = `${root}/chunks`;
	}

	async read(start = 0, length?: number): Promise<string> {
		await this.load();
		if (!Number.isSafeInteger(start) || start < 0 || (length !== undefined && (!Number.isSafeInteger(length) || length < 0))) {
			throw new MarkDbError('FileStream ranges must use non-negative safe integers.');
		}
		const end = Math.min(this.index.totalSize, length === undefined ? this.index.totalSize : start + length);
		if (start >= end) return '';
		let result = '';
		for (const chunk of this.index.chunks) {
			const chunkEnd = chunk.offset + chunk.size;
			if (chunkEnd <= start || chunk.offset >= end) continue;
			const payload = await this.readChunk(chunk);
			let position = chunk.offset;
			for (const character of payload) {
				const characterEnd = position + byteLength(character);
				if (characterEnd > start && position < end) result += character;
				position = characterEnd;
			}
		}
		return result;
	}

	async write(value: string): Promise<void> {
		await this.replace(0, await this.size(), value);
	}

	async replace(start: number, length: number, value: string): Promise<void> {
		await this.mutex.runExclusive(async () => {
			await this.load();
			const current = await this.read();
			const before = this.sliceAtBytes(current, 0, start);
			const after = this.sliceAtBytes(current, start + length);
			await this.publish(`${before}${value}${after}`);
		});
	}

	async insert(offset: number, value: string): Promise<void> {
		await this.replace(offset, 0, value);
	}

	async delete(offset: number, length: number): Promise<void> {
		await this.replace(offset, length, '');
	}

	async size(): Promise<number> {
		await this.load();
		return this.index.totalSize;
	}

	async revision(): Promise<number> {
		await this.load();
		return this.index.revision;
	}

	private sliceAtBytes(value: string, start: number, end?: number): string {
		if (!Number.isSafeInteger(start) || start < 0 || (end !== undefined && (!Number.isSafeInteger(end) || end < start))) throw new MarkDbError('Invalid logical stream range.');
		let position = 0;
		let result = '';
		for (const character of value) {
			const next = position + byteLength(character);
			if (next > start && (end === undefined || position < end)) result += character;
			position = next;
		}
		return result;
	}

	private async load(): Promise<void> {
		if (this.loaded) return;
		if (!(await this.adapter.exists(this.indexPath))) {
			this.loaded = true;
			return;
		}
		this.index = this.parseIndex(unwrap('mkdb-index', await this.adapter.read(this.indexPath)));
		this.loaded = true;
	}

	private parseIndex(value: string): StreamIndex {
		const lines = value.split('\n');
		if (lines.shift() !== INDEX_HEADER) throw new MarkDbError('Unsupported FileStream index version.');
		let totalSize: number | undefined;
		let revision = 0;
		const chunks: Chunk[] = [];
		for (const line of lines) {
			if (!line) continue;
			const [kind, ...values] = fields(line);
			if (kind === 'TOTAL_SIZE' && values.length === 1) totalSize = Number(values[0]);
			else if (kind === 'REVISION' && values.length === 1) revision = Number(values[0]);
			else if (kind === 'CHUNK' && values.length === 4) chunks.push({ id: values[0]!, offset: Number(values[1]), size: Number(values[2]), path: values[3]! });
			else throw new MarkDbError('Invalid FileStream index record.');
		}
		if (totalSize === undefined || !Number.isSafeInteger(totalSize) || totalSize < 0 || !Number.isSafeInteger(revision) || revision < 0) throw new MarkDbError('Invalid FileStream index metadata.');
		let expected = 0;
		const ids = new Set<string>();
		for (const chunk of chunks) {
			if (!chunk.id || ids.has(chunk.id) || !Number.isSafeInteger(chunk.size) || chunk.size <= 0 || chunk.offset !== expected || !chunk.path) throw new MarkDbError('Invalid FileStream chunk index.');
			ids.add(chunk.id);
			expected += chunk.size;
		}
		if (expected !== totalSize) throw new MarkDbError('FileStream index size does not match its chunks.');
		return { totalSize, revision, chunks };
	}

	private async readChunk(chunk: Chunk): Promise<string> {
		if (!(await this.adapter.exists(`${this.root}/${chunk.path}`))) throw new MarkDbError(`Missing FileStream chunk: ${chunk.path}`);
		const payload = unwrap('mkdb', await this.adapter.read(`${this.root}/${chunk.path}`));
		if (!payload.startsWith(CHUNK_HEADER)) throw new MarkDbError(`Invalid FileStream chunk: ${chunk.path}`);
		const value = payload.slice(CHUNK_HEADER.length);
		if (byteLength(value) !== chunk.size) throw new MarkDbError(`Unexpected FileStream chunk size: ${chunk.path}`);
		return value;
	}

	private async publish(value: string): Promise<void> {
		const capacity = MAX_FILE_SIZE - byteLength(wrap('mkdb', CHUNK_HEADER));
		const payloads = splitAtUtf8Boundaries(value, capacity);
		await this.ensureDirectory(this.root);
		await this.ensureDirectory(this.chunksPath);
		const reusable = new Map<string, Chunk>();
		for (const chunk of this.index.chunks) reusable.set(await this.readChunk(chunk), chunk);
		let nextId = Math.max(0, ...this.index.chunks.map((chunk) => Number(chunk.id) || 0));
		let offset = 0;
		const chunks: Chunk[] = [];
		for (const payload of payloads) {
			const existing = reusable.get(payload);
			if (existing && !chunks.some((chunk) => chunk.id === existing.id)) {
				chunks.push({ ...existing, offset });
			} else {
				const id = String(++nextId).padStart(6, '0');
				const path = `chunks/${id}.md`;
				await this.adapter.write(`${this.root}/${path}`, wrap('mkdb', `${CHUNK_HEADER}${payload}`));
				chunks.push({ id, offset, size: byteLength(payload), path });
			}
			offset += byteLength(payload);
		}
		const next = { revision: this.index.revision + 1, totalSize: offset, chunks };
		await this.adapter.write(this.indexPath, wrap('mkdb-index', this.serializeIndex(next)));
		for (const chunk of this.index.chunks) {
			if (!chunks.some((nextChunk) => nextChunk.id === chunk.id)) await this.adapter.remove(`${this.root}/${chunk.path}`);
		}
		this.index = next;
	}

	private serializeIndex(index: StreamIndex): string {
		return [INDEX_HEADER, `REVISION | ${index.revision}`, `TOTAL_SIZE | ${index.totalSize}`, ...index.chunks.map((chunk) => `CHUNK | ${escapeField(chunk.id)} | ${chunk.offset} | ${chunk.size} | ${escapeField(chunk.path)}`)].join('\n');
	}

	private async ensureDirectory(path: string): Promise<void> {
		if (!(await this.adapter.exists(path))) await this.adapter.mkdir(path);
	}
}



// async read(offset: number, length: number): Promise<string> {

//     if (!Number.isSafeInteger(offset) || offset < 0) {
//         throw MarkDbError.invalidArgument(
//             "Offset must be a non-negative safe integer."
//         );
//     }

//     if (!Number.isSafeInteger(length) || length < 0) {
//         throw MarkDbError.invalidArgument(
//             "Length must be a non-negative safe integer."
//         );
//     }

//     return this.mutex.runExclusive(async () => {

//         if (length === 0) {
//             return "";
//         }

//         const chunkIndex = Math.floor(offset / CHUNK_CAPACITY);
//         let localOffset = offset % CHUNK_CAPACITY;

//         let currentChunk = this.chunkManager.get_id_at(chunkIndex);

//         // No chunk at this logical position means normal EOF.
//         if (currentChunk === null) {
//             return "";
//         }

//         let remaining = length;
//         const result: string[] = [];

//         while (remaining > 0 && currentChunk !== null) {

//             const payload = await this.readChunk(currentChunk);

//             let position = 0;
//             let taken = 0;
//             const part: string[] = [];

//             // Iterate by Unicode code point.
//             for (const character of payload) {

//                 if (
//                     position >= localOffset &&
//                     taken < remaining
//                 ) {
//                     part.push(character);
//                     taken++;
//                 }

//                 position++;
//             }

//             // Every chunk must occupy its complete logical slot.
//             if (position !== CHUNK_CAPACITY) {
//                 throw MarkDbError.corruptedData(
//                     `Chunk ${currentChunk} has an invalid logical capacity.`
//                 );
//             }

//             result.push(part.join(""));

//             remaining -= taken;
//             localOffset = 0;

//             if (remaining > 0) {
//                 currentChunk = this.chunkManager.get_next_id(currentChunk);
//             }
//         }

//         return result.join("");
//     });
// }