# New ADR Decisions on FileStream

This document contains additional decisions made during FileStream development. It also supersedes older ADR decisions where they conflict with the updated decisions documented here. Outdated decisions should be removed or replaced accordingly.

---

### 1. UTF-8 Characters Across Physical File Boundaries

When writing multiple bytes to a continuous stream, we will not attempt to keep UTF-8 characters within a single physical file.

A multi-byte UTF-8 character may span across two physical files. For example, a 4-byte emoji may have its first 2 bytes at the end of one file and the remaining 2 bytes at the beginning of the next file.

This decision avoids unnecessary restrictions on physical file boundaries and supports byte-oriented operations.

### 2. UTF-8 Reading and Decoding

Never decode UTF-8 bytes independently from physical files.

Physical file contents must first be read as bytes. If a UTF-8 character spans multiple files, the required bytes must be assembled before decoding.

UTF-8 validation and decoding should happen only after the complete required byte sequence is available. This prevents incomplete multi-byte characters from being incorrectly treated as corrupted data.

### 3. Local Positions and Global Offsets

FileStream will support two types of positions through the existing `StreamPosition` type:

```ts
export type StreamPosition = number | ChunkIndex;
```

Both position types are supported, but they serve different purposes.

**Local position (`ChunkIndex`)**

A local position identifies a physical chunk and a byte offset within that chunk.

```ts
{
    chunkId: "chunk-id",
    offset: 120
}
```

Local positions are the preferred addressing method for applications and indexes.

They directly identify the physical file and byte location without requiring global offset calculations.

**Global position (`number`)**

A global position represents a numeric byte offset in the logical stream.

FileStream will continue supporting numeric positions for convenience and internal operations.

When a numeric position is supplied, FileStream must resolve it into the appropriate physical chunk and local offset using the current chunk metadata.

### 4. Local Positions Are the Preferred Addressing Method

Applications and indexes should store `ChunkIndex` positions instead of global numeric offsets.

Local positions are tied to chunk identity rather than the chunk's position in the overall sequence.

Inserting another chunk before an existing chunk does not invalidate its local position, provided the original chunk ID and its internal content remain unchanged.

**FileStream is responsible for maintaining the validity of local positions.**

If an operation splits, merges, redistributes, or otherwise changes chunk contents, FileStream must handle the necessary position adjustments and index updates internally.

Applications and users of FileStream should not need to know about physical chunk restructuring or manually update their stored positions.

The public addressing interface should remain stable even when FileStream changes its internal chunk organization.

### 5. Global Offset Resolution and Cached Positions

Global offsets remain supported, but their resolution must use the current chunk metadata.

A previously resolved global offset-to-local-position mapping may become stale when relevant chunk layout or continuation metadata changes.

Therefore, FileStream must not blindly reuse cached global offset resolutions after changes that could affect the mapping.

When necessary, the global offset must be resolved again using the current metadata.

A numeric global offset itself is not necessarily stale; its mapping to a physical chunk and local offset is what may become stale.

### 6. Chunk Continuation and Logical Data Length

Physical chunks may contain unused or reserved space.

We will not shift all existing data merely to fill unused space when additional data needs to be written.

Instead, FileStream can create another physical chunk and mark the appropriate chunk as continuing into it.

Chunk metadata will eventually track:

- Which physical chunk continues into another chunk.
- How many meaningful data bytes a chunk contains.
- Whether reading should continue into the next chunk or stop.

This allows FileStream to distinguish meaningful data from unused space within a physical chunk.

The exact metadata representation and data structure can be finalized during implementation.

### 7. Fixed-Size Logical Chunk Addressing

The current addressing model uses fixed-size logical chunk slots.

Global numeric offsets can therefore use the chunk's logical index and its local offset:

```ts
globalOffset = chunkIndex * CHUNK_SIZE + localOffset;
```

This calculation remains valid under the fixed-size logical addressing model.

However, the existence of unused space and continuation metadata means that the logical address space and the amount of meaningful readable data must not be treated as interchangeable.

Continuation-aware reading must respect the chunk metadata rather than assuming that every physical chunk contains a completely filled payload.

### 8. Local and Global Position Responsibilities

The responsibilities of the two position types are:

- `ChunkIndex`: Preferred for persistent references, application indexes, and direct physical addressing.
- `number`: Supported for convenient logical stream addressing.
- Chunk metadata: Responsible for describing meaningful data length and continuation relationships.
- FileStream: Responsible for resolving either position type into the correct physical location.

Applications should prefer local positions when they need stable references to physical chunk contents.

Global positions may be used when convenient, but callers must account for changes that can affect their resolution.

### 9. Future Metadata Improvements

The current implementation does not need a complete global-offset mapping system based on continuation metadata immediately.

A future improvement may extend the chunk index or introduce another data structure that tracks each chunk's meaningful byte length and continuation relationship.

This could allow FileStream to resolve global offsets more accurately across chunks with unused space.

This improvement is deferred until it is needed. The current fixed-size logical addressing model and support for both position types remain in place.

---

**Summary of the addressing decision:** FileStream supports both numeric global offsets and local `ChunkIndex` positions. Local positions are preferred for persistent references, while global offsets remain a supported convenience. Chunk identity, local offsets, and continuation metadata determine the physical location and reading behavior.
