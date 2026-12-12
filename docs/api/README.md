# Application API reference

The supported application import boundary is the `@modules` alias, mapped to [`src/modules/index.ts`](../../src/modules/index.ts). Prefer these exports over importing internal files.

| Module | Public surface | Detailed reference |
| --- | --- | --- |
| MarkDB | `MarkDbError`, `FileStream`, selected stream types and text helpers, `MarkDbApplicationApi` | [MarkDB API](markdb.md) |
| Dirty state | `DirtyObject`, `safeDirty`, `DirtyChange`, `SharedProxyState` | [DirtyObject API](dirty-object.md) |
| Utilities | `structuredImmutableClone`, `deepFreeze`, `AsyncMutex`, `deepEqual`, `isTrackable`, `sameDescriptor`, `isRecord` | [Utilities](utilities.md) |

The runtime contracts used to receive these capabilities are in [`src/core/types.ts`](../../src/core/types.ts), but the runtime manager itself is not a public application module.
