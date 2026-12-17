<!-- markdownlint-disable MD007 MD036 -->

# ADR 0005: FileStream Architecture and Chunk-Based Storage

> **Author** : [Akhand Raj](https://github.com/Akkiraj1234)  
> **Status** : Proposed  
> **Date** : 9 December 2026  
> **Decision:** Use a unified, byte-oriented FileStream backed by fixed-capacity logical chunks and dedicated storage management components.

## Overview

This ADR defines the architecture of FileStream, the low-level storage layer used by MarkDB.

FileStream provides reading and writing operations over a logical stream while managing its underlying physical chunk files. The architecture separates stream operations, logical chunk ordering, and physical index management.

The storage format uses UTF-8 data and Markdown-compatible files to keep user data accessible outside OnePlugin.

For ADR conventions and the complete decision index, see the [ADR index](README.md).

**## Table of Contents**

- [Context](#context)
- [Decision](#decision)
    - [ADR 0005.001: Storage Format and File Visibility](#adr-0005001-storage-format-and-file-visibility)
    - [ADR 0005.002: Physical Chunk Header](#adr-0005002-physical-chunk-header)
    - [ADR 0005.003: Logical Chunk Capacity](#adr-0005003-logical-chunk-capacity)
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
- [Version History](#version-history)

## Context

MarkDB was created to ensure that users own their data and can access it independently of OnePlugin. Even if users stop using Obsidian or OnePlugin, their stored data should remain readable and accessible.

The storage format must also support synchronization across devices and work with different synchronization solutions, including Google Drive, Syncthing, and Obsidian Sync.

UTF-8-based text storage provides a widely supported, human-readable format that works naturally with these tools. Users should be able to inspect and access their data without depending on a proprietary database engine.

SQLite was considered, but it does not directly satisfy these two primary requirements: long-term user data accessibility and compatibility with file-based synchronization workflows.

These requirements led to MarkDB's own storage format, built around UTF-8 data, Markdown-compatible files, and a chunk-based storage architecture.

## Decision

### ADR 0005.001: Storage Format and File Visibility

**V0.1**

Storage metadata and index files must use the `.md` extension.

The reasons for this decision are:

- Obsidian can synchronize these files without requiring users to change their existing synchronization setup.
- Files remain directly inside the vault instead of being placed in hidden directories.
- Users can easily locate, open, and inspect their stored data.
- Data remains accessible even when users stop using OnePlugin.

Physical chunk files contain a versioned header followed by their raw payload. The header is managed by `FileStream`.

### ADR 0005.002: Physical Chunk Header

**V0.1**

Each physical chunk file starts with a versioned header followed by its raw payload.

The header contains:

- **Format identifier:** Identifies the chunk file format.
- **Format version:** Identifies the version of the format.
- **Physical file size:** Stores the complete file size, including the header and payload.
- **Commit identifier:** Identifies the associated WAL commit.

The physical file size must match the actual file size, and the payload must not exceed the logical chunk capacity.

### ADR 0005.003: Logical Chunk Capacity

**V0.1**

Each physical chunk has a fixed maximum size of 65,536 bytes (64 KiB), including both its header and payload.

The logical payload starts immediately after the header. Header bytes are excluded from logical stream positions and indexing.

A fixed chunk size keeps memory usage low and reduces the amount of data that needs to be read or written at once, making stream operations faster and more predictable.

### ADR 0005.004: Byte-Based Stream Positions

**V0.1**

All stream positions, lengths, and storage calculations use UTF-8 byte offsets rather than JavaScript string lengths or character counts.

FileStream supports two position representations:

- **Absolute byte offset:** A numeric offset from the beginning of the logical stream.
- **ChunkIndex:** A chunk identifier and a local byte offset within that chunk.

### ADR 0005.005: Logical Chunk Management

**V0.1**

Use a dedicated `ChunkManager` to maintain the logical ordering of chunks.

ChunkManager uses [Fractional Indexing](https://github.com/rocicorp/fractional-indexing) to generate ordered identifiers, allowing new chunks to be inserted between existing chunks without renumbering the entire sequence.

It maintains the logical order in memory using a linked-list-like structure, allowing efficient traversal between chunks.

This approach supports a potentially very large number of chunks without requiring complex indexing structures such as B+ trees or additional files to maintain chunk ordering.

The goal is to keep chunk management simple, lightweight, and scalable as the logical stream grows.

### ADR 0005.006: Staged Write Operations

**V0.1**

Write operations modify pending stream state before publishing changes to physical storage.

Operations such as `write()`, `shiftWrite()`, and `append()` stage modified chunk payloads and pending deletions.

Changes are published through `flush()` rather than requiring every logical write operation to immediately modify physical files.

### ADR 0005.007: Write Finalization and Error Handling

**V0.1**

Use `flush()` as the boundary for publishing pending changes.

The publication process coordinates WAL records, physical chunk updates, deletions, and index persistence.

The intended publication order is:

1. Write the required WAL records.
2. Obtain the active WAL commit identifier.
3. Write or remove the affected physical chunk files.
4. Save the updated physical index snapshot.

The active commit identifier is included in chunk headers to associate physical chunk data with its corresponding commit.

Obsidian's filesystem operations do not provide a transaction across multiple files. Therefore, the implementation must not assume that a flush is atomic.

The previous storage state must remain available as a fallback while the new physical chunk state is being published.

### ADR 0005.008: UTF-8 Validation and Read Boundaries

**V0.1**

FileStream operates on UTF-8 encoded bytes and validates sequences when reading data as text.

Read boundaries do not have to align with UTF-8 character boundaries. The implementation must distinguish incomplete sequences caused by read boundaries from invalid UTF-8 data.

The following rules apply:

**Incomplete sequence at the end of a read**

When a read reaches the end of its available bytes while a multi-byte UTF-8 sequence is incomplete, FileStream returns a continuation result.

This indicates that additional bytes are required to complete the character. It is not immediately treated as corruption.

**Orphaned continuation bytes at the beginning of a read**

When a read begins with continuation bytes without the required leading byte in the expected sequence, the data is treated as corrupted.

A continuation byte cannot independently represent a valid UTF-8 character. Its leading byte is required to determine and validate the complete sequence.

**Additional validation rules**

- UTF-8 characters may occupy one to four bytes.
- Emoji are handled according to their encoded byte lengths. For example, `😀` occupies four bytes.
- Invalid leading and continuation bytes must be rejected.
- Overlong encodings must be rejected.
- Surrogate code points must be rejected.
- Code points outside the valid Unicode range must be rejected.
- Incomplete sequences must not silently become replacement characters.
- Raw byte operations must preserve the underlying encoded bytes without requiring text decoding.

### ADR 0005.009: Logical Stream End and EOF

**V0.1**

EOF (End of File) represents the end of available logical stream data, not simply the end of an individual physical chunk.

Reaching the end of one physical chunk does not indicate EOF when another logical chunk exists.

The implementation must distinguish between:

- Reaching the end of a physical chunk.
- Reaching the end of the logical stream.
- Reaching the end of available bytes in a read.
- Encountering an incomplete UTF-8 sequence.

Missing payload bytes inside an existing logical slot are treated as zero-filled bytes according to the current read behavior. This is different from reaching EOF.

### ADR 0005.010: FileStream and IndexManager Boundary

**V0.1**

FileStream coordinates a dedicated `IndexManager` for the persisted physical
index. This subsection defines only the integration boundary; the index
format, update ordering, application indexes, caching, and synchronization
policy belong to [ADR 0007](./0007-markdb-index-management-and-synchronization-strategy.md).

`ChunkManager` remains responsible for in-memory logical ordering, while
`IndexManager` handles the physical index state used to load and persist the
chunk layout.

FileStream initializes these components and loads the physical index before the
stream is available for normal operations. WAL format and recovery policy are
owned by [ADR 0006](./0006-markdb-write-ahead-logging-and-recovery-strategy.md)
and are not decided by this proposed FileStream ADR. Finalization coordinates
the storage components but does not redefine their individual persistence
policies.

### Alternatives Considered

1. **Single physical file:** Rejected because managing and synchronizing large files can make individual updates expensive. It also provides less flexibility for managing independent portions of the stream.

2. **SQLite:** Considered as a traditional storage solution but rejected because it does not directly satisfy the requirements for independently accessible user data and compatibility with file-based synchronization workflows.

3. **Character-based positioning:** Rejected because UTF-8 characters have variable byte lengths, making character counts unsuitable for physical storage offsets.

4. **Separate ReadStream and WriteStream:** Rejected because both operations share the same logical stream, chunk management, and position handling. A unified FileStream provides a simpler interface.

5. **Sequential chunk numbering:** Rejected because inserting chunks would require updating subsequent identifiers. Fractional identifiers allow insertion without renumbering the entire sequence.

6. **Immediate physical writes:** Rejected because individual logical operations can affect multiple chunks. Staging allows related changes to be coordinated during finalization.

## Consequences

- Users can inspect and access their stored data without depending on OnePlugin.
- Markdown-compatible storage supports existing file-based synchronization workflows.
- Fixed logical chunk capacity provides predictable positioning.
- Byte-based operations support UTF-8 text and emoji.
- Fractional identifiers allow flexible chunk insertion.
- A unified FileStream provides one interface for reading and writing.
- Centralized header utilities prevent duplicated format handling.
- Staged writes provide a clear persistence boundary.
- Multiple components must coordinate to maintain consistent storage state.
- UTF-8 validation adds complexity to text-oriented reads.
- Multiple physical file operations cannot be treated as one atomic transaction.
- WAL recovery and index consistency require additional coordination.

## Related ADRs

- [ADR 0004: MarkDB Architecture and Database Management Strategy](./0004-markdb-architecture-and-persistence-strategy.md)
- [ADR 0006: MarkDB Write-Ahead Logging and Recovery Strategy](./0006-markdb-write-ahead-logging-and-recovery-strategy.md)
- [ADR 0007: MarkDB Index Management and Synchronization Strategy](./0007-markdb-index-management-and-synchronization-strategy.md)

## Version History

**V0.1**

Initial proposed decision defining the FileStream architecture, storage format, logical chunk management, byte-based positioning, UTF-8 validation, and stream boundary behavior.
