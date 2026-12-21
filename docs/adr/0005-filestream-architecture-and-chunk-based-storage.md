<!-- markdownlint-disable MD007 MD036 -->

# ADR 0005: FileStream Architecture and Chunk-Based Storage

> **Author** : [Akhand Raj](https://github.com/Akkiraj1234)  
> **Status** : Proposed  
> **Date** : 9 December 2026  
> **Decision:** Use one logical, byte-oriented FileStream backed by fixed-size physical chunks, with explicit chunk ordering and storage-control markers.

## Overview

This ADR defines the current FileStream model. It supersedes earlier
FileStream decisions where they conflict with this document. Unspecified
implementation details remain open until they are defined by the
implementation.

FileStream presents one logical stream over multiple physical Markdown chunk
files. It keeps application bytes, physical traversal, UTF-8 validation, chunk
ordering, and persistence coordination as separate responsibilities.

For ADR conventions and the complete decision index, see the [ADR index](README.md).

## Table of Contents

- [Context](#context)
- [Decision](#decision)
    - [ADR 0005.001: Storage Format and File Visibility](#adr-0005001-storage-format-and-file-visibility)
    - [ADR 0005.002: Physical Chunk Header](#adr-0005002-physical-chunk-header)
    - [ADR 0005.003: Logical Chunk Capacity and Physical Size](#adr-0005003-logical-chunk-capacity-and-physical-size)
    - [ADR 0005.004: Byte-Based Stream Positions](#adr-0005004-byte-based-stream-positions)
    - [ADR 0005.005: Logical Chunk Management](#adr-0005005-logical-chunk-management)
    - [ADR 0005.006: Staged Write Operations](#adr-0005006-staged-write-operations)
    - [ADR 0005.007: Write Finalization and Error Handling](#adr-0005007-write-finalization-and-error-handling)
    - [ADR 0005.008: UTF-8 Validation and Read Boundaries](#adr-0005008-utf-8-validation-and-read-boundaries)
    - [ADR 0005.009: Logical Stream End and EOF](#adr-0005009-logical-stream-end-and-eof)
    - [ADR 0005.010: FileStream and IndexManager Boundary](#adr-0005010-filestream-and-indexmanager-boundary)
- [Alternatives Considered](#alternatives-considered)
- [Consequences](#consequences)
- [Related ADRs](#related-adrs)

## Context

MarkDB stores user data in files that should remain inspectable and usable
outside OnePlugin. The storage must work with Obsidian and file-based
synchronization while allowing a logical stream to grow across multiple
physical files.

A physical file boundary is a storage detail, not a logical end of the stream.
The design therefore needs stable byte positions, explicit chunk ordering,
UTF-8 handling across physical boundaries, and a way to distinguish storage
control bytes from application bytes.

## Decision

### ADR 0005.001: Storage Format and File Visibility

MarkDB storage metadata, index files, and physical chunk files use the `.md`
extension. The files remain visible in the vault so users and synchronization
tools can inspect and synchronize them without a proprietary database reader.

FileStream exposes one logical, byte-oriented stream backed by multiple
fixed-size physical files. A physical file may contain:

- application bytes, including `0x00`;
- unused or reserved space; and
- one chunk link marker.

Every physical file retains the same fixed physical capacity regardless of how
much application data it contains.

Unused space and byte values are not invalid data, missing data, or EOF.
FileStream must not infer application-data meaning from a byte value.

> **ADR-0005.001 — Version 1.0 — 2026-12-09**
>
> Initial proposed decision defining the FileStream architecture, storage format, logical chunk management, byte-based positioning, UTF-8 validation, and stream boundary behavior.

### ADR 0005.002: Physical Chunk Header

Each physical chunk begins with a versioned header followed by its raw
payload. The header contains the format identifier, format version, physical
file size, and associated commit identifier. The physical file size includes
the header and payload and must match the actual file size when the header is
validated.

The header is managed and validated by FileStream. Header bytes are not part
of the logical application byte stream.

### ADR 0005.003: Logical Chunk Capacity and Physical Size

The current implementation handles serialized headers and payloads separately.
The payload may use the full `CHUNK_SIZE` capacity of 65,536 bytes. The header
is stored before the payload and is not counted as part of the payload capacity
in the current implementation.

This task deliberately preserves that behavior. It is a deferred architectural
decision whether the serialized header size should be included when calculating
available payload capacity. In a future implementation, the combined header and
payload should fit within exactly 65,536 physical bytes. That change must not
be implemented here and must not change the current logical addressing model.

Consequently, documentation must not claim that a current physical chunk file
always has a fixed 65,536-byte total size. The logical chunk slot remains
65,536 bytes, while the physical file size currently includes the separate
header plus a payload of up to 65,536 bytes.

The current logical address model uses fixed-size chunk slots:

```ts
globalOffset = chunkIndex * CHUNK_SIZE + localOffset;
```

This formula remains valid for logical addressing, but it does not describe
the complete physical traversal when a chunk link marker redirects reading.
Marker bytes and unused space occupy physical positions within the chunk
capacity. Exact marker-capacity handling beyond the known marker size remains
deferred.

### ADR 0005.004: Byte-Based Stream Positions

All stream positions and lengths are measured in UTF-8 bytes, not JavaScript
characters or UTF-16 code units.

FileStream supports the existing position type:

```ts
export type StreamPosition = number | ChunkIndex;
```

A local `ChunkIndex` identifies a chunk and byte offset:

```ts
{
    chunkId: "chunk-id",
    offset: 120
}
```

Local positions are preferred for application indexes and persistent
references because they identify a chunk directly. If an operation changes a
chunk's contents, FileStream is responsible for preserving local-position
validity and updating affected indexes.

A numeric position is a logical byte offset convenience. FileStream resolves
it using current chunk metadata. Cached mappings from numeric offsets to local
positions must be recalculated when chunk layout or link metadata changes.

### ADR 0005.005: Logical Chunk Management

`ChunkManager` owns chunk identity, logical ordering, insertion, and the next
chunk used during physical traversal. FileStream must not maintain a second
ordering system.

The current manager uses fractional identifiers and an in-memory linked-list
ordering so a chunk can be inserted without renumbering later chunks. The
ordering algorithm remains a `ChunkManager` responsibility.

A chunk link marker identifies the point at which traversal changes physical
files; it does not store or manage chunk ordering. Global offset resolution
continues to use the fixed-size logical chunk-slot model. Complete global
offset mapping across non-sequential physical traversal is deferred.

The marker is the reserved byte sequence `[0xef, 0xb7, 0x90, 0x63]`, representing the reserved UTF-8 sequence `EF B7 90 63`. The marker is storage-control data, not application data, and the current design supports at most one marker per physical file.

### ADR 0005.006: Staged Write Operations

Writes and shifts operate on the logical stream while preserving fixed-size
physical chunks. An ordinary overwrite replaces bytes without shifting later
data. An insertion shift preserves the affected data and handles overflow
locally.

When an insertion overflows a physical chunk, FileStream may create a new
overflow chunk instead of shifting every later physical file. For example:

```text
Before: A [100 bytes] -> B [100 bytes] -> C [100 bytes]
After:  A [data + insertion] -> D [overflow] -> B -> C
```

The conceptual shift is:

1. Read the affected data from the current chunk.
2. Insert the new bytes and preserve the remaining order.
3. Write the portion that fits in the current chunk.
4. Put overflow or shifted data in a new chunk.
5. Place or move the link marker at the transition point.
6. Leave unaffected later chunks unchanged.

`ChunkManager` changes the order from `A -> B -> C` to `A -> D -> B -> C`;
FileStream moves bytes and places the marker.

The exact byte distribution depends on chunk capacity and marker space. The
complete write and shift implementation remains subject to the deferred
decisions in this ADR.

### ADR 0005.007: Write Finalization and Error Handling

Pending changes must be published through the FileStream persistence boundary
and coordinated with the WAL and physical index components. The intended
publication order is:

1. Write the required WAL records.
2. Obtain the active WAL commit identifier.
3. Write or remove affected physical chunks.
4. Save the updated physical index snapshot.

Obsidian's filesystem operations do not provide a transaction across multiple
files. A failed publication must not silently discard the previous state.

When data is written before a chunk link marker, FileStream must relocate or
remove the marker as needed so that traversal still reaches the next chunk.
Writing must preserve physical capacity and the validity of affected local
positions and indexes. Exact marker-capacity behavior and complete write
semantics remain deferred.

### ADR 0005.008: UTF-8 Validation and Read Boundaries

FileStream reads physical files as bytes and assembles a logical range before
performing UTF-8 validation or decoding. A multi-byte UTF-8 character may span
physical files. An incomplete character at a physical boundary is therefore
not corruption and must not be decoded independently.

Read operations distinguish two kinds of progress:

- **Physical traversal:** the current physical chunk and local byte offset.
- **Logical read progress:** the number of application bytes returned to the
  caller.

When a read reaches a link marker, FileStream:

1. Stops reading application data from the current physical chunk.
2. Skips the marker and the remaining unused space in that chunk.
3. Obtains the next physical chunk from `ChunkManager`.
4. Resumes at local offset zero in that chunk.
5. Counts only application bytes copied into the result toward the requested
   length.

The existing `continues` concept is reserved for an incomplete UTF-8 sequence
during reading. It must not be used as the name of a storage-control marker.
Invalid leading bytes, continuation bytes, overlong encodings, surrogate
code points, and out-of-range code points must be rejected. Raw byte reads
preserve application bytes without decoding them.

> **ADR-0005.008 — Version 1.1 — 2026-12-20**
>
> Updated the proposed FileStream model to define physical traversal separately from logical read progress, reserve the chunk link marker for storage control, and preserve UTF-8 sequences across physical boundaries.

### ADR 0005.009: Logical Stream End and EOF

FileStream distinguishes physical EOF from virtual EOF:

- **Physical EOF** is the end of one physical file and does not imply that the
  logical stream has ended.
- **Virtual EOF** is the end of the logical FileStream stream and is determined
  by stream addressing and storage metadata.

FileStream must not treat zero bytes, unused space, a marker, or a physical
file boundary as virtual EOF. Logical EOF remains determined by the allocated
logical chunk capacity and storage metadata, not by the location of a link
marker.

The current `getWrittenEndLocked()` calculation is unconfirmed because it
assumes all preceding chunks are full:

```ts
return (length - 1) * CHUNK_SIZE + payload.byteLength;
```

The relationship between allocated capacity, written application data,
logical stream end, and linked physical traversal requires a later decision.
Until then:

- keep `getLogicalEOFLocked()` unchanged;
- do not change `getWrittenEndLocked()`;
- do not treat `getWrittenEndLocked()` as the confirmed logical EOF; and
- revisit it when append and write operations are designed.

> **ADR-0005.009 — Version 1.1 — 2026-12-20**
>
> Kept `getLogicalEOFLocked()` unchanged and left `getWrittenEndLocked()` unconfirmed until append and write operations define the relationship between allocated capacity, written data, and linked physical traversal.

### ADR 0005.010: FileStream and IndexManager Boundary

FileStream owns logical byte reads and writes, position resolution, physical
chunk I/O, UTF-8 boundary handling, marker recognition, and coordination of
storage persistence. `ChunkManager` owns chunk identity and ordering.

`IndexManager` owns the persisted physical index and its index-specific
format, update ordering, and synchronization policy. Those details belong to
[ADR 0007](./0007-markdb-index-management-and-synchronization-strategy.md).

FileStream initializes and coordinates these components without duplicating
their internal responsibilities. WAL format and recovery policy belong to
[ADR 0006](./0006-markdb-write-ahead-logging-and-recovery-strategy.md).

The following decisions remain deferred:

- supporting multiple link markers in one physical file;
- exact marker-capacity handling beyond the four-byte marker;
- complete global-offset mapping across physical links; and
- future metadata optimizations.

## Alternatives Considered

1. **Single physical file:** Rejected because large-file updates and
   synchronization would make individual changes expensive.
2. **SQLite:** Rejected because it does not directly satisfy independently
   accessible user data and file-based synchronization requirements.
3. **Character-based positioning:** Rejected because UTF-8 characters have
   variable byte lengths.
4. **Separate read and write streams:** Rejected because both operations share
   logical positions, chunk management, and physical traversal.
5. **Sequential chunk numbering:** Rejected because inserting chunks would
   require renumbering later chunks. `ChunkManager` can preserve ordering with
   inserted identities.
6. **Immediate physical writes:** Rejected because one logical operation can
   affect multiple chunks and persistence components.

## Consequences

- Users can inspect and synchronize Markdown-compatible storage files.
- FileStream provides one logical byte stream over multiple physical chunks.
- Physical boundaries no longer imply logical EOF.
- Local chunk positions remain stable references when unaffected chunks are
  inserted before them.
- Chunk link markers add storage-control validation and traversal complexity.
- UTF-8 validation must account for sequences spanning physical chunks.
- Marker capacity, global mapping across physical links, and final write
  semantics remain unresolved and must not be treated as implemented
  contracts.
- WAL and index coordination add persistence complexity.

## Related ADRs

- [ADR 0004: MarkDB Architecture and Database Management Strategy](./0004-markdb-architecture-and-persistence-strategy.md)
- [ADR 0006: MarkDB Write-Ahead Logging and Recovery Strategy](./0006-markdb-write-ahead-logging-and-recovery-strategy.md)
- [ADR 0007: MarkDB Index Management and Synchronization Strategy](./0007-markdb-index-management-and-synchronization-strategy.md)
