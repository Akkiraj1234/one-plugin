<!-- markdownlint-disable MD036 MD010 MD007-->

# ADR 0001: Application Structure and Boundaries

**Author:** [Akhand Raj](https://github.com/Akkiraj1234)  
**Status:** Accepted  
**Date:** 10 December 2026

## Table of Contents

- [Context](#context)
- [Decision](#decision)
    - [0001.001: Application Ownership](#adr-0001001-application-ownership)
    - [0001.002: Definition and Registration](#adr-0001002-definition-and-registration)
    - [0001.003: Runtime and Lifecycle Ownership](#adr-0001003-runtime-and-lifecycle-ownership)
    - [0001.004: Shared Context and Service Boundaries](#adr-0001004-shared-context-and-service-boundaries)
    - [0001.005: Runtime Compatibility](#adr-0001005-runtime-compatibility)
    - [0001.006: Widget Status](#adr-0001006-widget-status)
    - [0001.007: Application UI and Styling](#adr-0001007-application-ui-and-styling)
- [Alternatives Considered](#alternatives-considered)
- [Consequences](#consequences)
- [Implementation References](#implementation-references)

## Context

OnePlugin hosts multiple applications inside one Obsidian plugin. Each application needs a clear place for its code and a stable contract for registration, shared services, and lifecycle. Without those boundaries, applications can become coupled to each other or to runtime internals.

## Decision

### ADR 0001.001: Application Ownership

Each application owns its implementation and application-specific resources under `src/apps/<application>/`. Shared plugin behavior belongs in `src/core/`; application code may use shared core services but must not depend on another application's private implementation.

Each application has a unique ID, which also identifies its settings namespace.

### ADR 0001.002: Definition and Registration

An application is described by an `ApplicationDefinition` and created through its `create()` factory. Its definition provides a stable, unique `id`, display `name`, `default_settings`, and optional widget definitions.

Applications are registered explicitly through `src/registry.ts` and `ApplicationRegistry`. Duplicate application IDs are rejected. Registration is currently static; adding source files alone does not activate an application.

### ADR 0001.003: Runtime and Lifecycle Ownership

The plugin entry point delegates startup and shutdown to `OnePluginRuntime`.

The runtime initializes shared services and provides each application with an `ApplicationContext`. Each application follows the lifecycle contract of `initialize(context)`, `start()`, and `destroy()`.

Applications are independent and must not depend on another application's startup, initialization, or shutdown. The runtime must not require a specific execution order between applications. Each application is initialized and started independently, allowing applications to operate without dependencies on one another.

A failed application must be cleaned up and recorded without preventing other applications from starting or running.

During shutdown, the runtime must attempt to destroy every successfully started application. A failure during one application's cleanup must not prevent cleanup of other applications or shared services.

Applications must release resources they own in `destroy()`. Use Obsidian's registration and cleanup APIs for lifecycle-bound events and UI resources.

### ADR 0001.004: Shared Context and Service Boundaries

The runtime provides each application with an `ApplicationContext`, defined in `src/core/types.ts`. It contains the Obsidian app and plugin, the settings context, and the restricted application-facing MarkDB API.

Applications use these shared contracts instead of reaching into runtime manager internals or another application's private state. Settings ownership and persistence follow [ADR 0003](./0003-settings-state-and-change-notifications.md); MarkDB behavior remains within the MarkDB boundary.

### ADR 0001.005: Runtime Compatibility

Code under `src/` runs inside Obsidian's plugin environment. Use Obsidian and browser-compatible APIs, and do not use Node.js-only modules or APIs in runtime code. Account for both desktop and mobile rather than assuming Electron is available.

### ADR 0001.006: Widget Status

Widget definitions are optional in `ApplicationDefinition` and are collected by the runtime. However, there is no finalized application-facing widget registration or communication API.

Do not rely on widget integration as a supported application contract until a separate decision defines its API and lifecycle.

### ADR 0001.007: Application UI and Styling

Applications own their UI and application-specific styles. Global and Shadow DOM stylesheet ownership and build behavior are defined in [ADR 0002](./0002-application-styling-and-css-build.md).

## Alternatives Considered

1. **Discover applications by scanning `src/apps/`:** Rejected because explicit registration makes activation and ordering reviewable and predictable.
2. **Let applications instantiate one another:** Rejected because it couples private implementations and complicates independent lifecycle handling.
3. **Expose runtime managers directly:** Rejected because applications should depend on supported context contracts, not manager implementation details.
4. **Treat widgets as a supported integration API now:** Rejected because their application-facing API and lifecycle are not finalized.

## Consequences

- Each application has a clear boundary and responsibility.
- New applications require a definition and an explicit registry entry.
- Application IDs identify their settings namespaces.
- Applications remain independent and do not require startup or shutdown dependencies on one another.
- A failure in one application does not prevent other applications from operating.
- Changes to `ApplicationDefinition`, `ApplicationContext`, or lifecycle methods affect every application and must be treated as contract changes.
- Shared services remain centrally owned, while application-specific behavior remains local.
- Application code must remain compatible with Obsidian's desktop and mobile runtime.
- Widget definitions can be collected, but widget integration remains unsupported until its contract is separately accepted.

## Implementation References

- [Application contracts](../../src/core/types.ts)
- [Application registry](../../src/core/registry.ts)
- [Static application registration](../../src/registry.ts)
- [Runtime lifecycle and shared context](../../src/core/runtime.ts)
- [Plugin entry point](../../src/main.ts)
- [Settings decisions](./0003-settings-state-and-change-notifications.md)
- [Application styling decisions](./0002-application-styling-and-css-build.md)
