import { generateKeyBetween } from "fractional-indexing";
import { MarkDbError } from "./errors";

/**
 * Represents a chunk in the linked list.
 *
 * Each node stores its own ID and a pointer to the next chunk.
 * Previous nodes are tracked separately through ChunkManager.positions.
 */
interface ChunkNode {
    id: string;
    next: ChunkNode | null;
}

/**
 * Manages the logical ordering of chunks using fractional indexing
 * and a singly linked list.
 *
 * Each chunk ID is mapped to its predecessor node in `positions`.
 * This allows the manager to locate a chunk in O(1) average time
 * without storing a previous pointer in every node.
 *
 * Fractional indexing is used to generate IDs that preserve
 * lexicographical ordering when inserting chunks between existing IDs.
 *
 * The linked list maintains the in-memory ordering, while the
 * fractional IDs provide persistent ordering across restarts.
 */
export class ChunkManager {

    private positions = new Map<string, ChunkNode | null>();
    private head: ChunkNode | null = null;

    /**
     * Creates a ChunkManager from an existing collection of chunk IDs.
     *
     * IDs are sorted lexicographically before constructing the linked list
     * to restore their logical ordering.
     *
     * @param ids Existing chunk IDs to initialize the manager with.
     * @throws {Error} If duplicate chunk IDs are provided.
     */
    constructor(ids: string[] = []) {
        const sorted_ids = [...ids].sort((a, b) =>
            a < b ? -1 : a > b ? 1 : 0
        );

        let previous: ChunkNode | null = null;

        for (const id of sorted_ids) {
            if (this.positions.has(id)) {
                throw MarkDbError.corruptedData(`Duplicate chunk ID: ${id}`);
            }

            const node: ChunkNode = { id, next: null };
            if (previous) { previous.next = node }
            else { this.head = node }

            this.positions.set(id, previous);
            previous = node;
        }
    }

    /**
    * Gets the total number of chunks currently managed by this manager.
    * @returns The total number of chunks in the linked list.
    * @complexity O(1)
    */
    get length(): number {
        return this.positions.size;
    }

    /**
     * Retrieves the node associated with a chunk ID.
     *
     * The positions map stores the predecessor rather than the node itself.
     * The actual node is obtained through the predecessor's next pointer,
     * or through the head reference when the requested node is the head.
     *
     * @param id ID of the chunk to retrieve.
     * @returns The requested chunk node.
     * @throws {Error} If the chunk does not exist or the list is inconsistent.
     * @private
     */
    private get_node(id: string): ChunkNode {
        if (!this.positions.has(id)) {
            throw MarkDbError.notFound(`Chunk not found: ${id}`);
        }

        const previous = this.positions.get(id);
        const node = previous ? previous.next : this.head;

        if (!node) {
            throw MarkDbError.corruptedData(`Invalid chunk structure: ${id}`);
        }

        return node;
    }

    /**
     * Inserts a new chunk immediately after the specified chunk.
     *
     * A new fractional ID is generated between the specified chunk ID
     * and its current successor. The linked list and predecessor map
     * are then updated to reflect the insertion.
     *
     * @param id ID of the chunk after which the new chunk should be inserted.
     * @returns The generated ID of the new chunk.
     * @throws {Error} If the specified chunk does not exist.
     */
    appendAfter(id: string): string {
        const node = this.get_node(id);
        const next = node.next;

        const new_id = generateKeyBetween(id, next?.id ?? null);
        const new_node: ChunkNode = { id: new_id, next };

        node.next = new_node;
        this.positions.set(new_id, node);

        if (next) {
            this.positions.set(next.id, new_node);
        }

        return new_id;
    }

    /**
     * Appends a chunk to the logical end of the stream.
     *
     * This is also the entry point for creating the first chunk, which has no
     * predecessor for `appendAfter()` to target.
     */
    append(): string {
        let tail = this.head;
        if (!tail) {
            const id = generateKeyBetween(null, null);
            this.head = { id, next: null };
            this.positions.set(id, null);
            return id;
        }

        while (tail.next) tail = tail.next;
        return this.appendAfter(tail.id);
    }

    /**
     * Inserts a new chunk immediately before the specified chunk.
     *
     * A new fractional ID is generated between the current predecessor's
     * ID and the specified chunk ID. The linked list and predecessor map
     * are then updated to reflect the insertion.
     *
     * If the specified chunk is the head, the head reference is updated.
     *
     * @param id ID of the chunk before which the new chunk should be inserted.
     * @returns The generated ID of the new chunk.
     * @throws {Error} If the specified chunk does not exist.
     */
    append_before(id: string): string {
        const node = this.get_node(id);
        const previous = this.positions.get(id) ?? null;

        const new_id = generateKeyBetween(previous?.id ?? null, id);
        const new_node: ChunkNode = { id: new_id, next: node };

        if (previous) { previous.next = new_node }
        else { this.head = new_node }

        this.positions.set(new_id, previous);
        this.positions.set(id, new_node);
        return new_id;
    }

    /**
     * Retrieves the ID of the chunk immediately following the specified chunk.
     *
     * @param id ID of the chunk whose successor should be retrieved.
     * @returns The next chunk ID, or null if the specified chunk is the tail.
     * @throws {Error} If the specified chunk does not exist.
     */
    get_next_id(id: string): string | null {
        return this.get_node(id).next?.id ?? null;
    }

    /**
     * Retrieves the chunk ID at the specified logical position.
     *
     * Currently uses sequential traversal of the linked list, resulting
     * in O(n) time complexity.
     *
     * This implementation is intentionally kept simple for now.
     * Future improvements may introduce a more efficient data structure
     * to achieve O(1) positional lookup.
     *
     * @param index - Zero-based logical position of the chunk.
     * @returns The chunk ID at the specified position, or null if the
     *          index is invalid or out of bounds.
     */
    get_id_at(index: number): string | null {
        if (!Number.isSafeInteger(index) || index < 0) {
            return null;
        }

        let current = this.head;

        for (let i = 0; i < index && current; i++) {
            current = current.next;
        }

        return current?.id ?? null;
    }

    /**
     * Retrieves the logical index of a chunk by its ID.
     *
     * Currently uses sequential traversal of the linked list, resulting
     * in O(n) time complexity.
     *
     * @param id - ID of the chunk to locate.
     * @returns The zero-based logical index of the chunk, or null if
     *          the chunk does not exist.
     *
     * @remarks
     * Future improvements may introduce an optimized indexing structure
     * to achieve O(1) lookup time without requiring sequential traversal.
     */
    get_index_by_id(id: string): number | null {
        if (!id || !this.positions.has(id)) {
            return null;
        }

        let curr = this.head;
        let index = 0;

        while (curr) {
            if (curr.id === id) {
                return index;
            }

            curr = curr.next;
            index += 1;
        }

        return null;
    }
}
