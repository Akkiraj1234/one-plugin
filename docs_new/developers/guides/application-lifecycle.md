# Application Lifecycle

The Obsidian plugin entry point delegates startup and shutdown to [`OnePluginRuntime`](../../../src/core/runtime.ts). Applications implement the contract in [`src/core/types.ts`](../../../src/core/types.ts).

## Startup

The runtime prepares shared services before creating application instances:

1. Collects explicitly registered definitions and their default settings.
2. Initializes settings and merges saved values with defaults.
3. Initializes MarkDB and ensures its default database exists.
4. Calls each definition's `create()` factory.
5. For each created instance, awaits `initialize(context)` and then `start()`.

Applications load independently and may run concurrently. `initialize()` receives the shared [`ApplicationContext`](./application-context.md); use it to retain only the services the application needs. `start()` runs after that application's initialization succeeds and begins its active work.

## Failure Handling

If an application's `create()`, `initialize()`, or `start()` fails, the runtime logs the failure and shows a notice. If an instance was created, it attempts `destroy()` for cleanup. The failed application is recorded internally, while the other registered applications continue loading.

A failure while preparing shared runtime services aborts startup; the runtime attempts shutdown cleanup and rethrows the error.

Make `destroy()` safe after partial initialization: it can be called when `initialize()` or `start()` failed. Release listeners, timers, views, and other resources owned by the application. Cleanup errors are logged and do not stop cleanup of other applications or shared services.

## Shutdown and Ordering

On plugin unload, the runtime calls `destroy()` on successfully started applications, then flushes settings and closes MarkDB. The current runtime destroys apps in reverse successful-load insertion order, but applications start concurrently, so that order depends on completion timing and is not a dependency contract.

Applications must be independent: do not require another application's startup to finish first, call another application's private lifecycle, or rely on another app's shutdown having run first. Put shared behavior behind a core service or an explicitly designed API instead.

Runtime maps for running or failed applications and internal startup helpers are implementation details, not application APIs. See [Application Development](./application-development.md) for an implementation and registration example.
