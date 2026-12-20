# MarkDB architecture

MarkDB is the runtime-owned text database service. It gives applications a
restricted API while keeping database instances, files, indexes, write-ahead
logs, and persistence coordination inside `src/core/markdb/`.

## Layers

```text
ApplicationContext.markdb
        |
MarkDbApplicationApi
        |
MarkDb manager
        |
MarkDbDatabase instances
        |
FileStream + ChunkManager + IndexManager + WAL
        |
Obsidian DataAdapter
```

The application-facing boundary is defined in
[`src/core/types.ts`](../../src/core/types.ts) and re-exported as a type from
[`src/modules/markdb.ts`](../../src/modules/markdb.ts). Applications can open,
create, close, and delete databases through that boundary. They do not create
the manager, access the vault adapter directly for MarkDB files, or depend on
the manager's internal maps.

## Runtime ownership

The runtime initializes one `MarkDb` manager using the configured relative
storage path. It ensures the default `oneplugin` database exists before
applications start. The manager tracks open instances and coordinates shared
saves. Closing a database flushes it before removing the instance from the
manager; deleting a database closes it and removes its storage.

Database names and storage paths are validated before adapter operations.
MarkDB uses stable error categories such as invalid arguments, not found,
already exists, I/O failure, corrupted data, and recovery failure. See the
[MarkDB API](../api/markdb.md) for operations and error handling.

## Data and persistence flow

`MarkDbDatabase` owns the in-memory pending text and dirty state for one
database. Text mutations notify listeners and schedule manager persistence.
The manager serializes writes across databases, writes through `FileStream`,
and marks the database clean only after the write succeeds. Runtime shutdown
flushes the manager before the plugin unloads.

There is currently a source-level mismatch in this path: `MarkDbDatabase`
calls `FileStream.read()` and `FileStream.write()`, while the active stream
class declares `readBytes()` and `readString()` and has its write methods
commented out. TypeScript reports this mismatch. The architecture describes the
intended ownership boundary; resolving the implementation mismatch requires a
separate source change.

`FileStream` exposes logical UTF-8 byte offsets over physical chunk files. Its
read path assembles application bytes across physical chunks and follows the
reserved chunk link marker supplied by the FileStream design. The marker is a
storage transition, not application data or EOF. The chunk, index, and WAL
components are implementation layers used to represent and persist that
stream; application code should not depend on their file layout. See the
[FileStream ADR](../adr/0005-filestream-architecture-and-chunk-based-storage.md)
for the complete marker, position, UTF-8, shift, and EOF decisions.

The source also declares lower-level write methods, but their implementation
is unfinished. Direct FileStream writes and marker relocation are not current
application contracts. The current `FileStream.initialize()` constructs the
WAL and loads the physical index, but its recovery call is disabled in source.
Automatic WAL replay is therefore not a current runtime guarantee.

## Storage components

| Component | Current responsibility |
| --- | --- |
| `FileStream` | Reads logical text using UTF-8 byte positions over stored chunks; lower-level writes remain unfinished. |
| `ChunkManager` | Tracks physical chunk ordering and chunk-level storage operations. |
| `IndexManager` | Loads and publishes the current line-oriented file index and validates its entries. |
| `WAL` | Provides WAL creation, append, read, and cleanup primitives for storage consumers. |
| `MarkDbDatabase` | Owns one database's pending value, listeners, dirty state, and flush request. |
| `MarkDb` | Owns database lifecycle, the shared save mutex/timer, root initialization, and default database setup. |

The accepted [WAL ADR](../adr/0006-markdb-write-ahead-logging-and-recovery-strategy.md) and
[index ADR](../adr/0007-markdb-index-management-and-synchronization-strategy.md) describe the
intended recovery and publication boundaries. Their V1 implementation notes
are important: the current index is a flat snapshot and does not replay a WAL
on load, and application-defined indexes are not a current API. The
[FileStream ADR](../adr/0005-filestream-architecture-and-chunk-based-storage.md) remains proposed, so
it must not be presented as an accepted public contract.

## Boundaries and cautions

- MarkDB currently stores text; byte offsets refer to UTF-8 encoded text, not
  JavaScript UTF-16 string indexes.
- The configured root is a relative vault path. MarkDB creates its root and
  `databases` directory through Obsidian's adapter.
- The database API is the compatibility boundary. Physical files, chunk IDs,
  index snapshots, and WAL records may change without becoming application API.
- MarkDB internals are not a substitute for the application lifecycle. The
  runtime owns initialization and shutdown.

Read the [MarkDB guide](../guides/markdb.md) before changing
storage behavior, and review the relevant accepted ADRs before changing a
recovery or index boundary.
