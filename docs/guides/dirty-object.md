# DirtyObject guide

`DirtyObject<T>` from `@modules` wraps a structured-cloneable object in a recursive proxy. Mutations through the proxy update a shared dirty version and optionally call a synchronous `DirtyChange` callback.

```ts
import { DirtyObject } from '@modules';

const state = new DirtyObject({ profile: { name: 'Sam' } });
state.get().profile.name = 'Alex';

if (state.isDirty) {
  await state.save(async (snapshot) => storage.write(snapshot));
}
```

Use `safeDirty(callback)` or `state.safeDirty(callback)` when reading or mutating across `await` boundaries. `save`, `getSnapshot`, `markClean`, and protected callbacks share an async mutex. `save` passes a deeply frozen snapshot and marks the object clean only after persistence succeeds; failures propagate and leave the previous saved state intact.

`markClean()` changes in-memory clean state and does not persist. `holly()` is an alias. `getSavedSnapshot()` returns the last saved or manually cleaned state. Direct synchronous proxy mutations do not acquire the mutex.

The proxy helpers named `___getOrignal`, `___matchProxy`, and `___getState` are implementation helpers, not application APIs. Supported recursive tracking is for plain objects, null-prototype objects, and standard arrays; class instances and built-ins such as `Map` and `Set` are not recursively tracked.
