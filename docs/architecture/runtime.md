# Runtime and plugin infrastructure

`OnePluginRuntime` owns shared startup and shutdown. It does not define application behavior or expose its internal maps and managers to applications.

## Important files

| File | Responsibility |
| --- | --- |
| [`src/main.ts`](../../src/main.ts) | Obsidian `Plugin` entry point. |
| [`src/registry.ts`](../../src/registry.ts) | Explicit application registration. |
| [`src/core/registry.ts`](../../src/core/registry.ts) | Definition storage and duplicate-ID rejection. |
| [`src/core/runtime.ts`](../../src/core/runtime.ts) | Shared service initialization and lifecycle coordination. |
| [`src/core/types.ts`](../../src/core/types.ts) | Application contracts. |

## Startup flow

```mermaid
sequenceDiagram
    participant O as Obsidian
    participant P as OnePlugin
    participant R as OnePluginRuntime
    participant S as Settings
    participant D as MarkDB
    participant A as Applications

    O->>P: onload()
    P->>R: new OnePluginRuntime(app, plugin)
    P->>R: start()
    R->>R: collect registered definitions
    R->>S: initialize settings and settings UI
    R->>D: initialize manager and default database
    R->>A: create shared ApplicationContext
    par independent application loads
        R->>A: create → initialize(context) → start()
    end
    R->>R: collect widget definitions
```

Applications load independently through `Promise.all`. A failure in one application's factory, initialization, or start is recorded, logged, noticed, and cleaned up when possible; other applications continue loading. A failure while preparing shared services aborts startup and invokes runtime cleanup.

## Shutdown flow

On `onunload()`, the plugin asks the runtime to stop. The runtime attempts `destroy()` for every successfully started application, in reverse completion/insertion order, then flushes settings and closes MarkDB. Cleanup failures are logged but do not prevent later application or shared-service cleanup.

The order is not a dependency contract because applications start independently. Applications must not call another application's private lifecycle or rely on another application's startup or shutdown order.

## Contribution constraints

- Keep `src/main.ts` focused on Obsidian lifecycle delegation.
- Register applications explicitly; do not add directory scanning or UI-created instances.
- Make `destroy()` safe after partial initialization.
- Release application-owned listeners, timers, views, and other resources through the owning lifecycle.
- Keep runtime code browser-compatible for Obsidian desktop and mobile; Node.js belongs in tooling and tests.
