# Runtime architecture

The runtime is the owner of OnePlugin's shared services and application
lifecycle. Obsidian calls the plugin entry point; [`OnePluginRuntime`](../../src/core/runtime.ts)
does the orchestration.

## Ownership

| Component | Responsibility |
| --- | --- |
| [`src/main.ts`](../../src/main.ts) | Bridges Obsidian's `onload`/`onunload` hooks to the runtime. |
| [`src/registry.ts`](../../src/registry.ts) | Statically registers the application definitions that may run. |
| [`ApplicationRegistry`](../../src/core/registry.ts) | Stores definitions and rejects duplicate IDs. |
| [`OnePluginRuntime`](../../src/core/runtime.ts) | Creates shared services, loads applications, records failures, and shuts down resources. |
| [`src/core/types.ts`](../../src/core/types.ts) | Defines the application, context, settings, MarkDB, and placeholder widget contracts. |

The runtime owns application instances after a definition's `create()` method
returns. An application receives capabilities through `ApplicationContext`;
it does not receive the runtime's internal maps, setting tab, MarkDB manager,
or other applications.

## Startup

The current startup sequence is:

```text
Obsidian onload
  -> collect registered definitions, defaults, and widget definitions
  -> create and initialize the settings tab
  -> read the configured database path
  -> initialize MarkDB and ensure the default database
  -> create the shared ApplicationContext
  -> create, initialize, and start registered applications
  -> collect widget definitions
```

The settings tab is added to Obsidian before it is initialized. Settings are
loaded and merged before applications receive their context. The configured
root database path falls back to `OnePlugin/database` when the setting is not a
usable string.

Applications are started through `Promise.all`, but each application load
handles its own failure. If `create`, `initialize`, or `start` fails, the
runtime attempts to destroy the partially created instance, records the failed
definition, logs/notices the failure, and allows other applications to start.

Failure while creating a shared service is different: runtime startup reports
the failure, runs the shutdown path, and rethrows it to the plugin entry point.

## Shutdown

`onunload` calls `runtime.stop()` without starting a second runtime flow. The
runtime:

1. destroys successfully running applications in reverse running-map order
   (the order in which successful parallel loads were recorded);
2. continues if one application's `destroy()` rejects;
3. flushes pending settings persistence;
4. closes MarkDB and its managed databases;
5. clears runtime-owned application, widget, service, and settings references.

Cleanup is best-effort so one failure does not prevent the remaining
applications or shared services from being released. Applications should use
Obsidian's registration helpers for listeners, DOM events, and timers so their
resources follow this lifecycle. See [Application Lifecycle](../guides/application-lifecycle.md)
for the contributor-facing contract.

## Boundaries and invariants

- Only definitions in the explicit registry can run. Source files that are not
  registered are inactive.
- Applications are independent; the runtime does not promise an application
  startup order or cross-application private access.
- Shared services are initialized before application lifecycle methods run.
- A failed application is not placed in the running map and does not receive a
  second implicit start.
- Widget collection currently stores definitions only; it does not render or
  manage widgets. See [Widgets](widgets.md).
- Runtime source is browser-compatible and must work on Obsidian desktop and
  mobile; Node belongs in development tooling, not this path.

For a source-oriented debugging and change workflow, use the [Runtime
Development Guide](../guides/runtime-development.md).
