<!-- markdownlint-disable MD010-->

# DirtyObject API reference

`DirtyObject<T>` is a public tracked-state utility exported from `@/modules`. It wraps structured-cloneable object data in a recursive proxy, reports successful mutations, serializes protected asynchronous operations, and creates persistence snapshots.

Settings use the same tracking behavior internally: `context.setting.getSetting()` returns the mutable tracked settings proxy, not a `DirtyObject` instance. Mutate settings directly and do not call `DirtyObject` methods on that proxy.

```ts
import { DirtyObject, safeDirty } from '@/modules';
import type { DirtyChange, SharedProxyState } from '@/modules';
```

## Public surface

| API                                    | Returns                | Purpose                                                                   |
| -------------------------------------- | ---------------------- | ------------------------------------------------------------------------- |
| `new DirtyObject<T>(value, onChange?)` | `DirtyObject<T>`       | Clone object data and create a tracked working proxy.                     |
| `dirty.get()`                          | `T`                    | Return the root mutable proxy.                                            |
| `dirty.safeDirty(callback)`            | `Promise<R>`           | Run a callback with the root proxy while holding the object's mutex.      |
| `safeDirty(proxy, callback)`           | `Promise<R>`           | Run a callback while holding the mutex associated with a root proxy.      |
| `dirty.isDirty`                        | `boolean`              | Report whether the mutation version differs from the clean version.       |
| `dirty.version`                        | `number`               | Report the current mutation version.                                      |
| `dirty.markClean()`                    | `Promise<void>`        | Clone the current state into the saved snapshot and mark it clean.        |
| `dirty.holly()`                        | `Promise<void>`        | Compatibility alias for `markClean()`.                                    |
| `dirty.getSnapshot()`                  | `Promise<Readonly<T>>` | Return an independent, deeply frozen snapshot of current state.           |
| `dirty.getSavedSnapshot()`             | `Readonly<T>`          | Return an independent, frozen copy of the last saved or cleaned snapshot. |
| `dirty.save(persist)`                  | `Promise<void>`        | Persist a frozen snapshot, then mark that snapshot clean after success.   |

`T` must be an object type. `DirtyChange` is used by the optional constructor callback. `SharedProxyState` describes proxy coordination internally and should not be constructed or modified by application code.

## Construction and tracked values

The constructor clones `value` with `structuredClone()`. Mutations made through the proxy do not change the constructor input.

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

The initial state and initial saved snapshot are clean. The input and working state must support the platform's `structuredClone` implementation.

Recursive mutation tracking supports plain objects, null-prototype objects, and standard arrays. Class instances and built-ins such as `Date`, `Map`, and `Set` may be cloneable, but nested changes inside unsupported values are not recursively proxied.

## `get()`

Returns the same root proxy on repeated calls. The proxy supports normal reads, assignments, deletions, nested access, array operations, and property definition:

```ts
const state = dirty.get();
state.name = 'Alex';
delete state.optionalField;
```

Assigning with `Object.is()`-equal data is ignored. Deleting a missing property is ignored. A successful assignment to a different value, nested mutation, deletion, or property definition increments `version`.

`Object.defineProperty()` is considered successful when `Reflect.defineProperty()` returns `true`, and the mutation callback is notified. It may increment `version` even when the descriptor does not appear to change.

Synchronous mutations do not acquire the mutex. Use `safeDirty()` for operations that read or mutate the proxy across asynchronous boundaries.

Do not access or expose internal properties such as `___getOrignal`, `___matchProxy`, or `___getState`; they are implementation details.

## `safeDirty(callback)`

The instance form holds the object's shared FIFO mutex and passes the root proxy to the callback:

```ts
const result = await dirty.safeDirty(async (state) => {
	state.name = await loadName();
	return state.name;
});
```

The callback signature is:

```ts
(state: T) => R | Promise<R>;
```

It can be synchronous or asynchronous and can return any value. The lock remains held until the returned promise resolves or rejects. If the callback throws or rejects, `safeDirty()` rejects with the original error and releases the lock.

### Standalone `safeDirty(proxy, callback)`

Use this form when a caller has the root proxy but not the `DirtyObject` instance:

```ts
await safeDirty(dirty.get(), async () => {
	await refreshRelatedData();
});
```

The standalone callback receives no arguments; close over the proxy if the callback needs it:

```ts
const proxy = dirty.get();

await safeDirty(proxy, async () => {
	proxy.name = await loadName();
});
```

The standalone callback signature is:

```ts
() => R | Promise<R>;
```

Passing a value that is not a `DirtyObject` proxy throws `TypeError` synchronously.

The mutex also protects `save()`, `markClean()`, and `getSnapshot()`. Direct proxy mutations outside a protected operation do not acquire or wait for the mutex.

## `isDirty` and `version`

`isDirty` is `true` when `version !== cleanVersion`.

`version` increments after successful tracked mutations. It is not a clean-state checksum: changing a value back to an earlier value leaves the object dirty, and only a successful save or `markClean()` updates `cleanVersion`.

```ts
const state = dirty.get();
state.value = 2;
state.value = 1;

console.log(dirty.version); // 2
console.log(dirty.isDirty); // true
```

## `getSnapshot()`

Returns an independent, recursively frozen snapshot of the current working state:

```ts
const snapshot = await dirty.getSnapshot();

console.log(Object.isFrozen(snapshot)); // true
```

The snapshot is created without using the mutable proxy. It is safe to pass to persistence or view code and cannot be mutated in strict mode. This method acquires the shared mutex, so it does not overlap with protected operations on the same object.

## `getSavedSnapshot()`

Returns an independent, recursively frozen clone of the most recently saved snapshot or the snapshot created by `markClean()`:

```ts
const saved = dirty.getSavedSnapshot();
```

It does not acquire the mutex and does not return the current working state. Use `getSnapshot()` or `safeDirty()` when a consistent concurrent read is required.

## `markClean()`

Clones the current state into the saved snapshot and updates `cleanVersion` to `version`:

```ts
await dirty.markClean();
console.log(dirty.isDirty); // false
```

This acquires the mutex but does not write to external storage. `markClean()` is appropriate only when persistence is handled elsewhere or the current state intentionally needs to be considered saved.

If cloning fails, the original state and clean state are unchanged.

## `holly()`

`holly()` is a public compatibility alias that calls `markClean()`:

```ts
await dirty.holly();
```

New code should use `markClean()`.

## `save(persist)`

The persistence callback receives an independent, deeply frozen snapshot:

```ts
try {
	await dirty.save(async (snapshot) => {
		await storage.write(snapshot);
	});
} catch (error) {
	// Persistence failed; the previous clean state remains unchanged.
}
```

The callback signature is:

```ts
(snapshot: Readonly<T>) => void | Promise<void>
```

`save()` captures the current mutation version, creates the snapshot, holds the mutex through persistence, and updates the saved snapshot and clean version only after the callback resolves successfully.

- If persistence throws or rejects, the error is propagated.
- The previous saved snapshot and clean version are retained.
- Mutations made through protected operations wait until persistence finishes.
- Direct proxy mutations outside `safeDirty()` do not acquire the mutex. If one occurs during persistence, it can make the object dirty after `save()` succeeds.

## `DirtyChange`

The optional constructor callback runs synchronously after a successful tracked mutation:

```ts
const changes: DirtyChange[] = [];

const dirty = new DirtyObject({ profile: { name: 'Sam' } }, (change) =>
	changes.push(change),
);

dirty.get().profile.name = 'Alex';

console.log(changes[0]);
// {
//   target: { name: 'Alex' },
//   path: ['profile', 'name'],
//   operation: 'set'
// }
```

`DirtyChange` has the following shape:

```ts
interface DirtyChange {
	target: object;
	path: readonly PropertyKey[];
	operation: 'set' | 'delete' | 'define';
}
```

- `target` is the object on which the mutation trap ran.
- `path` contains the property path from the root.
- `operation` identifies the mutation kind.
- The callback is synchronous and may throw. Its error propagates to the mutation caller after the mutation has completed.

## `SharedProxyState`

`SharedProxyState` is exported for internal proxy coordination and includes the shared mutex and mutation versions:

```ts
interface SharedProxyState {
	mutex: AsyncMutex;
	version: number;
	cleanVersion: number;
	onChange?: (change: DirtyChange) => void;
}
```

Do not construct or modify this type in application code. Obtain mutex coordination through `DirtyObject.safeDirty()` or the standalone `safeDirty(proxy, callback)` export.

## Related documentation

- [DirtyObject guide](../guides/dirty-object.md) — practical usage examples.
- [Settings API](settings.md) — tracked settings proxy exposed through application context.
- [Utilities API](utilities.md) — cloning, freezing, equality, descriptor, and mutex utilities.
