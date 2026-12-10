# DirtyObject

## Overview

[DirtyObject](../guides/dirty-object.md) is a utility for managing mutable objects while tracking changes made to their contents.

It uses JavaScript Proxies to detect mutations, including changes to nested objects and arrays. It maintains a shared dirty state and provides methods for creating immutable snapshots, synchronizing operations, and persisting the current state.

In OnePlugin, `DirtyObject` is used by the [settings system](../guides/settings.md) to track changes to the shared settings object and determine when it needs to be saved.

## Responsibilities

`DirtyObject` is responsible for:

- Tracking mutations to the managed object.
- Detecting changes to nested properties.
- Maintaining the current modification version and clean version.
- Reporting mutations through an optional change callback.
- Creating immutable snapshots of the current state.
- Providing synchronization for asynchronous operations.
- Managing persistence through a supplied callback.
- Maintaining the last successfully saved snapshot.

`DirtyObject` does not handle external storage directly. The caller provides the persistence operation.

## Architecture

### Object Management

When a `DirtyObject` is created, it clones the supplied object to create an independent working copy.

The working object is wrapped in a root Proxy. Nested plain objects and arrays are recursively wrapped when accessed.

All proxies share the same internal state, allowing mutations at any depth to update the same dirty state.

### Mutation Tracking

`DirtyObject` tracks the following operations:

- Property assignment (`set`).
- Property deletion (`delete`).
- Property definition (`defineProperty`).

When a tracked mutation succeeds:

1. The shared modification version is incremented.
2. The object becomes dirty if its version differs from its clean version.
3. The optional change callback receives information about the mutation.

Each change contains:

| Property    | Description                                                 |
| ----------- | ----------------------------------------------------------- |
| `target`    | Object on which the mutation occurred.                      |
| `path`      | Property path from the root object to the changed property. |
| `operation` | Type of mutation: `set`, `delete`, or `define`.             |

The callback is invoked synchronously after a successful tracked mutation.

Assignments using the same value according to `Object.is()` are ignored. Deleting a property that does not exist does not produce a change notification.

### Dirty State

`DirtyObject` maintains two version counters:

- `version`: Current modification version.
- `cleanVersion`: Version of the last successfully saved or manually cleaned state.

The object is considered dirty when these values differ.

```ts
const dirty = new DirtyObject({
	name: 'Akki',
});

const data = dirty.get();

console.log(dirty.isDirty); // false

data.name = 'Akhand';

console.log(dirty.isDirty); // true
console.log(dirty.version); // 1
```

The version increments after each successful tracked mutation.

### Snapshot Management

`DirtyObject` provides immutable snapshots of its data.

A snapshot is an independent clone of the object that is recursively frozen to prevent modifications.

It maintains two kinds of snapshots:

- Current snapshot: Represents the current working state.
- Saved snapshot: Represents the last successfully persisted or manually cleaned state.

The current snapshot can be retrieved using `getSnapshot()`, while `getSavedSnapshot()` returns the last saved state.

### Persistence

`DirtyObject` provides a `save()` method that accepts a persistence callback.

The save operation:

1. Acquires the internal asynchronous mutex.
2. Captures the current modification version.
3. Creates an immutable snapshot.
4. Passes the snapshot to the persistence callback.
5. Updates the saved snapshot and clean version after successful persistence.

If persistence fails, the error is propagated and the previous saved state and clean version remain unchanged.

If further mutations occur while the persistence callback is running, the object remains dirty after the save completes because its current version will differ from the version that was saved.

`DirtyObject` does not automatically schedule saves. The caller is responsible for deciding when persistence should occur.

## Synchronization

`DirtyObject` provides an asynchronous mutex to coordinate operations that must not execute concurrently.

The `safeDirty()` method allows asynchronous operations to execute while holding the shared mutex.

This is useful when an operation reads or modifies the object across asynchronous boundaries.

```ts
await dirty.safeDirty(async (data) => {
	data.student.marks = 95;

	await someAsyncOperation();

	data.student.status = 'updated';
});
```

Operations using the same mutex are executed sequentially.

The `save()`, `getSnapshot()`, and `markClean()` methods also use this mutex.

Direct synchronous mutations through the root Proxy do not automatically acquire the mutex. Use `safeDirty()` when an operation needs an asynchronous synchronization boundary.

## Public API

| Method / Property     | Description                                                                        |
| --------------------- | ---------------------------------------------------------------------------------- |
| `get()`               | Returns the mutable root Proxy.                                                    |
| `safeDirty(callback)` | Executes an operation exclusively using the shared mutex.                          |
| `isDirty`             | Indicates whether the object contains unsaved changes.                             |
| `version`             | Returns the current modification version.                                          |
| `markClean()`         | Marks the current state as clean without persisting it.                            |
| `holly()`             | Alias for `markClean()`.                                                           |
| `getSnapshot()`       | Returns an immutable snapshot of the current state.                                |
| `getSavedSnapshot()`  | Returns an immutable copy of the last saved snapshot.                              |
| `save(persist)`       | Persists an immutable snapshot and marks the saved version as clean after success. |

## Usage

### Creating a DirtyObject

```ts
import { DirtyObject } from '@/utils';

const dirty = new DirtyObject({
	user: {
		name: 'Akki',
		age: 22,
	},
});
```

An optional callback can be provided to receive mutation notifications.

```ts
const dirty = new DirtyObject(
	{
		theme: 'dark',
	},
	(change) => {
		console.log('Object changed:', change.path);
	},
);
```

### Accessing and Updating Data

Use `get()` to access the mutable object.

```ts
const settings = dirty.get();

settings.user.name = 'Akhand';
settings.user.age = 23;

console.log(dirty.isDirty); // true
```

Nested mutations are tracked automatically.

### Getting a Snapshot

```ts
const snapshot = await dirty.getSnapshot();
```

The returned snapshot is independent of the working object and deeply frozen.

### Persisting Changes

Pass a persistence callback to `save()`.

```ts
await dirty.save(async (snapshot) => {
	await database.save(snapshot);
});
```

The object is marked clean only after the persistence callback completes successfully.

### Marking the Object Clean

`markClean()` updates the internal saved snapshot and clean version without performing external persistence.

```ts
await dirty.markClean();

console.log(dirty.isDirty); // false
```

Use this only when the caller intentionally wants to accept the current state as clean.

## Supported Data

`DirtyObject` is designed primarily for objects and arrays containing ordinary JavaScript data.

Nested plain objects and standard arrays are recursively tracked.

Nested class instances and built-in objects with custom prototypes are not recursively wrapped by the Proxy system. Their internal mutations should not be assumed to trigger change notifications.

The object is cloned using `structuredClone()`. Values that cannot be structured-cloned are not supported.

## Limitations and Considerations

- Mutations must be performed through the Proxy returned by `get()` or the callback provided to `safeDirty()`.
- Changes made directly to the original object passed to the constructor are not tracked.
- Nested class instances and built-in objects such as `Map` and `Set` are not recursively tracked.
- Direct synchronous mutations do not acquire the asynchronous mutex.
- `markClean()` changes the internal clean state but does not persist data.
- `save()` does not automatically retry failed persistence operations.
- Save scheduling and external persistence are responsibilities of the caller.

## Related Documentation

- [Settings Developer Guide](../guides/settings.md)
- [ADR 0003: Settings State and Change Notifications](../../adr/0003-settings-state-and-change-notifications.md)

## Source Code

- `src/utils/dirtyObj.ts`
- `src/utils/utils.ts`
