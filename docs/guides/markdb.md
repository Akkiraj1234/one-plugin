# MarkDB guide

Use the `markdb` capability from the application context:

```ts
const database = await context.markdb.create('focus-notes');
await database.write('First note');
await database.insert(0, 'Today: ');
await database.flush();
await context.markdb.close(database);
```

The manager methods are `open(name)`, `create(name, type?)`, `close(databaseOrName)`, and `delete(databaseOrName)`. The supported type is `text`. Names may contain only letters, numbers, `_`, and `-`.

Database handles support `read(start?, length?)`, `write(value)`, `replace(start, length, value)`, `insert(offset, value)`, `delete(offset, length)`, `onChange(listener)`, and `flush()`.

Offsets and lengths are UTF-8 bytes. A range cannot split a multi-byte character. Mutations are pending in memory until the shared save schedule runs; call `flush()` when the operation must await persistence. `close()` flushes before releasing a handle. `delete()` removes the database and its stored files, so treat it as destructive.

Keep change listeners small and non-throwing: listeners run synchronously during mutation, and a thrown error propagates to the mutation caller.

Do not access `MarkDb`, `FileStream`, `IndexManager`, WAL state, `pendingValue`, or other manager/handle internals from application code. See the [API reference](../api/markdb.md).
