# MarkDB API

Applications access MarkDB through `context.markdb`, whose type is the restricted `MarkDbApplicationApi`. It exposes database operations, not manager initialization, shutdown, or persistence internals.

## Open or Create a Database

The manager API is:

| Method                   | Behavior                                                                                                             |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `open(name)`             | Opens an existing database; rejects if it does not exist. Reuses an already-open handle for that name.               |
| `create(name, type?)`    | Creates and opens a database. The only supported type is `text`, which is also the default. Rejects duplicate names. |
| `close(databaseOrName)`  | Flushes and closes an open database. Closing a name that is not open is a no-op.                                     |
| `delete(databaseOrName)` | Closes and removes the database and its stored files. This is destructive.                                           |

`open()` and `create()` accept database names made from letters, numbers, underscores, and hyphens. Use that format consistently with every operation. The default database named `oneplugin` is reserved for plugin use by convention, but the current API does not prevent an application from opening or changing it.

```ts
const database = await context.markdb.create('focus-timer');
await database.write(JSON.stringify({ sessions: [] }));

const existing = await context.markdb.open('focus-timer');
const contents = await existing.read();
await context.markdb.close(existing);
```

Use the application-facing API from [Application Context](./application-context.md); do not construct or shut down the internal MarkDB manager yourself.

## Database Handle

`open()` and `create()` return a `MarkDbDatabase` handle with these operations:

| Method                          | Behavior                                                                               |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| `read(start?, length?)`         | Reads text from a logical byte offset; omitted `start` begins at byte zero.            |
| `write(value)`                  | Replaces the complete text contents.                                                   |
| `replace(start, length, value)` | Replaces a byte range with text.                                                       |
| `insert(offset, value)`         | Inserts text at a byte offset.                                                         |
| `delete(offset, length)`        | Deletes a byte range from the text. This is not the manager's database-removal method. |
| `onChange(listener)`            | Subscribes to mutations and returns an unsubscribe function.                           |
| `flush()`                       | Persists pending changes immediately.                                                  |

Offsets and lengths are UTF-8 bytes, not JavaScript character counts or UTF-16 indices. A range must start and end on valid UTF-8 character boundaries; out-of-range or split-character ranges are rejected. For example, an emoji may occupy multiple bytes, so do not calculate storage offsets using `string.length`.

```ts
const notes = await context.markdb.create('focus-notes');
const unsubscribe = notes.onChange(() => {
	console.log('Database contents changed');
});

await notes.write('First note');
await notes.insert(0, 'Today: ');
await notes.flush();

unsubscribe();
await context.markdb.close(notes);
```

Mutation calls update the in-memory pending value and schedule persistence. The manager schedules a save up to 1.5 seconds after the first pending mutation; later mutations do not reset an already scheduled timer. Use `flush()` when the application needs to wait for persistence, or `close()` which flushes before releasing the handle. Persistence failures reject `flush()` and `close()`; handle them at the operation boundary.

Change listeners run synchronously during a mutation. If a listener throws, the error propagates to the mutation caller and prevents that call from reaching its normal save-scheduling step. Keep listeners small and non-throwing; if work may fail, catch and handle that failure inside the listener.

## API Boundary

The supported manager surface is limited to `open`, `create`, `close`, and `delete`. Although the returned class has other public-looking members, fields and helpers such as `pendingValue`, `isDirty`, `markSaved()`, and `persistValue()` are implementation details; applications should not depend on them. The manager's own `initialize()`, `flushSave()`, and `closeManager()` methods are also internal lifecycle operations.

See [MarkDB implementation](../../../src/core/markdb/maindb.ts) for source details and [Application Development](./application-development.md) for how to register an application that uses this API.
