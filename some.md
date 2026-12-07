# FileStream

## Purpose

FileStream is the storage coordination layer of MarkDB. It provides a continuous logical byte-addressable interface over a collection of ordered Markdown chunk files.

It is responsible for managing how data is read from and written to those chunks, how logical positions map to physical storage, and how changes to the storage are safely persisted and recovered.

FileStream does not treat each chunk as an independent document. Together, the chunks represent one logical storage space. FileStream hides the physical chunk layout from its callers and provides a consistent interface for accessing that storage.

## Storage Model

FileStream manages a directory with the following structure:

- `index.md` — stores the index metadata used to resolve logical positions.
- `chunks/` — contains the physical Markdown chunk files.
- `.wal/filestream.wal` — stores the write-ahead log used for persistence and recovery.

### Logical chunks

The logical storage space is divided into fixed-size slots. Each physical chunk corresponds to one slot in this logical space.

A chunk's position in the logical sequence determines its global byte range. Its physical payload does not need to occupy the entire logical slot.

Unused space inside an existing chunk slot is part of the logical storage space. It is not EOF. It must not be treated as the end of the stream merely because the physical payload does not currently contain data at that position.

For example, if a chunk has a logical slot covering offsets `0–100`, but its current payload only occupies offsets `0–10`, the remaining logical space still belongs to that chunk's slot. A read in that region must follow the logical storage rules; it must not be mistaken for EOF.

There is only one logical EOF: the end of the final chunk in the ordered chunk sequence. EOF is determined from the complete logical chunk layout, not from the payload length of an individual chunk.

## Responsibilities

### 1. Logical position management

FileStream translates between global logical byte offsets and chunk-relative positions.

It must support addressing data using either:

- A global logical byte offset.
- A chunk ID and a local byte offset.

Position resolution must use the current logical chunk ordering and index metadata.

All offsets and lengths are measured in UTF-8 bytes, never JavaScript string characters.

### 2. Reading

FileStream reads data from the logical storage space, not just from an individual physical file.

A read may span multiple chunks. FileStream must:

1. Resolve the requested logical position.
2. Determine the available logical range, including the final EOF.
3. Identify the physical chunks covering that range.
4. Read the required bytes from those chunks.
5. Combine the bytes into one continuous byte sequence.
6. Decode the combined sequence as UTF-8.

A read must not stop simply because it reaches the end of one physical chunk. It must continue into the next chunk when the logical range requires it.

Unused space inside an existing chunk slot is not EOF. The logical storage rules determine how that space is represented when read.

UTF-8 decoding must be strict. A read that splits a multi-byte UTF-8 character must be rejected rather than silently returning corrupted or replacement characters.

### 3. Writing and mutations

FileStream coordinates modifications to the logical storage space.

It is responsible for translating logical mutations into the necessary physical chunk operations while keeping the logical layout consistent.

Mutations must respect UTF-8 byte boundaries. They must not silently split, corrupt, or replace a UTF-8 character.

Input strings must be valid UTF-8 text. Invalid JavaScript strings containing unpaired UTF-16 surrogates must be rejected before encoding.

FileStream must preserve the existing valid storage state when a publication operation fails. A failed update must not leave the index pointing to incomplete or invalid storage.

### 4. Chunk coordination

FileStream uses ChunkManager to manage the ordering and positioning of physical chunks.

It relies on ChunkManager for chunk-order operations instead of implementing a separate chunk-ordering system.

FileStream coordinates the required chunk operations according to the logical byte range being accessed or modified.

### 5. Index coordination

FileStream uses IndexManager to manage persisted logical index metadata.

The index describes where logical entries or positions are located within the chunk storage.

FileStream must use IndexManager's public interface instead of directly modifying its internal index state or duplicating its persistence logic.

IndexManager owns its own mutex and is responsible for protecting its internal state.

### 6. Persistence and recovery

FileStream uses the write-ahead log to support safe persistence and recovery.

It coordinates the order of storage mutations and their publication so that an interrupted operation does not cause the previously valid storage state to be lost.

Recovery is part of restoring a consistent FileStream state. FileStream coordinates recovery with the WAL, chunk storage, and index management.

The physical Markdown data remains ordinary UTF-8 text. The WAL must also respect the UTF-8-only storage contract. Base64 or binary encoding must not be introduced as a substitute for the human-readable storage format.

## Collaborator Responsibilities

FileStream coordinates the storage system. It should not duplicate the internal responsibilities of its collaborators.

- **ChunkManager:** Maintains the logical ordering and management of chunk IDs.
- **IndexManager:** Manages index metadata, index lookup, and index persistence. It owns its own mutex.
- **MarkDbWAL:** Handles write-ahead log operations and the information needed for recovery.
- **DataAdapter:** Provides the underlying physical file operations.

FileStream brings these components together to implement the logical storage interface.

## Concurrency

A FileStream instance manages one storage directory and its operations are coordinated through its mutex.

All operations that depend on a consistent view of FileStream's logical layout must be protected against concurrent FileStream mutations.

Only public entry-point methods should acquire the FileStream mutex. Private internal methods must not acquire it again when called from an operation that already holds it.

The same mutex must never be acquired recursively.

IndexManager has its own mutex. Its locking must be respected independently; FileStream must not assume that its mutex also protects IndexManager's internal state.

## Design Invariants

The following rules define the intended behavior of FileStream:

1. The logical storage space is made up of ordered, fixed-size chunk slots.
2. A physical chunk's payload length is not the same thing as its logical slot size.
3. Unused space inside an existing chunk slot is not EOF.
4. EOF exists only at the end of the final chunk in the logical sequence.
5. Reads and mutations operate on UTF-8 byte offsets, not JavaScript string indices.
6. Operations spanning chunks must work across physical chunk boundaries.
7. UTF-8 data must never be silently corrupted or replaced.
8. Stored text remains plain, human-readable UTF-8.
9. FileStream coordinates its collaborators instead of duplicating their responsibilities.
10. Failed publication must not destroy the previously valid storage state.
11. FileStream operations must respect the mutex and concurrency boundaries of their collaborators.

## What FileStream Is Not

FileStream is not:

- A conventional contiguous file where physical payload length directly determines EOF.
- A collection of independent Markdown documents.
- A database query engine or record parser.
- A replacement for ChunkManager, IndexManager, or the WAL.
- A binary storage layer.
- A place for callers to manipulate physical chunk files or internal index state directly.

Its purpose is to provide a reliable logical storage interface over the physical chunk-based storage system.
