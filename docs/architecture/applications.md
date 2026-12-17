# Application architecture

An application is an independently managed feature unit under `src/apps/`.
The runtime owns its lifecycle; the application owns its UI, state, and
feature behavior.

## Definition and instance

[`ApplicationDefinition`](../../src/core/types.ts) is static metadata plus a
factory. The exact fields and lifecycle signatures belong to the
[Application contracts API](../api/applications.md). Definitions are not
instances: a definition may be collected at startup, while its instance only
exists after the runtime calls `create()`.

## Registration and ownership

Registration is explicit and static:

```text
src/registry.ts
  -> ApplicationRegistry
      -> registered ApplicationDefinition values
          -> OnePluginRuntime
              -> application instances
```

`ApplicationRegistry` rejects duplicate IDs. There is no directory scanning or
automatic activation based on a folder existing. The current registry activates
`hobbyManager`; `newTab` has source files and metadata but is not registered,
so it is not part of the current runtime.

Application-specific implementation belongs in `src/apps/<app>/`. Shared
services belong in `src/core/` or the selected [modules boundary](modules.md).
An application must not import another application's private implementation.

## Context boundary

The runtime gives each application an [`ApplicationContext`](../../src/core/types.ts)
containing:

- the Obsidian `App` and plugin instance;
- a `SettingContext` for the application's settings namespace and UI container;
- a restricted `MarkDbApplicationApi` for database operations.

The context is capability-based. It does not expose the setting tab, runtime
maps, MarkDB manager, storage files, or another application's context. See the
[Settings API](../api/settings.md) and [MarkDB API](../api/markdb.md) for the
public operations.

## Lifecycle behavior

The runtime initializes shared services before calling application hooks. It
then calls `create()`, `initialize(context)`, and `start()` for each registered
definition. Applications are loaded independently: a failure is recorded and
cleaned up without blocking the other registered applications.

During shutdown, every successfully running application is asked to `destroy()`
in reverse running-map order. Because startup is parallel, this is the reverse
order in which successful loads were recorded, not a promised registration
order. A rejection is logged, but cleanup continues.
Applications should release their own listeners, views, DOM nodes, timers, and
other resources through the owning lifecycle boundary.

For implementation steps and a small application skeleton, see [Application
Development](../guides/application-development.md). For the exact startup and
shutdown sequence, see [Application Lifecycle](../guides/application-lifecycle.md).

## Styling and future boundaries

Application CSS follows the build rules in [Build](build.md) and the accepted
[styling ADR](../adr/0002-application-styling-and-css-build.md). Widget definitions are
currently placeholders; do not treat them as a usable communication or render
API. See [Widgets](widgets.md).
