# Application API reference

The canonical application-facing source barrel is [`src/modules/index.ts`](../../src/modules/index.ts). In current bundled source, import it through the configured `@/modules` alias:

```ts
import { DirtyObject } from '@/modules';
```

The repository also declares an `@modules` TypeScript path, but the current
esbuild configuration does not define that alias. Do not use `@modules` in new
runtime imports until the bundler configuration is aligned. Prefer the
documented barrel over importing internal files.

This index also links to contracts delivered through `ApplicationContext`,
such as application lifecycle, settings, and MarkDB capabilities.

| Module | Public surface | Detailed reference |
| --- | --- | --- |
| MarkDB | `MarkDbError`, `FileStream`, selected stream types and text helpers, `MarkDbApplicationApi` | [MarkDB API](markdb.md) |
| Dirty state | `DirtyObject`, `safeDirty`, `DirtyChange`, `SharedProxyState` | [DirtyObject API](dirty-object.md) |
| Utilities | `structuredImmutableClone`, `deepFreeze`, `AsyncMutex`, `deepEqual`, `isTrackable`, `sameDescriptor`, `isRecord` | [Utilities](utilities.md) |
| Application contracts | `ApplicationDefinition`, `Application`, `ApplicationContext`, `WidgetDefinition` | [Application contracts](applications.md) |
| Settings context | `SettingContext` through `ApplicationContext.setting` | [Settings API](settings.md) |

The runtime contracts used to receive these capabilities are in [`src/core/types.ts`](../../src/core/types.ts), but the runtime manager itself is not a public application module.
