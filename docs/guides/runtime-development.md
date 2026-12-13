# Runtime development guide

This guide is for contributors changing the OnePlugin runtime, shared services, application lifecycle, or runtime-facing contracts. It explains how to find the owning code, trace behavior, make a safe change, and validate it.

Use the [runtime architecture](../architecture/runtime.md) for the concise system design. Use this page for the development workflow.

## Read before changing runtime code

Read these in order:

1. [Architecture overview](../architecture/README.md)
2. [Runtime architecture](../architecture/runtime.md)
3. [Application architecture](../architecture/applications.md)
4. The relevant API or subsystem guide:
    - [Application context](../guides/application-context.md)
    - [Settings API](../api/settings.md)
    - [MarkDB guide](../guides/markdb.md)
    - [DirtyObject API](../api/dirty-object.md)
5. The relevant accepted ADRs:
    - [ADR 0001: Application structure and boundaries](../adr/0001-application-structure-and-boundaries.md)
    - [ADR 0002: Application styling and CSS build](../adr/0002-application-styling-and-css-build.md) for settings UI, application UI, or CSS changes
    - [ADR 0003: Settings state and change notifications](../adr/0003-settings-state-and-change-notifications.md)
    - [ADR 0004: MarkDB architecture and database management](../adr/0004-markdb-architecture-and-persistence-strategy.md)
    - [ADR 0006: MarkDB write-ahead logging and recovery](../adr/0006-markdb-write-ahead-logging-and-recovery-strategy.md)
    - [ADR 0007: MarkDB index management and synchronization](../adr/0007-markdb-index-management-and-synchronization-strategy.md)

ADR 0005 is proposed, not accepted. Treat it as background only and do not use it as a contract without checking the implemented behavior and decision status.

Do not change an accepted ADR to make an implementation or guide appear consistent. If the runtime needs a different architectural behavior, propose and accept an ADR update separately.

## Runtime structure

| Area                    | Main files                                                                                             | Responsibility                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Obsidian entry point    | [src/main.ts](../../src/main.ts)                                                                       | Delegates Obsidian onload and onunload to the runtime.                                               |
| Static composition root | [src/registry.ts](../../src/registry.ts)                                                               | Explicitly registers application definitions.                                                        |
| Definition registry     | [src/core/registry.ts](../../src/core/registry.ts)                                                     | Stores definitions and rejects duplicate IDs.                                                        |
| Runtime coordinator     | [src/core/runtime.ts](../../src/core/runtime.ts)                                                       | Initializes shared services, creates contexts, loads applications, and shuts them down.              |
| Public contracts        | [src/core/types.ts](../../src/core/types.ts)                                                           | Defines application definitions, lifecycle methods, context, settings, and widget placeholder types. |
| Settings service        | [src/core/platform/settings/settingstab.ts](../../src/core/platform/settings/settingstab.ts)           | Loads, tracks, renders, saves, and exposes the application-facing settings context.                  |
| Settings notifications  | [src/core/platform/settings/settingeventtree.ts](../../src/core/platform/settings/settingeventtree.ts) | Matches dot-separated setting paths to listeners.                                                    |
| MarkDB manager          | [src/core/markdb/maindb.ts](../../src/core/markdb/maindb.ts)                                           | Owns database instances, application access, saves, and shutdown.                                    |
| Public module boundary  | [src/modules/index.ts](../../src/modules/index.ts)                                                     | Re-exports supported application-facing modules.                                                     |

Keep implementation ownership aligned with these boundaries. Application feature code belongs under src/apps/; shared runtime behavior belongs under src/core/; reusable public exports belong behind the existing module boundary.

## Startup flow

The runtime startup path is:

    Obsidian
      → src/main.ts:onload()
      → new OnePluginRuntime(app, plugin)
      → runtime.start()
      → collect registered definitions
      → initialize settings
      → initialize MarkDB and the default database
      → create ApplicationContext
      → create → initialize(context) → start() each application
      → collect widget definitions

In the current implementation:

1. src/main.ts creates the runtime and awaits start() during plugin load.
2. OnePluginRuntime.start() reads definitions from the static registry.
3. OnePluginSettingTab is created, added to Obsidian, and initialized with merged defaults and saved data.
4. The configured databasePath is read from the settings object, with OnePlugin/database as the fallback.
5. MarkDb is initialized and ensures the default database.
6. The runtime creates one shared ApplicationContext containing Obsidian, settings, and the restricted MarkDB API.
7. setupApplications() starts each registered definition through loadApplication(). Each application's own initialize/start sequence is ordered, but application pipelines can run concurrently.
8. Widget definitions are collected after application startup. They do not provide a communication or rendering API.

The runtime must finish shared-service initialization before giving a context to an application. Do not move application startup ahead of that boundary or expose the internal managers through the context.

## Shutdown flow

Obsidian calls onunload(), and src/main.ts starts runtime.stop() without awaiting it. The runtime:

1. Calls destroy() for every successfully started application in reverse insertion order.
2. Clears the running application map.
3. Flushes pending settings changes.
4. Closes the MarkDB manager and its open database state.
5. Clears collected widgets and shared service references.

A failure while destroying one application, saving settings, or closing MarkDB is logged and does not stop the remaining cleanup steps. Application cleanup may also run after a failed create(), initialize(), or start() when an instance exists.

Because applications start independently, reverse insertion order is completion order rather than a dependency guarantee. Never use lifecycle order for application communication.

## Shared service boundaries

### Settings

Settings are owned by OnePluginSettingTab. Applications receive only SettingContext through ApplicationContext.setting.

Use the [Settings API](../api/settings.md) for the supported methods. Follow [ADR 0003](../adr/0003-settings-state-and-change-notifications.md) when changing loading, dirty tracking, persistence, notifications, or settings UI behavior.

Important runtime rules:

- Keep application values under the application ID.
- Preserve the tracked-object and listener boundary.
- Use safeDirty() for asynchronous operations that must coordinate settings access with saving.
- Do not expose the settings manager or its persistence methods to applications.

### MarkDB

MarkDB is initialized and owned by OnePluginRuntime, then exposed through the restricted MarkDbApplicationApi.

Use the [MarkDB guide](../guides/markdb.md) for application behavior and the [MarkDB architecture](../architecture/markdb.md) for internal ownership. Follow ADR 0004, ADR 0006, and ADR 0007 before changing database lifecycle, persistence, WAL recovery, or index behavior.

Keep these boundaries intact:

- Applications use open(), create(), close(), and delete().
- MarkDB owns database instances, save scheduling, persistence, recovery, and shutdown.
- FileStream, ChunkManager, IndexManager, and WAL internals are not application contracts.
- Do not silently discard invalid storage or recovery data; preserve the error and recovery behavior defined by the MarkDB decisions.

### Application context

The context in src/core/types.ts is the shared capability boundary. Extend it only when the change is a real cross-application contract and the compatibility impact has been considered.

Do not add direct application references, manager instances, directory scanning, or widget communication as shortcuts.

## How to make a runtime change

1. **Name the behavior.** State the observable behavior that should change and which callers or persisted data it affects.
2. **Find the owner.** Start at src/main.ts, src/core/runtime.ts, the registry, the relevant service, or the public contract. Do not patch each application separately when the shared runtime owns the behavior.
3. **Trace both directions.** Follow inputs into the runtime and outputs to applications, Obsidian, persistence, notices, and cleanup. Check callers, types, tests, and documentation.
4. **Check compatibility.** Treat application IDs, settings paths, public exports, lifecycle methods, persisted MarkDB formats, and error categories as compatibility-sensitive.
5. **Implement at the boundary.** Preserve the runtime/application and service/application separation. Keep failure handling at the layer that owns recovery.
6. **Add a focused test.** Cover the success path, the failure path, and cleanup or persistence behavior when relevant.
7. **Update the owning documentation.** Keep API signatures in API pages, implementation design in architecture pages, and contributor procedures here.
8. **Review the diff.** Remove generated output, local configuration, unrelated edits, and accidental contract changes.

For architectural boundary changes, update or propose the relevant ADR before treating the new behavior as established.

## Debugging workflow

Use a small, repeatable reproduction:

- Start from the failing entry point: plugin load, application startup, settings mutation, database operation, or unload.
- Inspect the runtime logs and Obsidian notice. Startup and cleanup failures are reported by the runtime; do not hide them with fallback behavior.
- Trace the owning state through the relevant manager. For settings, inspect the path and listener registration. For MarkDB, inspect the application API first, then the manager and storage layer.
- Check whether the failure occurs before or after the shared context is created. Shared-service failures and application failures have different recovery behavior.
- Reproduce persistence failures with temporary test data or the existing in-memory adapters in runtime tests. Do not use a personal vault.
- Confirm cleanup after the failure: listeners, timers, application maps, open database handles, pending writes, and saved state.
- Add a regression test before changing unrelated code.

Avoid logging vault contents, credentials, or machine-specific paths. Keep diagnostics local and remove temporary debug output before submitting.

## Testing runtime changes

Use the package scripts from the repository root:

    npm run test:plugin

This runs the runtime tests under tests/runtime/, including application lifecycle, settings, MarkDB, FileStream, WAL, and index behavior.

For tooling changes, run:

    npm run test:scripts

Before submitting a runtime change, also run:

    npm run lint
    npm run build

Use npm run deploy-test only for UI or Obsidian integration work, and confirm that the configured destination is a dedicated test vault. See the [contributor workflow](../contributors/workflow.md) and [development setup](../contributors/setup.md) for command and test-vault rules.

## Related documentation

- [Application development](../guides/application-development.md)
- [Application lifecycle](../guides/application-lifecycle.md)
- [Application context](../guides/application-context.md)
- [Runtime architecture](../architecture/runtime.md)
- [Application architecture](../architecture/applications.md)
- [Settings API](../api/settings.md)
- [DirtyObject API](../api/dirty-object.md)
- [MarkDB architecture](../architecture/markdb.md)
- [ADR index](../adr/README.md)
