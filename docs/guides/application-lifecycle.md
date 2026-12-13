<!-- markdownlint-disable MD010 -->

# Application lifecycle

OnePlugin manages the lifecycle of every registered application. You implement three methods, and the runtime calls them at the appropriate time.

```text
create() → initialize(context) → start()
                  │
                  └── If startup fails: destroy() when possible
```

The application interface is defined in [`src/core/types.ts`](../../src/core/types.ts). The runtime implementation is in [`src/core/runtime.ts`](../../src/core/runtime.ts).

## Startup

When Obsidian loads OnePlugin, the runtime performs these steps:

1. Creates the runtime and starts its initialization.
2. Collects the registered application definitions.
3. Initializes the shared settings service.
4. Initializes MarkDB and ensures the default database is available.
5. Creates a shared `ApplicationContext`.
6. Loads the registered applications.

For each application, the runtime follows this order:

1. Calls `create()` to create an application instance.
2. Calls `initialize(context)` to provide shared services and prepare the application.
3. Calls `start()` to begin the application's functionality.

The runtime waits for an application's `initialize()` to finish before calling its `start()`.

Different applications load independently and may start concurrently. One application does not need to wait for another application to finish starting.

An application is considered successfully started only after its `start()` method resolves.

See the [Application context guide](application-context.md) to learn what is available through `context`.

## Startup failures

A failure in `create()`, `initialize()`, or `start()` does not stop other applications from loading.

When an application fails:

- The runtime logs and reports the error through an Obsidian notice.
- If an instance was created, the runtime attempts to call its `destroy()` method.
- Any error during cleanup is logged separately.
- The failed application is not added to the running application set.
- Other applications continue loading.

A failure in a shared service, such as settings or MarkDB initialization, is different. It prevents the runtime from creating application contexts and starting applications. The runtime reports the error and attempts to clean up the shared services.

There is currently no public API to inspect failed applications or retry their startup.

## Shutdown

When Obsidian unloads the plugin, `src/main.ts` starts runtime shutdown by calling `stop()`.

The runtime performs the following cleanup:

1. Calls `destroy()` on successfully started applications.
2. Clears the running application set.
3. Saves pending settings changes.
4. Closes MarkDB and its open database state.
5. Clears widget definitions and shared service references.

Applications are destroyed in reverse insertion order. Since applications start independently, this is effectively reverse startup-completion order. It does not establish a dependency or shutdown-order guarantee between applications.

The runtime continues cleanup even when an application or shared service fails to shut down. Errors are logged separately so that one failure does not prevent the remaining cleanup steps.

## What your application must handle

Your application is responsible for cleaning up everything it creates or registers.

In `destroy()`:

- Unregister Obsidian events, commands, and views.
- Remove DOM event listeners.
- Unsubscribe from settings or other change listeners.
- Stop timers and background tasks.
- Close open MarkDB database handles.
- Release references that keep application resources alive.

Make `destroy()` safe to call after partial initialization. For example, an error may occur halfway through `initialize()`, and the runtime may still attempt cleanup.

Avoid depending on another application's startup or shutdown order. The runtime does not currently provide application dependencies, cross-application messaging, widget communication, or a public lifecycle status API.

## Related documentation

- [Application development](application-development.md) — Create, register, and test an application.
- [Application context](application-context.md) — Understand the services provided to applications.
- [Runtime architecture](../architecture/runtime.md) — Read about the internal runtime design.
- [`src/core/types.ts`](../../src/core/types.ts) — View the application and context interfaces.
