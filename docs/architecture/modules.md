# Modules and shared utilities

`src/modules/` is the small application-facing export boundary. It gathers
capabilities that an application may use without importing MarkDB's manager or
the runtime's private implementation.

## Export boundary

[`src/modules/index.ts`](../../src/modules/index.ts) exports two groups:

- MarkDB exports from [`src/modules/markdb.ts`](../../src/modules/markdb.ts),
  including `MarkDbApplicationApi`, `MarkDbError`, selected storage types, and
  text/path helpers.
- Shared utilities from [`src/utils/index.ts`](../../src/utils/index.ts),
  including `DirtyObject`, `safeDirty`, cloning/freezing helpers, equality, and
  the async mutex.

The barrel is a convenience boundary, not a second runtime. It does not create
services or change ownership. The runtime still creates the settings and
MarkDB services and supplies them through
[`ApplicationContext`](../../src/core/types.ts).

## What belongs where

| Need | Use | Do not do |
| --- | --- | --- |
| Read or change application settings | `context.setting` and the [Settings API](../api/settings.md) | Import `OnePluginSettingTab` or reach into its `DirtyObject` |
| Work with an application database | `context.markdb` and the [MarkDB API](../api/markdb.md) | Construct `MarkDb` or manage database files directly |
| Track an object that has to be persisted | [`DirtyObject`](../api/dirty-object.md) or `safeDirty` where that contract applies | Assume a proxy mutation is automatically safe across an async boundary; follow the [DirtyObject guide](../guides/dirty-object.md) |
| Use shared text/storage helpers | The selected exports from `src/modules/markdb.ts` | Treat `FileStream`, chunk files, or index files as an application persistence API |
| Coordinate applications | A documented shared service or future contract | Import another application's private files |

`src/core/` remains the owner of runtime orchestration, settings UI, and
MarkDB internals. The fact that a class is importable from a source path does
not make it part of the application contract.

## Runtime constraints

Source under `src/` is bundled for Obsidian desktop and mobile. Shared modules
must remain browser-compatible and must not introduce Node-only filesystem or
process dependencies into plugin runtime code. Development and release tools
under `scripts/` are a separate boundary; see [Build](build.md).

The current module list is intentionally small. Add an export only when the
underlying behavior is a stable, reusable contract. If a new cross-cutting
service needs ownership, lifecycle, or communication rules, document that
architecture first rather than exposing an internal class through the barrel.
