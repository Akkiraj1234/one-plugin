# Application architecture

Applications are independent feature units under `src/apps/<application>/`. Shared behavior belongs in `src/core/`; an application must not reach into another application's private implementation.

## Definition and lifecycle

An `ApplicationDefinition` contains `id`, `name`, `default_settings`, optional `widgets`, and a `create()` factory. The created `Application` implements:

```ts
initialize(context: ApplicationContext): Promise<void>;
start(): Promise<void>;
destroy(): Promise<void>;
```

Registration is explicit. The current composition root is [`src/registry.ts`](../../src/registry.ts), and IDs must be unique and identify the application's settings namespace.

## Application context

The runtime supplies the Obsidian `app` and `plugin`, a `SettingContext`, and the restricted MarkDB API. See [Application Context](../guides/application-context.md) and the [API reference](../api/README.md).

## Source layout

| Area | Current example |
| --- | --- |
| Registered application | [`src/apps/hobbyManager/`](../../src/apps/hobbyManager/) |
| Source present but not registered | [`src/apps/newTab/`](../../src/apps/newTab/) |
| Application metadata | `metadata.ts` in the application directory |
| Application implementation | `index.ts` and nearby application-owned modules |

## UI and styling

Applications own their UI and application-specific styles. Global `index.css` files are discovered and combined during the build; `shadow.css` is explicitly imported as text for Shadow DOM injection. Read [Build and styling](build.md) and [ADR 0002](../adr/0002-application-styling-and-css-build.md) before changing this area.

## Before modifying an application

Trace its metadata, registration, lifecycle implementation, settings access, MarkDB access, UI resources, and tests. Add or update focused tests and verify that a failure or unload cannot leak resources. Do not depend on widget communication or another application's private state.
