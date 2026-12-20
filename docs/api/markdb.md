<!-- markdownlint-disable MD010-->

# MarkDB API reference

Import supported exports from the build-compatible `@/modules` barrel:

```ts
import {
	MarkDbError,
	type MarkDbApplicationApi,
	type ReadBytesResult,
	type ReadContinuation,
	type StreamPosition,
} from '@/modules';
```

Applications normally use `context.markdb`, not a directly constructed manager. The API is:

| Export/operation                                        | Supported purpose                                                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `MarkDbApplicationApi`                                  | Type of the context capability: `open`, `create`, `close`, `delete`.                                    |
| `MarkDbError`, `MarkDbErrorCode`, `MarkDbErrorOptions`  | Stable MarkDB error class, error-code union, and optional cause metadata.                               |
| `FileStream`                                            | Lower-level chunk-backed stream export; use only when a lower-level integration explicitly requires it. |
| `ReadBytesResult`, `ReadContinuation`, `StreamPosition` | Types for the lower-level stream API.                                                                   |
| `normalizeStorageDirectory`, `encodeText`, `decodeText` | Exported storage helpers; they do not replace the manager lifecycle.                                    |

## Manager operations

`MarkDbApplicationApi` is the capability delivered through
`ApplicationContext.markdb`:

| Method                   | Returns                   | Behavior                                                                                                                  |
| ------------------------ | ------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `open(name)`             | `Promise<MarkDbDatabase>` | Opens an existing text database, or returns the already-open handle. Throws `NOT_FOUND` when its metadata does not exist. |
| `create(name, type?)`    | `Promise<MarkDbDatabase>` | Creates a database and returns its handle. The only supported type is `text`; duplicate names throw `ALREADY_EXISTS`.     |
| `close(databaseOrName)`  | `Promise<void>`           | Flushes and releases an open handle. Accepts a handle or database name.                                                   |
| `delete(databaseOrName)` | `Promise<void>`           | Closes the database and removes its stored files. Treat this as destructive.                                              |

`MarkDbDatabase` is the returned text-database handle. It is returned by the
public manager methods even though the concrete class is not separately
re-exported from the module barrel.

## Returned database handle

| Method/property                 | Returns               | Behavior                                                                                          |
| ------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------- |
| `name`                          | `string`              | Database name.                                                                                    |
| `type`                          | `'text'`              | Database type.                                                                                    |
| `read(start?, length?)`         | `Promise<string>`     | Reads a UTF-8 byte range; omitted arguments read the current content.                             |
| `write(value)`                  | `Promise<void>`       | Replaces the complete pending value.                                                              |
| `replace(start, length, value)` | `Promise<void>`       | Replaces a UTF-8 byte range. Ranges may not split a character.                                    |
| `insert(offset, value)`         | `Promise<void>`       | Inserts text at a UTF-8 byte offset.                                                              |
| `delete(offset, length)`        | `Promise<void>`       | Deletes a UTF-8 byte range.                                                                       |
| `onChange(listener)`            | `() => void`          | Registers a synchronous mutation listener and returns an unsubscribe function.                    |
| `flush()`                       | `Promise<void>`       | Persists the pending value before resolving.                                                      |
| `isDirty`                       | `boolean`             | Indicates whether a pending value has not been persisted.                                         |
| `pendingValue`                  | `string \| undefined` | Current pending value, when one exists. This is diagnostic state; prefer normal database methods. |

Mutations are held in memory and scheduled for shared persistence. Use
`flush()` when the caller must await persistence. Change listeners run during
the mutation and a thrown listener error propagates to the mutation caller.

## Lower-level `FileStream`

`FileStream` is an explicitly exported lower-level read abstraction. Prefer the
database handle for application data. It requires an Obsidian `DataAdapter` and
a relative storage root:

```ts
const stream = new FileStream(app.vault.adapter, 'OnePlugin/database/example');
await stream.initialize();
const text = await stream.readString(0, 100);
```

| API                                      | Returns                    | Behavior                                                                                    |
| ---------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------- |
| `new FileStream(adapter, root)`          | `FileStream`               | Creates a stream bound to a storage root.                                                   |
| `initialize()`                           | `Promise<void>`            | Creates/discovers storage components and loads the physical index. Safe to call repeatedly. |
| `readBytes(position?, length?)`          | `Promise<ReadBytesResult>` | Reads a UTF-8 byte range and reports an incomplete trailing sequence separately.            |
| `readString(position?, characterCount?)` | `Promise<string>`          | Reads Unicode code points from a UTF-8 byte position and decodes them.                      |
| `writeBytes(position, data, shift?)`     | `Promise<void>`            | Declared lower-level write operation; currently unfinished and not a supported persistence contract. |
| `writeString(position, data, shift?)`    | `Promise<void>`            | Declared lower-level text write operation; currently unfinished and not a supported persistence contract. |

`StreamPosition` is either a logical byte offset or a chunk position with a
`chunkId` and byte `offset`. `ReadBytesResult` contains `bytes` and either a
`ReadContinuation` or `null`; the continuation supplies bytes needed to finish
an incomplete UTF-8 sequence. Invalid ranges and invalid UTF-8 produce
`MarkDbError` failures.

```ts
type StreamPosition = number | { chunkId: string; offset: number };

interface ReadBytesResult {
	bytes: Uint8Array;
	continuation: ReadContinuation | null;
}

interface ReadContinuation {
	length: number;
	bytes: Uint8Array;
	remove_length: number;
}
```

When `continuation` is present, the requested byte range ended in the middle
of a UTF-8 character. Use its `bytes` to complete decoding and remove
`remove_length` trailing bytes from the original range before combining the
parts. `length` is the number of continuation bytes fetched from the logical
stream.

The active `FileStream` source exposes read methods and declares
`writeBytes()`/`writeString()`, but the write methods are unfinished and do not
provide a supported persistence contract. The database handle therefore
remains the intended application API, and this page does not promise direct
stream writes.

## Errors and helpers

`MarkDbError` has a stable `code` and optional `cause`. Handle error branches by
code rather than parsing messages:

| Code                    | Meaning                                                      |
| ----------------------- | ------------------------------------------------------------ |
| `INVALID_ARGUMENT`      | A name, path, range, or value is invalid.                    |
| `INVALID_STATE`         | The operation is not valid for the current lifecycle state.  |
| `ALREADY_EXISTS`        | A database or storage resource already exists.               |
| `NOT_FOUND`             | The requested database or storage resource is missing.       |
| `IO_ERROR`              | The Obsidian storage adapter failed.                         |
| `CORRUPTED_DATA`        | Stored data does not satisfy its format.                     |
| `RECOVERY_FAILED`       | Recovery could not restore a consistent state.               |
| `UNSUPPORTED_OPERATION` | The requested operation is not implemented for the resource. |

The class constructor is `new MarkDbError(message, code, options?)`. The static
factories create errors with the corresponding code:
`invalidArgument`, `invalidState`, `alreadyExists`, `notFound`, `io`,
`corruptedData`, `recoveryFailed`, and `unsupported`. The `io` and
`recoveryFailed` factories may receive an underlying error as `cause`.

`normalizeStorageDirectory`, `encodeText`, and `decodeText` are exported
helpers for lower-level integrations. They do not create databases or replace
MarkDB lifecycle management.

The current source has an implementation mismatch worth knowing about:
`MarkDbDatabase` calls `FileStream.read()` and `FileStream.write()`, while the
active `FileStream` class declares `readBytes()` and `readString()` and only
declares unfinished `writeBytes()` and `writeString()` methods. TypeScript
currently reports this mismatch. The public handle shape above reflects the
source contract, but this issue requires a separate source change and is
intentionally not hidden by the API docs.

The manager and database handle operations are also shown in the [MarkDB guide](../guides/markdb.md). Internal manager lifecycle methods and state are not part of the application contract.
