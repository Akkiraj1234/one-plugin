# DirtyObject API reference

Import from `@modules`:

```ts
import { DirtyObject, safeDirty } from '@modules';
import type { DirtyChange, SharedProxyState } from '@modules';
```

| API | Purpose |
| --- | --- |
| `new DirtyObject(value, onChange?)` | Clone and proxy a structured object. |
| `get()` | Return the mutable tracked proxy. |
| `safeDirty(callback)` | Run a callback under the shared async mutex. |
| `isDirty`, `version` | Inspect tracked state. |
| `getSnapshot()` | Get a frozen current snapshot under the mutex. |
| `getSavedSnapshot()` | Get a clone of the last saved/clean state. |
| `save(persist)` | Persist a frozen snapshot and mark the saved version after success. |
| `markClean()` / `holly()` | Mark current state clean without external persistence. |

`DirtyChange` reports `target`, `path`, and `operation` (`set`, `delete`, or `define`). See the [usage guide](../guides/dirty-object.md) for concurrency and data-shape limits.
