<!-- markdownlint-disable MD010 -->

# DirtyObject guide

Use `DirtyObject<T>` when an application owns mutable structured state that needs change tracking, snapshots, or serialized asynchronous updates. Do not construct one for application settings: `context.setting.getSetting()` already returns the settings manager's tracked proxy. Use the [Settings API reference](../api/settings.md) for that contract.

## Basic state

Create the object with an initial value, then mutate the proxy returned by `get()`:

```ts
import { DirtyObject } from '@/modules';

const state = new DirtyObject({
	profile: { name: 'Sam' },
});

state.get().profile.name = 'Alex';

if (state.isDirty) {
	console.log('State changed');
}
```

The constructor clones the input. Mutating the proxy does not mutate the original object. Nested plain objects and arrays share the same dirty state.

## Asynchronous work

Use `safeDirty()` when a read or mutation spans an `await`. It holds the object's mutex until the callback finishes, so protected reads, saves, snapshots, and other callbacks do not interleave:

```ts
await state.safeDirty(async (current) => {
	current.profile.name = await loadName();
});
```

Synchronous proxy mutations do not acquire the mutex. Protect operations that must remain consistent across asynchronous boundaries.

## Persistence

Pass a persistence callback to `save()`. It receives an immutable snapshot, and the object becomes clean only after the callback succeeds:

```ts
await state.save(async (snapshot) => {
	await database.write(JSON.stringify(snapshot));
});
```

If persistence fails, the error propagates and the object remains dirty. Use `getSnapshot()` for a current frozen snapshot without marking the object clean. Use `markClean()` only when external persistence is intentionally handled elsewhere; it updates in-memory state and does not write data.

For the complete method, type, mutation, snapshot, and concurrency contract, see the detailed [DirtyObject API reference](../api/dirty-object.md). Related implementation utilities are documented in the [Utilities API](../api/utilities.md).
