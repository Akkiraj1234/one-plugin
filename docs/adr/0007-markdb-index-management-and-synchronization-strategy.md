<!-- markdownlint-disable MD007 MD036 MD010-->

# ADR 0007: MarkDB Index Management and Synchronization Strategy

> **Author** : [Akhand Raj](https://github.com/Akkiraj1234)  
> **Status** : Accepted  
> **Date** : 29 November 2026  
> **Decision:** Separate physical FileStream indexing from application-defined indexes, with centralized index lifecycle and persistence management.

## Overview

This ADR defines how MarkDB manages two index layers:

- **File Index:** Maps logical stream positions to physical chunks. Managed by FileStream.
- **Application Index:** Maps application-specific keys to logical data positions. Defined by applications and managed through MarkDB.

Together, these layers allow database implementations to work with a logical file that supports reading, inserting, updating, and deleting data at arbitrary positions without managing physical chunks or shifting the entire database.

For ADR conventions and the complete decision index, see the [ADR index](README.md).

## Table of Contents

- [Context](#context)
- [Decision](#decision)
    - [ADR 0007.001: Index Separation and Ownership](#adr-0007001-index-separation-and-ownership)
    - [ADR 0007.002: File Index and B+ Tree](#adr-0007002-file-index-and-b-tree)
    - [ADR 0007.003: Application Indexes](#adr-0007003-application-indexes)
    - [ADR 0007.004: Index Loading and Caching](#adr-0007004-index-loading-and-caching)
    - [ADR 0007.005: Index Updates](#adr-0007005-index-updates)
    - [ADR 0007.006: Persistence and Recovery](#adr-0007006-persistence-and-recovery)
    - [ADR 0007.007: Logical File Editing](#adr-0007007-logical-file-editing)
- [Alternatives Considered](#alternatives-considered)
- [Consequences](#consequences)
- [Related ADRs](#related-adrs)
- [Version History](#version-history)

## Context

Database implementations should not need to manage physical files, chunk boundaries, or logical offsets themselves.

They should be able to treat storage as one editable file and perform operations at any logical position.

Traditional file updates can require rewriting large portions of data or shifting subsequent content. MarkDB aims to avoid this by separating logical data access from physical storage management.

The two index layers provide the mapping required to locate and update data efficiently.

## Decision

### ADR 0007.001: Index Separation and Ownership

**V0.1**

MarkDB will maintain two independent index layers.

| Index             | Responsibility               | Owner       |
| ----------------- | ---------------------------- | ----------- |
| File Index        | Physical chunk mapping       | FileStream  |
| Application Index | Application-specific lookups | Application |

The File Index is mandatory for FileStream. Application indexes are optional.

Applications must never access or modify the File Index directly.

### ADR 0007.002: File Index and B+ Tree

**V0.1**

FileStream will use a B+ Tree for its physical File Index.

The tree will use:

- **Internal nodes:** Store child references and cumulative subtree byte sizes.
- **Leaf nodes:** Store chunk IDs, paths, and payload sizes.
- **Linked leaves:** Support sequential traversal.

Logical offsets will be resolved using cumulative subtree sizes rather than storing absolute offsets for every chunk.

When a chunk changes size, FileStream updates the affected leaf and its ancestor size information instead of rewriting every subsequent chunk entry.

The B+ Tree will use the custom FileStream storage format defined in ADR 0005, not JSON.

> **V1.0**
>
> The implemented File Index is a flat, line-oriented named-index snapshot rather than a B+ Tree.
>
> `IndexManager` maintains a primary map from index name to `{ chunkId, offset }` and a reverse map from chunk ID to index names. It loads only `index.md`, validates the `FILESTREAM-INDEX | v1 | <commit-id>` header and escaped entries, and does not read or replay the WAL.
>
> `addIndex()` appends a `filestream-index` `CREATE` record before mutating memory. Duplicate names and invalid positions are rejected. Append failure leaves the in-memory state unchanged. The physical index snapshot is written only by `saveIndex()` when dirty, using the active WAL commit ID in the size-less index header.
>
> `getIndexes()` provides a defensive copy of the complete primary map for FileStream and other internal consumers. Application-defined indexes remain outside the current implementation.
>
> The B+ Tree, application-index API, lazy application-index loading, and source revisions described in V0.1 remain planned work and are not currently active implementation claims.

### ADR 0007.003: Application Indexes

**V0.1**

Applications may create their own indexes for application-specific lookups.

Application indexes map application-defined keys to logical stream positions and lengths.

Example:

```text
MARKDB-APP-INDEX | v1
SOURCE_REVISION | 42

ENTRY | hobby-001 | 1200 | 240
ENTRY | hobby-002 | 1440 | 180
ENTRY | hobby-003 | 1620 | 310
```

Applications are responsible for:

- Defining index structures.
- Generating index entries.
- Updating entries when indexed data changes.
- Providing rebuilding logic.

MarkDB manages index loading, caching, persistence, and lifecycle.

Application indexes must use logical stream positions, never physical chunk paths or IDs.

### ADR 0007.004: Index Loading and Caching

**V0.1**

Indexes will use lazy loading and in-memory caching.

- The File Index is loaded when FileStream opens.
- Application indexes are loaded only when requested.
- Loaded indexes remain cached during use.
- Modified indexes are marked dirty.
- Unused indexes may be evicted from memory.
- Dirty indexes must be persisted before eviction.

The index manager must prevent concurrent operations from overwriting newer index state.

### ADR 0007.005: Index Updates

**V0.1**

Index updates must be coordinated with their corresponding data mutations.

**File Index:**

- Chunk creation, deletion, and resizing update the B+ Tree.
- Only affected nodes and their ancestor size information need updating.
- Sequential leaf links must remain valid.
- Unchanged chunks should retain their identities when reused.

**Application Indexes:**

- Changes to indexed data must update affected entries.
- Insertions and deletions must account for shifted logical positions.
- Unaffected entries should remain unchanged where possible.
- Applications must provide the logic needed to update or rebuild their indexes.

Application indexes will store the stream revision against which they were generated.

A revision mismatch indicates that an index may be stale and must be updated or rebuilt before use.

### ADR 0007.006: Persistence and Recovery

**V0.1**

MarkDB will coordinate index persistence with database writes.

- File Index changes must be protected by the database's WAL commit process.
- Application Index changes must be persisted as part of the coordinated update.
- Each successful stream commit advances its revision.
- Application indexes must record their source revision.
- After recovery, indexes with mismatched revisions must be validated, updated, or rebuilt before use.

An application index is derived data. It must never be treated as the authoritative source of database content.

WAL and database recovery behavior are defined in [ADR 0006](./0006-markdb-write-ahead-logging-and-recovery-strategy.md).

### ADR 0007.007: Logical File Editing

**V0.1**

MarkDB database implementations will interact with FileStream as one logical, editable file.

The logical file must support:

- Reading from any logical position.
- Writing or replacing data at any logical position.
- Inserting data at any logical position.
- Deleting data from any logical position.

The two index layers make these operations independent of physical chunk locations.

**FileStream and WriteStream** handle the physical work:

- Locate the affected chunks through the File Index.
- Determine where data can be written.
- Write new or modified content into available chunk space.
- Split, allocate, or redistribute chunks when necessary.
- Update the B+ Tree without shifting every subsequent chunk.

**Application Indexes** handle application-specific lookups and maintain references to logical data positions.

The goal is to avoid rewriting the entire database or physically shifting all subsequent chunks for every modification. Only affected chunk data and index structures should need updating.

Database implementations should not need to know how this process works. They only need to request logical read and write operations.

The exact stream API and chunk redistribution algorithms will be defined during implementation.

## Alternatives Considered

1. **Single shared index:** Rejected because physical storage and application-specific lookups have different responsibilities.
2. **Flat array for the File Index:** Rejected in favour of a B+ Tree for indexed lookup and incremental structural updates.
3. **Application-managed persistence:** Rejected because index lifecycle and storage coordination should remain centralized.
4. **Load every index at startup:** Rejected because applications may not use every available index.
5. **Rewrite the entire database after each modification:** Rejected because small changes should not require rewriting the entire database.

## Consequences

- FileStream provides a logical editable file abstraction.
- Database implementations do not manage physical chunks or offsets.
- Applications can maintain indexes suited to their data.
- B+ Tree updates avoid rewriting every subsequent chunk entry after size changes.
- Lazy loading reduces unnecessary memory usage.
- MarkDB provides centralized application index persistence and lifecycle management.
- Insertions and deletions may require updating affected logical positions.
- Affected chunks may still require rewriting or redistribution.
- Index revisions help detect stale application indexes.
- WAL coordination adds complexity to database commits.

## Related ADRs

- [ADR 0004: MarkDB Architecture and Database Management Strategy](./0004-markdb-architecture-and-persistence-strategy.md)
- [ADR 0005: FileStream Architecture and Chunk-Based Storage](./0005-filestream-architecture-and-chunk-based-storage.md)
- [ADR 0006: MarkDB Write-Ahead Logging and Recovery Strategy](./0006-markdb-write-ahead-logging-and-recovery-strategy.md)

## Version History

**V0.1**

Initial proposal defining separate index layers, B+ Tree-based file indexing, application indexes, lazy loading, logical file editing, and coordinated index persistence.

> **V1.0**
>
> The implemented File Index is a flat, line-oriented named-index snapshot rather than a B+ Tree.
>
> `IndexManager` maintains a primary map from index name to `{ chunkId, offset }` and a reverse map from chunk ID to index names. It loads only `index.md`, validates the `FILESTREAM-INDEX | v1 | <commit-id>` header and escaped entries, and does not read or replay the WAL.
>
> `addIndex()` appends a `filestream-index` `CREATE` record before mutating memory. Duplicate names and invalid positions are rejected. Append failure leaves the in-memory state unchanged. The physical index snapshot is written only by `saveIndex()` when dirty, using the active WAL commit ID in the size-less index header.
>
> `getIndexes()` provides a defensive copy of the complete primary map for FileStream and other internal consumers. Application-defined indexes remain outside the current implementation.
>
> The B+ Tree, application-index API, lazy application-index loading, and source revisions described in V0.1 remain planned work and are not currently active implementation claims.
