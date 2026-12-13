# MarkDB guide

Use the `markdb` capability from the application context. The API reference
owns the complete method, return-value, and error contract; this page shows a
normal application workflow.

```ts
const database = await context.markdb.create('focus-notes');

try {
	await database.write('First note');
	await database.insert(0, 'Today: ');
	await database.flush();
} finally {
	await context.markdb.close(database);
}
```

Use stable names containing only letters, numbers, `_`, and `-`. MarkDB uses
UTF-8 byte offsets for range operations, so do not calculate offsets as if every
JavaScript character were one byte.

Call `flush()` when the caller must wait for persistence. `close()` flushes an
open handle before releasing it. `delete()` removes the database and its
stored files; use it only when that destructive operation is intended.

Keep `onChange()` listeners small and unsubscribe them when the owning
application is destroyed. Do not access `MarkDb`, `FileStream`, `IndexManager`,
WAL state, or other storage internals from application code.

For the full handle and error contract, read the [MarkDB API reference](../api/markdb.md).
For ownership and persistence design, read [MarkDB architecture](../architecture/markdb.md).
