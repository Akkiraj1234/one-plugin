# Utility API reference

These helpers are exported from `@modules` and originate in [`src/utils/`](../../src/utils/). They are shared utilities, not Obsidian or MarkDB lifecycle services.

| Export | Purpose |
| --- | --- |
| `structuredImmutableClone` | Clone supported data and recursively freeze the result. |
| `deepFreeze` | Recursively freeze trackable values. |
| `AsyncMutex` | Serialize asynchronous critical sections. |
| `deepEqual` | Compare supported values structurally. |
| `isTrackable` | Identify recursively proxyable plain objects and arrays. |
| `sameDescriptor` | Compare property descriptors. |
| `isRecord` | Narrow unknown values to string-keyed records. |

Use the documented behavior in source and tests as the contract. Do not use private proxy helpers to couple application code to DirtyObject internals.
