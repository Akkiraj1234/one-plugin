<!-- markdownlint-disable MD010 -->

# MarkDB developer guide

MarkDB is OnePlugin's shared, vault-backed text database service. The runtime creates it before applications load, creates the `oneplugin` database on first startup, and flushes it after applications are destroyed during shutdown.

Applications receive the restricted API as `context.markdb`. They must not create a manager, access the vault adapter, write MarkDB files directly, or call runtime persistence methods.

## Application API

```ts
const database = await context.markdb.create('my-app');
await database.write('first value');

const sameDatabase = await context.markdb.open('my-app');
const value = await sameDatabase.read();
```

`create(name)` creates a new text database and rejects duplicate names. `open(name)` opens an existing database and returns the same in-memory instance to every caller. Database names may contain only letters, numbers, underscores, and hyphens. `oneplugin` is reserved for plugin-wide data.

Use the returned `MarkDbDatabase` for data operations:

| Method                          | Purpose                                                                 |
| ------------------------------- | ----------------------------------------------------------------------- |
| `read(start?, length?)`         | Read all text, or a UTF-8 logical byte range.                           |
| `write(value)`                  | Replace all data.                                                       |
| `replace(start, length, value)` | Replace a logical byte range.                                           |
| `insert(offset, value)`         | Insert text at a logical byte offset.                                   |
| `delete(offset, length)`        | Delete a logical byte range.                                            |
| `onChange(listener)`            | React to an in-memory mutation; returns an unsubscribe function.        |
| `flush()`                       | Force this database's pending changes to persist. Normally unnecessary. |

`close(databaseOrName)` flushes and releases an open instance. `delete(databaseOrName)` closes it, then removes its database and local WAL files. Do not close a shared database merely because one application view is unmounting; the owning application should close it during `destroy()` only when no longer needed.

## Data rules

MarkDB stores plain strings. An application owns the format of its own database and must validate data at its boundary. JSON is a good fit for small application documents:

```ts
const database = await context.markdb.open('my-app');
const data = JSON.parse(await database.read()) as {
	version: 1;
	items: string[];
};

if (data.version !== 1 || !Array.isArray(data.items)) {
	throw new Error('my-app database has an unsupported format');
}
```

Use a version field and reject unsupported versions with a useful error. Treat parsed data as untrusted: a sync conflict, a manual edit, or a previous app version can make it invalid. For larger formats, keep application lookup/index data derived from authoritative content so it can be rebuilt.

> [!NOTE]
> FileStream currently persists its own versioned chunk index. The B+ Tree file index and MarkDB-managed application-index API described by ADR 0006 are not exposed yet. Do not build an application feature that depends on them.

The plugin-owned `oneplugin` database starts as:

```json
{
	"version": 1,
	"applications": {}
}
```

Its schema is fixed: `version` must be `1`, and `applications` must be an object. Applications should use their own named database instead of adding undocumented keys there.

## Storage, saving, and recovery

MarkDB stores physical data under the configured non-hidden database root (default: `OnePlugin/database`). Database content is chunked into Markdown files with a versioned FileStream index. Chunks are an implementation detail; applications only use logical text operations.

Mutations are held in memory and saved after a short delay. `flush()` and plugin shutdown force pending work to complete. Each save records a prepared transaction in a per-database local WAL before publishing the new FileStream index. On the next open, MarkDB replays a prepared transaction whose commit ID is not present in metadata. Invalid or incomplete WAL data is preserved and reported; it is never silently discarded.

`onChange()` is asynchronous application coordination, not a consistency mechanism. Read from the database when current data matters. Listener failures must not be used to block persistence.

## Required application practices

- Open or create databases in `initialize()` or `start()`, never at module load time.
- Keep database names stable after release.
- Await every MarkDB operation and surface `MarkDbError` messages in the owning UI or log.
- Use byte offsets only when working with the logical text API; do not use JavaScript string indexes for non-ASCII text.
- Register `onChange()` listeners only when needed and unsubscribe during `destroy()`.
- Do not directly edit `index.md`, chunk files, metadata, or `.wal` files.
- Test validation, a save/reopen cycle, and error handling for every application data format.

## Source and decisions

- [`src/core/markdb/maindb.ts`](../../../src/core/markdb/maindb.ts) — manager and database API.
- [`src/core/markdb/filestream.ts`](../../../src/core/markdb/filestream.ts) — chunk storage and logical stream.
- [ADR 0003](../../adr/0003-markdb-architecture-and-persistence-strategy.md), [ADR 0004](../../adr/0004-FileStream-Architecture-and-Chunk-Based-Storage.md), [ADR 0005](../../adr/0005-markdb-write-ahead-logging-and-recovery-strategy.md), and [ADR 0006](../../adr/0006-markdb-index-management-and-synchronization-strategy.md) — architectural rationale.
