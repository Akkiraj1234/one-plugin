# DirtyObject API reference

`DirtyObject<T>` is a public tracked-state utility exported from `@modules`. It wraps a structured-cloneable object in a recursive proxy, reports successful mutations, serializes protected asynchronous operations, and creates persistence snapshots.

Settings use the same tracking behavior internally: `context.setting.getSetting()` returns the mutable tracked settings proxy, not a `DirtyObject` instance. Application code should mutate the settings object normally and must not call DirtyObject methods on it. Use this page when importing `DirtyObject` directly.

```ts
import { DirtyObject, safeDirty } from '@modules';
import type { DirtyChange, SharedProxyState } from '@modules';
```

## Public surface

| API | Returns | Purpose |
| --- | --- | --- |
| `new DirtyObject(value, onChange?)` | `DirtyObject<T>` | Clone the initial object and create a tracked working proxy. |
| `get()` | `T` | Return the root mutable proxy. |
| `safeDirty(callback)` | `Promise<R>` | Run a synchronous or asynchronous callback under the object's mutex. |
| `safeDirty(proxy, callback)` | `Promise<R>` | Run a callback under the mutex when only the proxy is available. |
| `isDirty` | `boolean` | Report whether the current version differs from the clean version. |
| `version` | `number` | Report the mutation version. |
| `markClean()` | `Promise<void>` | Mark the current state clean without external persistence. |
| `holly()` | `Promise<void>` | Alias for `markClean()`. |
| `getSnapshot()` | `Promise<Readonly<T>>` | Return an independent, deeply frozen snapshot of current state. |
| `getSavedSnapshot()` | `Readonly<T>` | Return a clone of the last saved or manually cleaned snapshot. |
| `save(persist)` | `Promise<void>` | Pass a frozen snapshot to persistence and mark it clean after success. |

The exported `DirtyChange` and `SharedProxyState` types describe internals used by the callback and proxy coordination. `SharedProxyState` is not intended to be constructed or modified by application code.

## Construction and tracked values

The constructor clones `value`, so later mutations through the proxy do not modify the original input. The initial state is clean and the initial saved snapshot is a clone of the input.

```ts
interface Profile {
	name: string;
	tags: string[];
}

const initial: Profile = {
	name: 'Sam',
	tags: ['one'],
};

const dirty = new DirtyObject(initial);
const state = dirty.get();

state.name = 'Alex';
state.tags.push('two');

console.log(initial.name); // Sam
console.log(dirty.isDirty); // true
```

Only successful changes through the proxy are tracked. Assigning the same value or deleting a missing property does not increment the version. Nested supported objects and arrays share the root object's tracking state.

The input must be compatible with the platform's `structuredClone` operation. Recursive proxy tracking supports plain objects, null-prototype objects, and standard arrays. Class instances and built-ins such as `Map` and `Set` can be cloned by the platform but are not recursively proxied for nested mutation tracking.

## `get()`

Returns the same root proxy on repeated calls. The proxy supports normal property reads, assignments, deletion, nested access, array operations, and property-definition operations.

Synchronous mutations do not acquire the mutex:

```ts
const state = dirty.get();
state.name = 'Alex';
```

Use `safeDirty()` when a read or mutation must remain consistent across an `await`. Do not expose the proxy's internal helper properties; names such as `___getOrignal`, `___matchProxy`, and `___getState` are implementation details.

## `safeDirty(callback)`

Runs the callback while holding the object's shared FIFO mutex. The callback receives the root proxy and may return a value or promise. The lock remains held until an asynchronous callback resolves or rejects, so other protected operations wait.

```ts
const result = await dirty.safeDirty(async (state) => {
	state.name = await loadName();
	return state.name;
});
```

The standalone `safeDirty(proxy, callback)` form has the same behavior when the caller has a root proxy instead of the `DirtyObject` instance:

```ts
await safeDirty(dirty.get(), async () => {
	await refreshRelatedData();
});
```

Passing a value that is not a DirtyObject proxy throws a `TypeError`. The mutex also protects `save()`, `markClean()`, and `getSnapshot()`. Direct proxy mutations performed outside protected operations do not wait for or acquire the mutex.

## `isDirty` and `version`

`isDirty` is true when the current mutation version differs from the clean version. `version` increments after each successful tracked mutation, including nested assignments, deletions, and property-definition changes.

A change can leave the object dirty even when the value is later changed back to its previous value. Marking or saving the object clean updates the clean version.

## Snapshots

### `getSnapshot()`

Returns a promise for an independent, recursively frozen snapshot of the current state. It runs under the mutex, so it does not overlap another protected operation. The returned snapshot is safe to pass to persistence code and cannot be mutated.

### `getSavedSnapshot()`

Returns a clone of the most recently saved snapshot, or the snapshot created by `markClean()`. It does not acquire the mutex, so use `getSnapshot()` or `safeDirty()` when a consistent concurrent read is required.

## Cleaning state

`markClean()` updates the saved snapshot and clean version to the current state but does not write to external storage:

```ts
await dirty.markClean();
console.log(dirty.isDirty); // false
```

`holly()` is a public alias retained for compatibility. New code should use `markClean()`.

## `save(persist)`

`save()` obtains the mutex, creates a frozen snapshot, and passes it to the supplied callback. It updates the saved snapshot and clean version only after the callback resolves successfully:

```ts
try {
	await dirty.save(async (snapshot) => {
		await storage.write(snapshot);
	});
} catch (error) {
	// The error is propagated; the object remains dirty.
}
```

The callback receives a snapshot, not the mutable proxy. If persistence fails, the error is propagated and the previous saved snapshot and clean state are retained. Use `safeDirty()` around asynchronous reads or mutations that must be coordinated with saving.

## `DirtyChange`

The optional constructor callback runs synchronously after each successful proxy mutation:

```ts
const changes: DirtyChange[] = [];

const dirty = new DirtyObject(
	{ profile: { name: 'Sam' } },
	(change) => changes.push(change),
);

dirty.get().profile.name = 'Alex';

console.log(changes[0]);
// {
//   target: { name: 'Alex' },
//   path: ['profile', 'name'],
//   operation: 'set'
// }
```

`path` contains the complete property path from the root. `operation` is `set`, `delete`, or `define`. The callback is synchronous; if it throws, that error propagates to the mutation caller.

## Related documentation

- [DirtyObject guide](../guides/dirty-object.md) — short practical usage examples.
- [Settings API](settings.md) — explains the tracked settings proxy exposed through application context.
- [Utilities API](utilities.md) — related cloning, freezing, equality, and mutex utilities.
