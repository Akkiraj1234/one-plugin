<!-- markdownlint-disable MD007 MD036 MD010-->

# ADR 0004: FileStream Architecture and Chunk-Based Storage

> **Author** : [Akhand Raj](https://github.com/Akkiraj1234)  
> **Status** : Accepted  
> **Date** : 29 November 2026  
> **Decision:** Use a FileStream system with ReadStream and WriteStream to manage Markdown-based, chunked database storage using a custom text format.

## Overview

This ADR defines how MarkDB stores database content across multiple physical files while exposing them as one continuous logical stream.

FileStream manages chunk indexing, allocation, reading, and writing through two components: `ReadStream` and `WriteStream`.

For ADR conventions and the complete decision index, see the [ADR index](README.md).

## Table of Contents

- [Context](#context)
- [Decision](#decision)
    - [ADR 0004.001: Storage Format](#adr-0004001-storage-format)
    - [ADR 0004.002: UTF-8 Encoding and Chunk Size](#adr-0004002-utf-8-encoding-and-chunk-size)
    - [ADR 0004.003: Logical Stream and Chunk Index](#adr-0004003-logical-stream-and-chunk-index)
    - [ADR 0004.004: ReadStream](#adr-0004004-readstream)
    - [ADR 0004.005: WriteStream and Chunk Management](#adr-0004005-writestream-and-chunk-management)
    - [ADR 0004.006: Write Finalization and Error Handling](#adr-0004006-write-finalization-and-error-handling)
    - [ADR 0004.007: Index Management](#adr-0004007-index-management)
- [Alternatives Considered](#alternatives-considered)
- [Consequences](#consequences)
- [Related ADRs](#related-adrs)
- [Version History](#version-history)

## Context

Storing an entire database in one file requires handling large amounts of data even when only a small portion is needed.

Splitting data into multiple files introduces other responsibilities, including chunk allocation, ordering, indexing, and reads across file boundaries.

FileStream provides a common abstraction that hides these physical storage details from applications.

## Decision

### ADR 0004.001: Storage Format

**V0.1**

MarkDB will use Markdown files (`.md`) as its physical storage format.

Database content will be stored inside a custom `mkdb` code block.

Example chunk content:

```mkdb
MARKDB-CHUNK | v1
<raw UTF-8 payload>
```

The chunk format uses a custom text representation rather than a JSON envelope.

Markdown is chosen because:

- `.md` files work with Obsidian Sync's default Markdown support.
- Other file types may require users to enable `Sync all other types`.
- The code block keeps database content separate from normal Markdown syntax and prevents its contents from being interpreted as ordinary links.

FileStream handles the storage wrapper internally and exposes plain text through its public interface.

The payload format belongs to the database implementation. FileStream does not require or interpret JSON.

### ADR 0004.002: UTF-8 Encoding and Chunk Size

**V0.1**

All stream content will use UTF-8 encoding.

The public API accepts and returns JavaScript strings, but chunk allocation must use actual UTF-8 byte lengths.

The maximum physical chunk size is **64 KiB (65,536 bytes)**, including the Markdown wrapper.

- The available payload capacity is smaller than 64 KiB.
- Chunk boundaries must never split a UTF-8 character.
- Chunk splitting must use encoded byte lengths, not JavaScript string length.
- A compatible byte-length implementation must be available if `TextEncoder` is unavailable.

The initial implementation will use a fixed chunk size.

### ADR 0004.003: Logical Stream and Chunk Index

**V0.1**

FileStream exposes multiple physical chunks as one continuous logical stream.

A separate `index.md` file describes the logical arrangement of chunks.

The index will use a custom, versioned, line-oriented text format rather than JSON.

Example:

```mkdb-index
FILESTREAM-INDEX | v1
TOTAL_SIZE | 150000
CHUNK | 001 | 0 | 60000 | chunks/001.md
CHUNK | 002 | 60000 | 60000 | chunks/002.md
CHUNK | 003 | 120000 | 30000 | chunks/003.md
```

Each chunk entry contains:

| Field  | Description                      |
| ------ | -------------------------------- |
| ID     | Unique physical chunk identifier |
| Offset | Starting logical byte position   |
| Size   | Payload size in UTF-8 bytes      |
| Path   | Physical file location           |

The format must support escaping reserved characters so records can be parsed reliably.

The index is the source of truth for logical chunk ordering. Physical filenames must not determine stream order.

### ADR 0004.004: ReadStream

**V0.1**

`ReadStream` reads multiple physical chunks as one continuous text stream.

Its responsibilities include:

- Loading the logical index.
- Locating chunks using logical offsets.
- Reading only the required chunks.
- Removing storage wrappers.
- Combining data across chunk boundaries.
- Preserving UTF-8 character boundaries.

ReadStream must support sequential reading and logical byte-range reads without loading the entire database into memory.

The exact public API will be defined during implementation.

### ADR 0004.005: WriteStream and Chunk Management

**V0.1**

`WriteStream` provides a single logical interface for writing across physical chunks.

Its responsibilities include:

- Accepting plain UTF-8 text.
- Measuring encoded byte lengths.
- Splitting data at valid UTF-8 boundaries.
- Creating physical Markdown chunk files.
- Maintaining logical chunk ordering.
- Generating the updated index.
- Finalizing writes.

When a chunk reaches its available payload capacity, writing continues in another chunk.

WriteStream must use a bounded internal buffer rather than requiring the entire database to remain in memory.

Physical chunk management remains internal to FileStream. Applications must not manually create chunks, calculate offsets, manage ordering, or update the index.

Unchanged chunks should be reused where possible.

### ADR 0004.006: Write Finalization and Error Handling

**V0.1**

FileStream will use staged writes to prevent the active stream from referencing incomplete chunks.

The process is:

1. Generate the updated chunk files.
2. Generate the updated logical index.
3. Complete the required physical writes.
4. Publish the new index.
5. Remove obsolete chunks after successful publication.

The previous index must remain valid until the new index is successfully published.

Obsidian Vault operations do not provide a multi-file transaction. The implementation must account for this limitation and use the actual guarantees of individual file operations.

FileStream must detect and report:

- Missing or corrupted chunks.
- Invalid indexes.
- Unexpected chunk sizes.
- UTF-8 encoding errors.
- Failed file reads or writes.
- Failed index updates.
- Incomplete write operations.

Errors must be propagated to the caller rather than silently ignored.

Journal handling, crash recovery, and database-level transaction semantics are defined separately in [ADR 0005](./0005-markdb-write-ahead-logging-and-recovery-strategy.md).

### ADR 0004.007: Index Management

**V0.1**

The index will be loaded into memory when a stream opens and maintained during stream operations.

The following rules apply:

- Chunk entries must be ordered by logical offset.
- Chunk ranges must not overlap or contain unintended gaps.
- `totalSize` must match the logical stream size.
- Chunk IDs must remain unique.
- Unchanged chunks should retain their IDs when reused.
- New chunks must receive new IDs.
- When chunk sizes change, affected logical offsets must be recalculated.
- ReadStream must use the index to locate chunks without scanning every physical file.
- Invalid or corrupted indexes must be reported rather than silently accepted.

Index changes must be serialized per stream to prevent conflicting updates.

A new index must only become active after its required chunk files have been written successfully.

Detailed lookup algorithms and index optimizations belong in the developer documentation.

## Alternatives Considered

1. **Single large database file:** Rejected because reading and updating portions of the database would require handling a large file.
2. **Custom file extensions:** Rejected because users may need to enable `Sync all other types` in Obsidian Sync.
3. **JSON storage metadata:** Rejected because FileStream will use its own versioned text format.
4. **Raw Markdown content:** Rejected because database content should not be interpreted as ordinary Markdown links or syntax.
5. **Application-managed chunks:** Rejected because physical storage management should remain internal to FileStream.

## Consequences

- Multiple physical files behave as one logical stream.
- Applications do not need to manage individual chunks.
- Indexed reads can locate required chunks directly.
- UTF-8 byte measurement controls physical file sizes.
- Custom text formats keep storage metadata independent of JSON.
- Markdown storage works with Obsidian Sync's default Markdown support.
- The index introduces additional storage and maintenance requirements.
- Staged writes require additional file operations.
- Multiple physical file operations cannot provide a multi-file atomic transaction.
- Failed writes may leave unused chunks requiring cleanup.
- Obsidian Sync conflicts may still occur when multiple devices modify the same database.

## Related ADRs

- [ADR 0003: MarkDB Architecture and Database Management Strategy](./0003-markdb-architecture-and-persistence-strategy.md)
- [ADR 0005: MarkDB Write-Ahead Logging and Recovery Strategy](./0005-markdb-write-ahead-logging-and-recovery-strategy.md)
- [ADR 0006: MarkDB Index Management and Synchronization Strategy](./0006-markdb-index-management-and-synchronization-strategy.md)

## Version History

**V0.1**

Initial proposal defining Markdown storage, custom text formats, fixed-size chunks, logical indexing, ReadStream, WriteStream, and staged write finalization.

> **V1.0**
>
> FileStream uses fixed logical chunk slots of 65,536 UTF-8 bytes. A physical payload does not change the logical boundaries of its slot.
>
> Chunk files use `CHUNK_HEADER | v1 | <physical-file-size> | <commit-id>` followed by the raw payload. The header's physical size includes the complete file and is validated against the actual bytes read. Payloads must not exceed the 65,536-byte logical capacity.
>
> Positions are either a global UTF-8 byte offset or a stable `ChunkIndex` containing a chunk ID and local offset. ChunkManager derives logical ordering from lexicographically sorted fractional IDs and keeps a linked list for traversal.
>
> Reads remain under the shared `AsyncMutex`. Missing payload bytes inside an existing logical slot are returned as zero-filled bytes. Reading stops at the end of the physical chunk sequence and rejects ranges that split UTF-8 characters or cannot be decoded as valid UTF-8.
>
> `write()`, `shiftWrite()`, and `append()` stage pending chunk payloads and deletions in memory. `flush()` writes WAL records before publishing chunks, obtains the active WAL commit ID for chunk headers, writes or removes physical chunk files, and then saves the physical index snapshot.
>
> Obsidian's individual file operations do not provide a multi-file transaction. Old index and chunk state remains the fallback until the new physical chunk state has been written; orphan detection and publication-failure cleanup remain incremental recovery work.
