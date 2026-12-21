# FileStream Architecture: Chunk-Based Storage

This document records the current FileStream decisions. It supersedes earlier
FileStream decisions where they conflict with this document. Unspecified
implementation details remain open until they are defined by the
implementation.

## 1. Logical and Physical Storage

FileStream exposes one logical, byte-oriented stream backed by multiple
fixed-size physical files. A physical file always has the same size,
regardless of how much application data it contains. It may contain:

- application bytes, including `0x00`;
- unused or reserved space; and
- one chunk link marker.

Unused space and byte values must not be interpreted as invalid data, missing
data, or end of stream. FileStream reads, writes, shifts, and maintains byte
positions; it does not infer the meaning of application data from its values.

### Logical chunks and offsets

The current logical address space uses fixed-size chunk slots:

```ts
globalOffset = chunkIndex * CHUNK_SIZE + localOffset;
```

This formula remains valid for logical addressing, but it does not describe
the complete physical reading path. Resolving a numeric offset must use
current chunk metadata. Physical file size, unused space, and physical links
must not be confused with logical chunk capacity or stream content.

### Physical and virtual EOF

- **Physical EOF** is the end of one physical file. Reaching it does not imply
  that the logical stream has ended.
- **Virtual EOF** is the end of the logical FileStream stream. It is determined
  by stream addressing and storage metadata, never by zero bytes, unused space,
  or a physical file boundary.

## 2. Stream Positions

FileStream supports the existing position type:

```ts
export type StreamPosition = number | ChunkIndex;
```

### Local positions

A `ChunkIndex` identifies a physical chunk and a byte offset within it:

```ts
{
    chunkId: "chunk-id",
    offset: 120
}
```

Local positions are preferred for application indexes and persistent
references. They identify a chunk directly and do not depend on its current
order. Inserting a chunk before it does not invalidate the position if the
original chunk and its contents remain unchanged.

If an operation splits, merges, redistributes, or otherwise changes chunk
contents, FileStream is responsible for preserving local-position validity and
updating affected indexes. Callers must not manage physical restructuring.

### Global positions

A numeric position is a global byte offset in the logical stream. It remains
supported for convenience and internal operations. FileStream must resolve it
to a chunk and local offset using current metadata.

The numeric offset itself is not stale when the chunk layout changes, but a
previously cached mapping from that offset to a local position may be. Such a
mapping must be recalculated whenever chunk layout or link metadata could have
changed.

## 3. UTF-8 Boundaries

FileStream is byte-oriented and does not keep UTF-8 characters inside one
physical file. A multi-byte character may span files.

Physical files must therefore be read as bytes and assembled before UTF-8
validation or decoding. An incomplete character at a physical boundary is not
corruption and must not be decoded independently. The existing `continues`
concept remains reserved for an incomplete UTF-8 sequence during reading; it
must not be used as the name of a storage-control marker.

## 4. Chunk Link Markers

A **chunk link marker** is a reserved sequence inside a physical file. It tells
FileStream that logical reading must continue in the next physical file
provided by `ChunkManager`.

The current marker is:

```ts
const CHUNK_LINK_MARKER = new Uint8Array([0xef, 0xb7, 0x90, 0x63]);
```

These four bytes are the reserved UTF-8 sequence `EF B7 90 63`. The marker is storage-control data, not application data.

The current implementation keeps the serialized header separate from the payload. The payload may use the full 65,536-byte `CHUNK_SIZE`; the header is additional physical bytes. A future change may include the serialized header size in payload capacity and make the combined header and payload exactly 65,536 bytes, but that is deferred and not implemented here.

The marker:

- represents a physical storage transition, not EOF;
- is not application data and must not be passed to UTF-8 decoding;
- may appear before the physical file is full; and
- does not make surrounding unused space invalid or meaningful as EOF.

`ChunkManager` owns chunk identity and ordering and supplies the next chunk.
The marker identifies where traversal changes files; it does not independently
store or manage the ordering.

The current design supports one marker per physical file. Multiple markers may
be considered later, but their compatibility and behavior are not part of this
contract.

The marker's exact capacity handling beyond its known four-byte size remains
deferred. Marker space is not external or free when calculating available
capacity.

Conceptually, a partially used file may link to another file:

```text
Physical file A: [data] [unused space] [chunk link marker]
                                                   |
                                                   v
Physical file B: [more data] [unused space]
```

## 5. Reading and Linking

When reading reaches a chunk link marker, FileStream must move to the next
physical chunk supplied by `ChunkManager`. Unused space is not automatically
skipped merely because it is unused; the marker determines when reading
transitions to the next physical file. FileStream must not stop merely because
it reached physical EOF. The logical stream may continue through several
physical files without any of them being full.

FileStream must maintain or use the metadata needed to identify linked files
and resolve their relationships. Global offsets use the fixed-size logical
chunk-addressing model; chunk link markers determine physical reading
transitions; and `ChunkManager` provides the next physical chunk. Complete
global-offset resolution across non-sequential physical traversal is deferred.
More accurate mapping and future metadata optimizations may be added later.

## 6. Shift and Insertion

When inserting data at an existing position, a shift operates locally on the
affected physical file. It may create a new fixed-size physical file for
overflow instead of shifting every later physical file. This describes the
shift operation, not every write operation: an ordinary overwrite replaces
bytes without shifting or preserving following data, while an insertion shift
preserves the affected data and handles overflow.

For example, assume three 100-byte files contain 100 bytes of existing data
each. Inserting 30 bytes at offset 20 in file A causes overflow and should,
conceptually:

1. Read the affected data from file A.
2. Insert the new bytes and preserve the remaining order.
3. Write the portion that fits in file A.
4. Put overflow or shifted data in a new file.
5. Place or move the chunk link marker where reading must transition.
6. Leave the existing later files unchanged.

```text
Before: A [100 bytes] -> B [100 bytes] -> C [100 bytes]
After:  A [data + insertion] -> D [overflow] -> B -> C
```

Here, D is the newly created overflow file. The exact byte distribution depends
on file capacity and marker size. The marker must move as needed so it remains
at the transition point. `ChunkManager` changes the order from `A -> B -> C`
to `A -> D -> B -> C`, while FileStream moves bytes and places the marker.
FileStream must not maintain a second ordering system or shift the contents of
the existing files B and C.

## 7. Responsibilities and Deferred Decisions

- **FileStream:** Reads and writes bytes, resolves positions, handles UTF-8
  boundaries, shifts local data, creates overflow files, recognizes chunk link
  markers, and maintains position validity.
- **ChunkManager:** Maintains chunk identity and ordering, inserts chunks, and
  supplies the next chunk during traversal.
- **Chunk link marker:** Indicates the transition from the current physical
  file to the next file supplied by `ChunkManager`.

The following decisions remain deferred:

- supporting multiple chunk link markers in one physical file;
- exact marker-capacity handling beyond the known four-byte marker;
- complete global-offset mapping across physical links; and
- future metadata optimizations.

## 8. Physical Traversal and Logical Read Progress

FileStream distinguishes between physical byte traversal and logical read progress.

- **Physical traversal** tracks the current physical chunk and local byte offset.
- **Logical read progress** tracks the number of application bytes returned to the caller.

These values are independent because a chunk link marker and its surrounding unused space do not contribute to the requested application byte count.

### Reading across linked chunks

When a read reaches a chunk link marker:

1. FileStream stops reading application data from the current physical chunk.
2. The marker and remaining unused space in that chunk are skipped.
3. FileStream obtains the next physical chunk from `ChunkManager`.
4. Reading resumes at local offset zero in the next chunk.
5. Only application bytes copied into the result contribute to the requested read length.

For example, if a read requests 100 KB and the current chunk contains 60 KB of application data before its link marker, FileStream reads the remaining 40 KB from the next chunk.

The result contains exactly 100 KB of application data, even though physical traversal may cover more than 100 KB.

### Physical capacity and EOF

Chunk link markers do not reduce the physical capacity of a chunk or change the fixed-size chunk addressing model.

Each physical chunk retains its full `CHUNK_SIZE` capacity. Unused space, marker bytes, and application bytes all occupy physical positions within that capacity.

Logical EOF continues to be determined by the allocated logical chunk capacity and storage metadata, not by the location of a chunk link marker.

### Writing and marker relocation

When writing or appending data into available space before a chunk link marker, FileStream must update the marker position as necessary.

If the available space is consumed, the marker is removed or relocated to the appropriate transition point so that reading continues into the next physical chunk.

Writing must preserve the physical chunk capacity and maintain the validity of affected local positions and indexes.

### Position resolution

Local positions identify a physical chunk and an offset within that chunk. They remain the preferred way to access stable physical locations.

Numeric global offsets are convenience positions resolved using current chunk metadata. They must not be used as a substitute for physical traversal through chunk link markers.

Chunk link markers control physical transitions, while `ChunkManager` controls physical chunk ordering. Neither changes the fixed-size physical capacity of individual chunks.

Until these decisions are finalized, callers should prefer `ChunkIndex` for
stable references and use numeric positions only as convenient logical offsets
whose resolution may need to be refreshed.

### Written End and Logical EOF (Unconfirmed)

FileStream currently has a `getWrittenEndLocked()` helper that calculates the absolute end offset using the final physical chunk's payload length.

The current implementation assumes that all preceding chunks are completely filled:

```ts
return (length - 1) * CHUNK_SIZE + payload.byteLength;
```

However, this assumption may not remain valid when physical chunks contain chunk link markers, unused space, or non-sequential physical traversal.

The relationship between the following concepts requires further clarification:

- Allocated physical chunk capacity.
- Actual written application data.
- Logical stream end.
- Physical traversal through linked chunks.

**Current decision:**

- Keep `getLogicalEOFLocked()` unchanged.
- Do not modify `getWrittenEndLocked()` yet.
- Do not treat `getWrittenEndLocked()` as a confirmed calculation of logical EOF.
- Revisit its implementation when append and write operations are designed.

This decision is intentionally deferred. No new EOF calculation or storage behavior is established by this section.

- **Combining header and payload within the physical chunk size:** Currently, the header and payload are handled separately, and the payload uses the full `CHUNK_SIZE` capacity. In the future, FileStream should account for the serialized header size when calculating available payload capacity, ensuring that the combined header and payload fit within exactly `CHUNK_SIZE` bytes. This change is deferred and does not affect the current implementation.
