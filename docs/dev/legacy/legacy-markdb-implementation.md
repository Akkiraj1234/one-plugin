<!-- markdownlint-disable MD010-->

# Legacy MarkDB Implementation

> **Status:** Historical developer documentation  
> **Primary source snapshot:** [`main` at `7d11ed435b23`](https://github.com/Akkiraj1234/one-plugin/commit/7d11ed435b239c525bc4cdec25f182a86cfb2b8d)  
> **Preserved source snapshot:** [`new-architecture` at `3d49fa606925`](https://github.com/Akkiraj1234/one-plugin/commit/3d49fa606925d51631a3584d2f786ccc5bb2bc1e)

This document explains the previous MarkDB implementation as it existed in the referenced commits. It preserves the old code's behaviour, architecture, limitations, and the reasons behind its replacement.

It is intended for developers who need to understand the old implementation for maintenance, migration, or historical reference.

This document does not describe the replacement architecture proposed in [ADR 0003](../../adr/0003-markdb-architecture-and-persistence-strategy.md), [ADR 0004](../../adr/0004-FileStream-Architecture-and-Chunk-Based-Storage.md), [ADR 0005](../../adr/0005-markdb-write-ahead-logging-and-recovery-strategy.md), and [ADR 0006](../../adr/0006-markdb-index-management-and-synchronization-strategy.md).

---

## 1. Overview

The old MarkDB implementation was built around individual `.mdb` files.

It provided:

- A factory function that opened or created a MarkDB file.
- A module-level registry that reused opened instances by normalized path.
- Three file backends: `json`, `database`, and `file`.
- In-memory caching inside each backend.
- A dirty flag and an explicit `force_save()` operation in each backend.
- A higher-level `MarkDb` class that exposed hobby-specific operations to the old widgets.

The old implementation did not have a central manager coordinating all database instances. Each backend instance owned its own cached value and dirty state.

The higher-level `MarkDb` class was a hobby data-access wrapper, not a general database manager.

## 2. Source Layout

The implementation was located under `src/core/markdb/`.

| File                 | Responsibility                                              |
| -------------------- | ----------------------------------------------------------- |
| `index.ts`           | Public exports for the factory, backends, errors, and types |
| `markdb.ts`          | `openMarkDB()` factory and instance initialization          |
| `registry.ts`        | Shared registry of opened backend instances                 |
| `parser.ts`          | Common file header creation and validation                  |
| `helper.ts`          | Obsidian adapter resolution, path validation, and file I/O  |
| `markdb-json.ts`     | JSON value backend                                          |
| `markdb-database.ts` | Schema-validated record backend                             |
| `markdb-file.ts`     | Raw text backend                                            |
| `maindb.ts`          | Hobby-specific `MarkDb` wrapper                             |
| `error.ts`           | MarkDB error classes                                        |
| `types.ts`           | Shared formats, storage contexts, and metadata types        |

The implementation also had MarkDB tests under `tests/markdb/`, mainly covering the factory, registry, file backends, validation, and failure cases.

## 3. The Public Factory

The main entry point was `openMarkDB(context, path, options)`, defined in `markdb.ts`.

The public index exported it as both `openMarkDB` and `markdb`:

```ts
export { openMarkDB, openMarkDB as markdb } from './markdb';
```

Despite the `markdb` name, this export was a function alias. It was not a singleton manager object.

### 3.1 Storage Context

The factory accepted an Obsidian `App`, `Vault`, or `DataAdapter` as its storage context.

The helper resolved the context to a `DataAdapter`:

- If the context contained a `vault`, it used `context.vault.adapter`.
- If the context contained an `adapter`, it used `context.adapter`.
- Otherwise, it treated the context itself as the adapter.

The adapter had to provide the required file operations, including `exists()`, `stat()`, `read()`, and `write()`.

This kept file access behind Obsidian's storage API rather than using direct Node.js filesystem calls.

### 3.2 Path Validation

Before opening a file, MarkDB normalized the supplied path:

- Windows separators were converted to forward slashes.
- Repeated separators and `.` path segments were removed.
- Empty paths and absolute paths were rejected.
- Paths containing a `..` segment were rejected.
- The final path had to use the `.mdb` extension.

The resulting path was relative to the vault.

### 3.3 Opening or Creating a File

The factory accepted these options:

```ts
interface MarkDBOptions {
	format: 'json' | 'database' | 'file';
	create?: boolean;
	schema?: RecordSchema;
}
```

The `create` option was opt-in. If a file did not exist and `create` was not `true`, opening failed with a file-not-found error.

For the `database` format, a Zod record schema was required.

The factory followed this sequence:

1. Validate the storage context, path, and options.
2. Resolve the Obsidian data adapter.
3. Normalize the path and verify the `.mdb` extension.
4. Check the shared registry for an already-open instance at that path.
5. If an instance exists, return it when its backend format matches; otherwise, throw a format-mismatch error.
6. Check whether the file exists.
7. Create an initial file only when `create: true` was supplied.
8. Read and validate the common MarkDB header.
9. Construct the backend matching the requested format.
10. Run the backend's `checkHealth()` method.
11. Register the instance only after the health check succeeds.
12. Return the initialized backend.

The registry was keyed by normalized path. It was a module-level map shared by imports of the registry module. It stored the backend instance and its format.

The registry exposed lookup and registration methods, but the old implementation did not expose an unregister or close operation through that registry.

## 4. The `.mdb` File Format

The old implementation stored MarkDB data in text files with a `.mdb` extension.

Every file started with a common HTML-comment header:

```text
<!-- markdb: v1; type: json -->
```

The `type` value was one of:

- `json`
- `database`
- `file`

The header parser returned the parsed version and format, along with the remaining body. The implementation only listed version `1` as supported.

A missing or malformed header produced an invalid-header error. An unsupported version produced an incompatible-version error.

The backend then interpreted the body according to the declared format.

### 4.1 JSON Format

A JSON file stored one JSON-serializable value after the common header.

A newly created JSON file started with an empty object:

```text
<!-- markdb: v1; type: json -->
{}
```

The backend parsed the body using `JSON.parse()` and serialized updates using formatted JSON.

### 4.2 Database Format

The database format stored an array of records as formatted JSON. It also appended a metadata footer:

```text
<!-- markdb: v1; type: database -->
[
    {
        "id": 1,
        "name": "Sketching"
    }
]
<!-- markdb-database-metadata: v1; {"version":1,"recordCount":1} -->
```

The footer recorded the metadata version and record count.

When loading or checking the file, the backend validated that:

- The body contained a JSON array.
- The metadata footer existed and could be parsed.
- The metadata version was supported.
- The record count was a non-negative safe integer.
- The stored record count matched the array length.
- Every record passed the schema supplied when the backend was opened.

The schema was a Zod schema. The backend validated records when loading them and when writing replacement records.

### 4.3 File Format

The file format stored raw text after the common MarkDB header.

The backend did not interpret that text as JSON or as structured records. It read and wrote the body as a string.

Although the helper module also contained binary read/write helpers, the three exported MarkDB backends described here used text content.

The old `FileMarkDB` was a whole-file text store, not the later chunk-based FileStream abstraction.

## 5. How the Backends Worked

All three backends followed the same general model:

- The first read loaded the complete file body into memory.
- Later reads used the cached in-memory value.
- A write or update changed the cached value and marked the backend dirty.
- The change was not written to disk until `force_save()` was called.
- `force_save()` rewrote the complete file content through the Obsidian adapter.
- The dirty flag was cleared only after the write completed successfully.

Each backend maintained its own `loaded` and `dirty` flags.

There was no central dirty-object manager coordinating these flags.

### 5.1 `JsonMarkDB`

`JsonMarkDB` stored one JSON-serializable value.

Its public operations were:

- `read()`: Load the file once and return the cached value.
- `write(value)`: Replace the cached value after checking that it can be serialized as JSON.
- `update(updater)`: Pass the current value to an updater and store the returned value.
- `delete(key)`: Delete a top-level object property or a zero-based array item.
- `force_save()`: Serialize and write the complete JSON file when dirty.
- `checkHealth()`: Validate the header and parse the JSON body.

The backend did not write on each call to `write()`, `update()`, or `delete()`. Those operations changed its in-memory copy until `force_save()` ran.

### 5.2 `DatabaseMarkDB`

`DatabaseMarkDB` stored an array of schema-validated records.

Its public operations were:

- `read()`: Load and validate all records once, then return the cached record array.
- `write(records)`: Replace the complete cached record array after validating every record.
- `update(updater)`: Replace the record array with the updater's result.
- `delete(predicate)`: Remove records for which the predicate returns `true`.
- `force_save()`: Serialize all records, rebuild the metadata footer, and write the complete file.
- `checkHealth()`: Validate the header, records, metadata footer, and supplied schema.

The record array was replaced as a whole when writing. The format did not store individual record changes as separate journal operations.

### 5.3 `FileMarkDB`

`FileMarkDB` stored the body as a raw string.

Its public operations were:

- `read()`: Load and return the cached text body.
- `write(data)`: Replace the cached text body.
- `update(updater)`: Replace the body with the updater's returned string.
- `delete(line)`: Remove a zero-based line from the cached body.
- `force_save()`: Write the complete raw body when dirty.
- `checkHealth()`: Validate that the file has the `file` header.

This backend was a whole-file text store. It did not split content into chunks or expose a logical stream across multiple physical files.

## 6. The Hobby-Specific `MarkDb` Wrapper

The class in `maindb.ts` was named `MarkDb` and provided application-level hobby operations.

This class was separate from the lower-level `MarkDB` factory and backend classes.

It held:

- An Obsidian `Vault`.
- A configurable storage folder path.
- A lazily initialized `DatabaseMarkDB<Hobby>` instance.

The hobby record schema was:

```ts
const hobbySchema = z.strictObject({
	id: z.number().int().positive(),
	name: z.string().trim().min(1).max(100),
	category: z.enum(['hobby', 'skill']),
	description: z.string(),
	unit: z.string(),
	target: z.number(),
});
```

### 6.1 Database Initialization

The wrapper opened the database lazily when an operation first needed it.

It normalized the configured folder path, created missing folders through the vault, and opened:

```text
<storagePath>/hobbies.mdb
```

It used the lower-level factory with:

```ts
{
    format: 'database',
    schema: hobbySchema,
    create: true,
}
```

The wrapper cached the returned `DatabaseMarkDB` instance in its `database` property.

### 6.2 Hobby Operations

The wrapper exposed three domain operations.

#### `loadHobbies()`

- Reads the record array from the database.
- Returns a new array sorted by ascending hobby ID.

#### `createHobby(input)`

- Reads the existing records.
- Calculates the next ID as the current maximum ID plus one.
- Validates the new hobby using `hobbySchema`.
- Writes the updated record array.
- Calls `force_save()` before returning the new hobby.

#### `deleteHobby(id)`

- Reads the existing records.
- Filters out the record with the requested ID.
- Writes the updated record array.
- Calls `force_save()` before returning.

Therefore, the old hobby add/delete flow persisted each user action immediately. It did not wait for a central save scheduler or a shutdown flush.

### 6.3 Changing the Storage Path

`setStoragePath(path)` updated the wrapper's path and set its cached database reference to `undefined`. The next database operation would initialize a backend for the new path.

The registry itself did not provide an unregister operation, so resetting the wrapper's local reference did not remove the previously registered backend from the module-level registry.

## 7. How the Old Application Used MarkDB

In the primary `main` source snapshot, the integration was handled by `AkkiObsidianApp`.

The startup path was:

1. The plugin created `AkkiObsidianApp`.
2. The app loaded plugin settings.
3. `load_markdb()` read the hobby widget's `storagePath` setting, defaulting to `akki/hobbies`.
4. The app created one `MarkDb` wrapper using the vault and that path.
5. The widgets accessed the wrapper through `get_markdb()`.

The hobby manager, planner, and tracker received the same wrapper instance.

The hobby manager used:

- `loadHobbies()`
- `createHobby()`
- `deleteHobby()`

The planner and tracker read the hobby list to render their interfaces.

The hobby tracker in this snapshot was still an in-memory UI prototype: its daily cell click changed a CSS class in the rendered interface. The code shown did not persist those tracking marks through MarkDB.

The app's `save_markdb()` method was intentionally empty. Its comment explained that MarkDb saved each user action immediately. Plugin shutdown called `save_markdb()`, but this did not perform a database flush.

## 8. End-to-End Data Flow

The old hobby creation path can be summarized as:

```text
Hobby widget
    |
    | createHobby(input)
    v
MarkDb (maindb.ts)
    |
    | read existing records
    | validate new hobby
    | replace complete record array
    v
DatabaseMarkDB
    |
    | update in-memory records
    | set dirty = true
    | force_save()
    v
Obsidian DataAdapter
    |
    | write complete .mdb file
    v
Vault storage
```

A later call to `loadHobbies()` read the backend's cached records while the same backend instance remained in use.

The physical file was read again only when a new backend instance had to load it.

## 9. Persistence and Failure Behaviour

The old backends used Obsidian's `DataAdapter` methods for text file access.

A save replaced the complete `.mdb` file content. The helper's `writeContents()` delegated to `adapter.write()`.

The helper documentation explicitly stated that the operation was not guaranteed to be atomic or crash-safe.

The backends did preserve their dirty state when a write failed: `dirty = false` was assigned only after the awaited write completed.

The tests covered this behaviour by forcing a write failure and then verifying that a later successful `force_save()` could still persist the pending data.

However, this did not provide transaction safety or crash recovery.

The old implementation did not provide:

- A write-ahead log (WAL).
- A transaction spanning multiple files or database instances.
- A central save scheduler.
- A central dirty-instance tracker.
- Automatic background persistence across all open backends.
- Chunk-based storage or partial range reads.
- Crash recovery or journal replay.
- A registry-level close/unregister lifecycle.

The presence of a dirty flag and `force_save()` did not make the old implementation a WAL-backed or transaction-safe database manager.

---

## 10. Why the Old Architecture Was Replaced

The old implementation was useful for establishing the initial database API and experimenting with different storage formats. However, several architectural limitations made it unsuitable as the foundation for the growing OnePlugin system.

The replacement was not made because a single function was broken. The problem was the combination of storage compatibility, concurrency, persistence, data consistency, and lifecycle limitations.

### 10.1 Obsidian Sync Compatibility

The old implementation used `.mdb` as its physical file extension.

Although Obsidian can store arbitrary file types, `.mdb` is not a normal Markdown note type.

Obsidian Sync uses selective syncing. By default, it syncs standard vault content and selected attachment types. Other file types require enabling **Sync all other types**.

This creates an additional configuration requirement:

- Users must enable syncing of other file types.
- The setting must be configured separately on each device.
- A user may assume their database is synced even when the custom file type is excluded.
- Database synchronization therefore depends on an additional user setting.

This is not a good default experience for a plugin that stores important user data inside an Obsidian vault.

There is also a difference in conflict handling.

According to the Obsidian Sync documentation:

- Markdown files use a text-based merge process.
- Other file types use a last-modified-wins approach.

This means that when two devices modify the same `.mdb` file before syncing, the latest modified version can replace the earlier version instead of merging the individual data changes.

The original architecture therefore did not fit naturally into Obsidian's default Markdown synchronization behaviour.

The replacement storage direction uses Markdown files with a dedicated `mkdb` code block. This keeps the physical files compatible with Markdown-based vault workflows and allows Obsidian Sync to treat them as Markdown files.

This does not guarantee conflict-free synchronization, but it provides a much better foundation for working with Obsidian's existing file and sync system.

References:

- [Obsidian Sync: Settings and Selective Syncing](https://obsidian.md/help/sync/settings)
- [Obsidian Sync: Conflict Resolution](https://obsidian.md/help/sync/troubleshoot)

### 10.2 Multiple Applications and Concurrent Access

The old architecture allowed multiple applications to access MarkDB, but it did not provide proper coordination for concurrent modifications.

The module-level registry helped avoid duplicate backend instances for the same normalized path within the same JavaScript module context.

However, instance reuse is not the same as concurrency control.

For example, consider two applications creating records at nearly the same time:

```text
Application A                 Application B
     |                             |
     | Read records                | Read records
     |                             |
     v                             v
  [1, 2]                         [1, 2]
     |                             |
     | Generate ID 3               | Generate ID 3
     |                             |
     v                             v
  Write [1, 2, 3]               Write [1, 2, 3]
     |                             |
     v                             v
  Save file                     Save file
```

Both applications can calculate the same next ID because they read the same previous state before either write has completed.

Since the old `DatabaseMarkDB` replaces the complete record array, one update can overwrite another update.

This can result in:

- Lost updates.
- Duplicate generated IDs.
- Unexpected record replacement.
- Inconsistent application state.

The old implementation did not have a central transaction coordinator, write lock, or mutation queue to prevent these operations from conflicting.

The registry reduced duplicate instances within one runtime, but it did not solve simultaneous read-modify-write operations.

### 10.3 Multiple Devices and Stale In-Memory Data

Each backend loaded its file into memory once and reused that cached value.

After loading, it did not automatically reload the file when another device or another independent runtime changed the physical file.

Consider two devices:

```text
Device A                         Device B
   |                                |
   | Load database                  | Load database
   |                                |
   v                                v
 Cached state A                  Cached state B
   |                                |
   | Modify records                 | Modify records
   |                                |
   v                                v
 Save complete file              Save complete file
   |                                |
   +---------- Sync ----------------+
```

Both devices maintain independent in-memory states.

When changes happen before synchronization completes, both devices may save based on different versions of the database.

The old implementation did not provide:

- Cross-device locking.
- Change notifications from the sync layer.
- Automatic cache invalidation.
- Version checks before saving.
- A mechanism to merge logical record changes.
- Conflict resolution at the database-record level.

This creates a risk of lost updates and stale reads.

The problem becomes more significant when multiple users collaborate on the same vault or when the same database is modified from multiple devices.

### 10.4 File Corruption and Incomplete Writes

The old implementation saved data by replacing the complete contents of a `.mdb` file.

The helper used:

```ts
adapter.write(path, contents);
```

The operation was not guaranteed to be atomic or crash-safe.

This creates a possible failure scenario:

1. MarkDB starts writing the complete updated database.
2. The write operation is interrupted or fails.
3. The physical file may be left incomplete or invalid.
4. The next load attempts to parse the damaged content.

Depending on where the write fails, the file may contain:

- An incomplete JSON body.
- A missing database metadata footer.
- An incorrect record count.
- An invalid MarkDB header.
- An incomplete replacement of the previous data.

The existing header and metadata checks can detect several malformed states, but they cannot restore the previous valid database automatically.

The old implementation did not have a write-ahead log or recovery mechanism to preserve and replay pending changes.

This is one of the reasons the replacement architecture separates persistence from the database backend and introduces a dedicated WAL and recovery design.

### 10.5 Whole-File Reads and Writes

The old backends loaded the complete file into memory.

When saving, they also serialized and rewrote the complete file.

For small databases, this was simple and sufficient.

As databases grow, however, this approach becomes increasingly expensive.

For example, updating one record in a database containing thousands of records still required:

1. Keeping the complete record array in memory.
2. Creating or replacing the record array.
3. Serializing the entire array.
4. Rebuilding the metadata footer.
5. Writing the complete file back to storage.

The old system could not read or write only a requested range of the database.

This also made large databases more expensive to update and increased the amount of data involved in each write operation.

The replacement architecture separates logical database access from physical storage so larger datasets can be handled through dedicated storage components.

### 10.6 No Transaction or Recovery Mechanism

The old implementation relied on individual backend saves.

There was no transaction system connecting multiple changes.

For example, when an operation required updating multiple database files, there was no mechanism to guarantee that all changes would be committed together.

If one write succeeded and another failed, the files could represent different application states.

The old implementation also had no mechanism to:

- Record pending operations in a journal.
- Recover interrupted operations after a restart.
- Replay uncommitted changes.
- Confirm a complete transaction.
- Roll back an incomplete transaction.
- Coordinate recovery across multiple database instances.

A simple dirty flag only indicated that a backend had unsaved changes. It did not provide transaction guarantees.

The replacement architecture separates database management from persistence and gives the persistence layer responsibility for handling write operations and recovery.

### 10.7 Limited Database Lifecycle Management

The old registry stored opened instances in a module-level map.

It supported lookup and registration, but did not provide a complete instance lifecycle.

In particular:

- There was no registry-level unregister operation.
- There was no centralized close operation.
- There was no manager coordinating pending changes before closing instances.
- Changing a wrapper's storage path only cleared its local database reference.
- Previously registered instances could remain in the registry.

The preserved `new-architecture` snapshot also included a `FakeMarkDb` adapter whose `close()` method was a no-op compatibility method.

The replacement architecture gives the central manager ownership of database instances and their lifecycle.

### 10.8 Application-Specific Database Wrapper

The old `MarkDb` class in `maindb.ts` was tied to hobby management.

It exposed methods such as:

```ts
loadHobbies();
createHobby();
deleteHobby();
```

This was useful for the initial Hobby Manager, but it was not a general-purpose database API.

Adding more applications would require additional domain-specific methods or additional wrapper classes.

This also mixed two responsibilities:

- General database storage and persistence.
- Application-specific business logic.

The replacement architecture separates these responsibilities. MarkDB manages databases, while applications define their own data models and operations.

### 10.9 No Central Save Coordination

Each backend owned its own dirty flag and `force_save()` method.

The application wrapper directly decided when to save.

For example, `createHobby()` and `deleteHobby()` both called `force_save()` immediately after modifying the record array.

This meant that saving was controlled by individual application operations rather than by a central manager.

The old system had no shared scheduler to:

- Collect pending changes across databases.
- Coordinate save operations.
- Avoid duplicate save cycles.
- Prioritize pending writes.
- Flush all pending changes during shutdown.

This became a limitation as the number of databases and applications increased.

The replacement architecture introduces central mutation tracking and save coordination.

## 11. Summary of the Main Problems

| Problem                  | Old implementation                                             | Replacement direction                                                        |
| ------------------------ | -------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Obsidian Sync            | Custom `.mdb` extension requires additional sync configuration | Markdown-compatible storage                                                  |
| Concurrent modifications | No transaction or write coordination                           | Centralized mutation and persistence coordination                            |
| Multiple devices         | Independent cached states and no cache invalidation            | Centralized data access within each runtime and dedicated persistence design |
| File corruption          | Full-file writes without crash-safe guarantees                 | WAL and recovery architecture                                                |
| Large databases          | Complete file reads and writes                                 | Chunk-based physical storage                                                 |
| Database lifecycle       | Registry lookup and registration only                          | Centralized instance lifecycle management                                    |
| Application API          | Hobby-specific wrapper                                         | Restricted general-purpose database API                                      |
| Save coordination        | Backend-level `force_save()`                                   | Centralized save management                                                  |
| Recovery                 | No journal or replay mechanism                                 | Dedicated recovery component                                                 |

## 12. Relationship to the Replacement Architecture

The replacement architecture proposed in [ADR 0003](../../adr/0003-markdb-architecture-and-persistence-strategy.md) makes MarkDB a centralized manager that owns database instances and coordinates mutation tracking, application access, and persistence.

That is a different responsibility boundary from the old code.

| Area               | Old implementation                 | Replacement architecture                |
| ------------------ | ---------------------------------- | --------------------------------------- |
| Main entry point   | `openMarkDB()` factory             | Central MarkDB manager                  |
| Instance reuse     | Module-level map keyed by path     | Manager-owned instance registry         |
| Application layer  | Hobby-specific `MarkDb` wrapper    | Restricted database API                 |
| Mutation state     | Private dirty flag in each backend | Central mutation tracking               |
| Saving             | Backend-level `force_save()`       | Central save coordination               |
| Data access        | Backend-local cached value         | Shared MarkDB in-memory state           |
| Persistence        | Whole-file adapter writes          | Dedicated persistence components        |
| Recovery           | Not implemented                    | Defined by separate WAL/recovery design |
| Large-file storage | One complete text file per backend | Separate ChunkStream storage design     |

The table compares the documented designs. It does not claim that every part of the replacement architecture has already been implemented.

## 13. Tests

The historical implementation included tests in:

- `tests/markdb/core.test.ts` — storage-context resolution, path validation, registry behaviour, header parsing, factory validation, instance reuse, and registration behaviour.
- `tests/markdb/backends.test.ts` — caching, JSON operations, record validation, metadata checks, raw text operations, saves, and failed-write behaviour.
- `tests/markdb/errors.test.ts` — error class behaviour.

These tests describe the tested behaviour of the old implementation.

They do not establish guarantees that were not implemented, such as atomic writes, transaction safety, or crash recovery.

## 14. Source References

The following links are pinned to the primary `main` commit so they remain readable after the old implementation is removed from the branch.

### Core MarkDB

- [MarkDB public exports](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/core/markdb/index.ts)
- [MarkDB factory](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/core/markdb/markdb.ts)
- [Instance registry](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/core/markdb/registry.ts)
- [Header parser](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/core/markdb/parser.ts)
- [Storage helpers](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/core/markdb/helper.ts)
- [JSON backend](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/core/markdb/markdb-json.ts)
- [Database backend](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/core/markdb/markdb-database.ts)
- [File backend](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/core/markdb/markdb-file.ts)
- [Hobby-specific wrapper](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/core/markdb/maindb.ts)
- [MarkDB errors](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/core/markdb/error.ts)
- [MarkDB types](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/core/markdb/types.ts)

### Application Integration

- [Application integration](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/core/app.ts)
- [Plugin startup and shutdown](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/main.ts)
- [Hobby widget integration](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/widgets/hobby/index.ts)
- [Hobby manager UI and write calls](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/src/widgets/hobby/hobby_manager.ts)

### Tests

- [MarkDB core tests](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/tests/markdb/core.test.ts)
- [MarkDB backend tests](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/tests/markdb/backends.test.ts)
- [MarkDB error tests](https://github.com/Akkiraj1234/one-plugin/blob/7d11ed435b239c525bc4cdec25f182a86cfb2b8d/tests/markdb/errors.test.ts)

### Preserved Implementation

The [preserved `new-architecture` snapshot](https://github.com/Akkiraj1234/one-plugin/commit/3d49fa606925d51631a3584d2f786ccc5bb2bc1e) also contains the old MarkDB backend files.

In that snapshot, the runtime wraps the hobby-specific `MarkDb` with `FakeMarkDb`; its `close()` method is a no-op compatibility method.

Use the pinned commit rather than the branch name when referring to that temporary state.

---

This document records the old implementation as it existed. Future development should follow the proposed replacement ADRs rather than treating the old code as the specification. See [MarkDB Architecture](../Architecture/MARKDB.md) for the current navigation entry point.
