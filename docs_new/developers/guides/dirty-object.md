<!-- markdownlint-disable MD010 -->

# DirtyObject

[DirtyObject](../architecture/DIRTY-OBJECT.md) wraps a mutable object in a proxy and tracks changes made through it. It can be used independently of [OnePlugin settings](./settings.md) for change tracking, snapshots, and callback-based persistence.

## Create and Update

Pass an object to the constructor, then use `get()` to access and mutate the managed copy.

```ts
import { DirtyObject } from '@/utils';

const dirty = new DirtyObject({
	profile: { name: 'Sam' },
	tags: ['work'],
});

const data = dirty.get();

data.profile.name = 'Alex';
data.tags.push('personal');

console.log(dirty.isDirty); // true
```

The constructor clones the input, so changes to the original object are not tracked. Nested plain objects, null-prototype objects, and standard arrays are recursively tracked when accessed through the proxy.

> [!NOTE]
> Mutations must go through the proxy returned by `get()` or the callback passed to `safeDirty()`. Changes made through unwrapped references are not tracked.

### Change Callback

An optional callback receives information about each successful tracked mutation.

```ts
const dirty = new DirtyObject({ enabled: true }, (change) => {
	console.log(change.path, change.operation);
});
```

`DirtyChange` contains:

- `target`: The object on which the mutation occurred.
- `path`: Property keys identifying the mutation's location from the root.
- `operation`: The operation type — `set`, `delete`, or `define`.

The callback runs synchronously after the mutation. Its type is exported from `@/utils`.

> [!CAUTION]
> If the callback throws an error, that error propagates to the mutation caller. The mutation may already have been applied.

## Persist Changes

`DirtyObject` does not choose a storage system or schedule saves. Pass a persistence callback to `save()`.

```ts
await dirty.save(async (snapshot) => {
	await storage.write(snapshot);
});

console.log(dirty.isDirty); // false after a successful save
```

The callback receives an independent, deeply frozen snapshot.

- Successful persistence updates the saved snapshot and clean version.
- Failed persistence rethrows the error and leaves the previous saved state unchanged.
- Changes made during persistence remain dirty and can be saved separately.

> [!IMPORTANT]
> `save()` does not automatically retry failed operations. The caller is responsible for handling persistence errors.

### Snapshots and Clean State

Use the following methods to access or update snapshots:

| Method               | Description                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------- |
| `getSnapshot()`      | Returns an immutable snapshot of the current data.                                       |
| `getSavedSnapshot()` | Returns an immutable copy of the last saved or manually cleaned state.                   |
| `markClean()`        | Updates the saved snapshot and marks the current version as clean without persisting it. |

```ts
const current = await dirty.getSnapshot();
const lastSaved = dirty.getSavedSnapshot();

await dirty.markClean();
```

> [!WARNING]
> `markClean()` does not save data to external storage. Use it only when the current state is already persisted or intentionally accepted.

## Coordinate Async Work

Use `safeDirty()` when an operation reads or modifies managed data across `await` boundaries.

```ts
await dirty.safeDirty(async (data) => {
	const result = await loadProfile();
	data.profile.name = result.name;
});
```

`safeDirty()` holds a shared mutex until the callback completes. Protected operations are serialized with:

- Other `safeDirty()` calls
- `save()`
- `getSnapshot()`
- `markClean()`

> [!CAUTION]
> Direct synchronous mutations through `get()` do not acquire the mutex. They can occur while a protected operation is running, including during persistence. Use `safeDirty()` when operation ordering matters.

### Internal Proxy Helpers

The proxy exposes three internal helper functions:

| Function               | Return value       | Purpose                                                                                                                       |
| ---------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `___getOrignal()`      | `Readonly<T>`      | Returns a deeply frozen clone of the object wrapped by the current proxy.                                                     |
| `___matchProxy(other)` | `boolean`          | Compares the wrapped object with another value using structural equality. Compatible proxies are unwrapped before comparison. |
| `___getState()`        | `SharedProxyState` | Returns the shared internal state, including the mutex, version counters, and change callback.                                |

These helpers are available on nested proxies as well. For nested proxies, `___getOrignal()` and `___matchProxy()` operate on the nested object rather than the root object.

> [!WARNING]
> These are internal implementation helpers, not public application APIs. Avoid depending on them directly. `___getState()` exposes mutable internal state and should not be modified by consumers.

## Supported Data and Limits

- The root value must be an object supported by `structuredClone()`.
- Nested plain objects, null-prototype objects, and standard arrays are recursively tracked.
- Class instances and built-in objects such as `Map` and `Set` are not recursively tracked.
- Snapshots are independent, deeply frozen clones.
- Changes made outside the managed proxy are not tracked.
- Persistence, retries, and save scheduling are the caller's responsibility.

## References

- [DirtyObject implementation](../../../src/utils/dirtyObj.ts)
- [Utility functions](../../../src/utils/utils.ts)
- [Application Settings guide](./settings.md)
