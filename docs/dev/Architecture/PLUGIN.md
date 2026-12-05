# Plugin Runtime Architecture

This document describes the OnePlugin boundary: from Obsidian loading the plugin to registered applications loading, and later being destroyed when Obsidian unloads the plugin.

It does not define application views, application-specific behaviour, or the final MarkDB and widget designs. MarkDB and widget contracts remain placeholders while those areas are migrated and designed.

For the system overview, see [ARCHITECTURE.md](../../../ARCHITECTURE.md).

## Source structure

| Path | Responsibility |
| --- | --- |
| [`src/main.ts`](../../../src/main.ts) | Obsidian plugin entry point. Creates and delegates to the runtime. |
| [`src/registry.ts`](../../../src/registry.ts) | Composition root that explicitly registers application definitions. |
| [`src/core/registry.ts`](../../../src/core/registry.ts) | Stores definitions and rejects duplicate IDs. |
| [`src/core/runtime.ts`](../../../src/core/runtime.ts) | Creates shared plugin services and coordinates application loading and shutdown. |
| [`src/core/platform/settings/settingstab.ts`](../../../src/core/platform/settings/settingstab.ts) | Loads, saves, and renders plugin settings. |
| [`src/core/platform/settings/settingeventtree.ts`](../../../src/core/platform/settings/settingeventtree.ts) | Stores settings-change listeners by property path. |
| [`src/core/types.ts`](../../../src/core/types.ts) | Defines application metadata, shared settings, lifecycle, and placeholder service contracts. |
| [`src/utils/dirtyObj.ts`](../../../src/utils/dirtyObj.ts) | Shared dirty-state tracking and snapshot utility. |

## Plugin entry point

`OnePlugin` extends Obsidian's `Plugin`. Its only job is to create `OnePluginRuntime` in `onload()` and ask it to start. During `onunload()`, it asks the runtime to stop.

```mermaid
flowchart TD
    A[Obsidian loads OnePlugin] --> B[OnePlugin.onload]
    B --> C[Create OnePluginRuntime]
    C --> D[Start runtime]
    D --> E[Registered apps load]
    E --> F[Obsidian unloads OnePlugin]
    F --> G[OnePlugin.onunload]
    G --> H[Destroy loaded apps]
```

`src/main.ts` stays lightweight. It does not create application instances or application views.

## Application registry

`src/registry.ts` is the composition root. It manually registers the applications included in the plugin build.

An `ApplicationDefinition` contains:

- A unique ID.
- A display name.
- Its default settings.
- Optional placeholder widget definitions.
- A `create()` factory that creates its application instance.

Manual registration is intentional for now. A future compile-time generator may produce this file, but the runtime must not scan application directories or discover applications dynamically.

`ApplicationRegistry` preserves definitions and detects duplicate IDs. It never stores running application instances.

## Runtime startup

When `start()` runs, the runtime:

1. Reads the registered definitions and collects their default settings.
2. Creates and initializes the plugin settings tab.
3. Creates one shared application context.
4. Creates and loads all applications independently.

Applications are allowed to load in parallel. They must not depend on another application's load order or private state.

The shared context includes MarkDB's restricted application API. The runtime owns initialization, WAL recovery, persistence scheduling, and shutdown; applications can only open, create, close, or delete databases. Widget definitions are collected and retained as placeholders, but have no communication API or runtime behaviour yet.

## Settings

Application defaults are stored under their application ID:

```ts
{
    "hobby-manager": {
        enabled: true,
    },
}
```

Saved settings override defaults while retaining omitted default keys. `SettingContext.getSetting()` returns the complete mutable settings object, whose application settings are stored under their application ID:

```ts
const settings = context.setting.getSetting();
const hobbyManager = settings['hobby-manager'];
```

The object is a `DirtyObject` proxy. Changes made through it are tracked and saved after 1.5 seconds without another change. Runtime shutdown calls `flushSave()` to save a pending change immediately. A failed delayed save is logged; it is not retried until another change or shutdown attempts a save.

Applications can register a listener for a dot-separated path such as `hobby-manager.enabled`. Listeners registered on a parent path also receive descendant changes. A listener receives the current value at its own registered path, and `register()` returns an unsubscribe function. Listener errors are logged and do not prevent the remaining listeners from running.

Applications must treat the mutable settings object carefully: settings have no schema validation, dot characters cannot be used in listener path segments, and direct mutations are not serialized with persistence. Keep settings mutations synchronous and do not mutate from listeners. See [ADR 0002](../../adr/0002-settings-state-and-change-notifications.md) for the design, limitations, and required rules.

The settings tab renders plugin-wide settings. An application may ask the shared settings context for a named container in that tab if it has settings to render there. This is optional and is not an application main view; applications create their own user-facing views through Obsidian when needed.

## Application lifecycle

Each application has three lifecycle methods:

| Stage | Responsibility |
| --- | --- |
| `initialize(context)` | Receive the scoped context and set up dependencies. |
| `start()` | Start application behaviour. |
| `destroy()` | Stop all application work and release resources. It must also be safe after partial startup. |

For each definition, the runtime calls `create()`, `initialize(context)`, and `start()`.

If an application fails while it loads, the runtime calls `destroy()` on that partially created instance, records and reports the failure, and continues loading the other applications. A failed app is not treated as running.

```mermaid
flowchart TD
    A[Registered definition] --> B[create]
    B --> C[initialize scoped context]
    C --> D[start]
    D --> E[Running app]
    B --> F{Load failure}
    C --> F
    D --> F
    F --> G[destroy partial app]
    G --> H[Record and report failure]
```

## Shutdown

On unload, the runtime calls `destroy()` for every running application. A failure from one app is logged and does not prevent the runtime from destroying the remaining applications. The runtime then flushes pending settings changes, flushes and closes MarkDB, and clears its references.

## Build boundary

OnePlugin runtime code is bundled for Obsidian's browser-compatible environment. Runtime modules must not use Node.js-only APIs. The build uses `src/main.ts` as its entry point and writes generated output under `build/<package-name>/`.

## Related guides

- [Application Architecture](APPLICATION.md) — Application-specific structure and behaviour.
- [Dirty Object Architecture](DIRTY-OBJECT.md) — Shared mutable-state tracking, snapshots, and save coordination.
- [MarkDB Architecture](MARKDB.md) — MarkDB storage and data flow.
- [Widget Architecture](WIDGETS.md) — Planned widget communication work.
- [Developer Documentation](../README.md) — Development workflows and references.
