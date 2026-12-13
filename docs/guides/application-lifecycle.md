# Application lifecycle

The runtime manages each registered application through a fixed per-application pipeline:

```text
create() → initialize(context) → start()
                         │
                         └─ failure → destroy() when possible
```

The application contract is defined in [`src/core/types.ts`](../../src/core/types.ts). The runtime implementation is [`src/core/runtime.ts`](../../src/core/runtime.ts).

## Startup

When Obsidian loads the plugin:

1. `OnePlugin.onload()` creates `OnePluginRuntime` and calls `start()`.
2. The runtime collects the explicitly registered definitions.
3. It initializes the shared settings tab and merges defaults with saved values.
4. It reads the configured database path, initializes MarkDB, and ensures the default database.
5. It creates the shared `ApplicationContext`.
6. It starts each registered application independently.

For one application, `initialize(context)` completes before that application's `start()` begins. Different applications load through independent asynchronous pipelines and may run concurrently. A successful application is added to the running set only after its `start()` resolves.

The context is not available before shared services finish initializing. See the [Application context guide](application-context.md) for the capabilities delivered to applications.

## Application startup failures

A failure in `create()`, `initialize()`, or `start()` is isolated to that application:

- The runtime records, logs, and reports the failure with an Obsidian notice.
- If the factory returned an instance, the runtime attempts `destroy()`.
- A cleanup failure is logged separately.
- Other registered applications continue loading.
- The failed application is not added to the running application set.

A failure while initializing shared settings or MarkDB is different. Runtime startup reports the failure, attempts shared cleanup, and rejects the startup operation; application contexts are not created after that shared-service failure.

There is currently no public API for reading the runtime's failed-application map or retrying an application after startup.

## Shutdown

When Obsidian unloads the plugin, `src/main.ts` starts runtime shutdown without awaiting it:

```ts
onunload(): void {
	void this.runtime?.stop();
}
```

The runtime then:

1. Calls `destroy()` for each successfully started application in reverse insertion order. Because applications start independently, this is effectively reverse completion order and is not a dependency mechanism.
2. Clears the running application set.
3. Flushes pending settings changes.
4. Closes the MarkDB manager and its open database state.
5. Clears widget definitions and shared service references.

Cleanup continues when an application, settings save, or MarkDB shutdown fails. Each failure is logged and does not prevent later cleanup steps.

## Application responsibilities

Implement cleanup as safe after partial setup and safe from repeated application-level cleanup. Release resources owned by the application:

- Obsidian events, commands, views, and registrations.
- DOM listeners and settings subscriptions.
- Timers and background work.
- Open MarkDB database handles.
- References that would retain application state.

Do not call another application's lifecycle methods or depend on startup/shutdown order. The runtime does not currently offer application dependencies, cross-application messaging, widget communication, or a public lifecycle status API.

## Related documentation

- [Application development](application-development.md) — define, register, implement, and test an application.
- [Application context](application-context.md) — use the capabilities provided during initialization.
- [Runtime architecture](../architecture/runtime.md) — internal startup and shutdown flow.
- [Application and runtime contracts](../../src/core/types.ts) — exact TypeScript interfaces.
