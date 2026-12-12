# MarkDB architecture

MarkDB is a runtime-owned text database manager backed by the Obsidian vault adapter. Applications receive only `open`, `create`, `close`, and `delete` through `MarkDbApplicationApi`.

## Layers

```mermaid
flowchart TD
    A[Application] --> API[MarkDbApplicationApi]
    API --> DB[MarkDbDatabase]
    DB --> FS[FileStream]
    FS --> CM[ChunkManager]
    FS --> IM[IndexManager]
    FS --> WAL[WAL]
    FS --> V[Obsidian DataAdapter]
```

The manager owns database instances, scheduling, persistence, initialization, default-database validation, and shutdown. `FileStream`, `ChunkManager`, `IndexManager`, and WAL types are internal storage components; they are not the application-facing database API even when selected types are re-exported from `@modules` for lower-level consumers.

## Current behavior

- Only the `text` database type is supported.
- Database names accept letters, numbers, `_`, and `-`.
- Database data is persisted under the configured relative vault root.
- Logical reads and mutations use UTF-8 byte offsets, not JavaScript character or UTF-16 indexes.
- Mutations are held in memory and saved on a shared 1.5-second schedule; `flush()` or manager shutdown forces persistence.
- The default `oneplugin` database is created and validated by the runtime.
- MarkDB uses stable error categories such as invalid argument/state, not found, already exists, I/O, corrupted data, and recovery failure.

## Storage components

`MarkDb` validates the configured relative root, creates the database directories, manages open handles, schedules saves, and validates the plugin-owned default database. `MarkDbDatabase` presents text operations and change listeners while keeping pending content and dirty state private to the manager boundary.

`FileStream` presents a logical UTF-8 byte stream over physical chunk files. `ChunkManager` owns chunk identity and ordering, `IndexManager` owns physical location indexes, and the WAL records storage operations needed for recovery. These components coordinate through FileStream; they do not define application records or application indexes.

The physical format is deliberately human-readable. Storage validation rejects invalid headers, malformed UTF-8, unsafe ranges, and inconsistent metadata rather than silently replacing data. The detailed storage decisions remain in the [MarkDB ADRs](../adr/README.md).

Read [MarkDB usage](../guides/markdb.md) for supported application operations. Consult [ADR 0004](../adr/0004-markdb-architecture-and-persistence-strategy.md), [ADR 0005](../adr/0005-filestream-architecture-and-chunk-based-storage.md), [ADR 0006](../adr/0006-markdb-write-ahead-logging-and-recovery-strategy.md), and [ADR 0007](../adr/0007-markdb-index-management-and-synchronization-strategy.md) for the decisions behind the storage design.

For historical context only, see [the legacy MarkDB implementation](../history/legacy-markdb-implementation.md).
