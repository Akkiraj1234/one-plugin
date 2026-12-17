<!-- markdownlint-disable MD010-->

# Application contracts API reference

These contracts define the values exchanged between the registry, runtime, and
applications. They are declared in
[`src/core/types.ts`](../../src/core/types.ts). They are runtime contracts
delivered by the plugin; they are not services created by an application.

For the structure behind these contracts, see the [application architecture](../architecture/applications.md).
For implementation steps, see [Application Development](../guides/application-development.md).

## `ApplicationDefinition`

The registry stores definitions. The runtime uses each definition to create an
independent application instance.

| Property           | Type                      | Meaning                                                                            |
| ------------------ | ------------------------- | ---------------------------------------------------------------------------------- |
| `id`               | `string`                  | Stable unique identifier and settings namespace.                                   |
| `name`             | `string`                  | Display name used in runtime notices and diagnostics.                              |
| `default_settings` | `Record<string, unknown>` | Defaults merged into the application's settings namespace.                         |
| `widgets`          | `WidgetDefinition[]`      | Optional placeholder metadata; widget runtime behavior is not currently available. |
| `create`           | `() => Application`       | Creates a fresh application instance.                                              |

Definitions must be registered explicitly through the repository registry. A
source directory or metadata file does not activate an application.

## `Application`

The factory returns an object with the following lifecycle methods:

```ts
interface Application {
	initialize(context: ApplicationContext): Promise<void>;
	start(): Promise<void>;
	destroy(): Promise<void>;
}
```

- `initialize(context)` receives the shared capabilities and prepares the
  application. Shared settings and MarkDB services are ready before it runs.
- `start()` begins active behavior after initialization succeeds.
- `destroy()` releases resources owned by the application. It can be called
  after partial initialization when startup fails, so cleanup should be safe.

Registered applications load independently. A failure in one application is
recorded and cleaned up without preventing other applications from loading.
During shutdown, the runtime attempts every successful application cleanup and
continues when one cleanup fails.

## `ApplicationContext`

The runtime passes one context to each application:

| Property  | Type                   | How to use                                                                                 |
| --------- | ---------------------- | ------------------------------------------------------------------------------------------ |
| `app`     | Obsidian `App`         | Use for the host application's supported Obsidian APIs.                                    |
| `plugin`  | Obsidian `Plugin`      | Use the plugin instance for lifecycle-bound registration and plugin APIs.                  |
| `setting` | `SettingContext`       | Read and update the application's settings namespace; see the [Settings API](settings.md). |
| `markdb`  | `MarkDbApplicationApi` | Open, create, close, or delete text databases; see the [MarkDB API](markdb.md).            |

The context does not expose runtime maps, the settings tab, the MarkDB manager,
physical database files, or another application's private state. Do not retain
or share a context as a substitute for a documented cross-application service.

## `WidgetDefinition`

The current shape is:

```ts
interface WidgetDefinition {
	id: string;
	name: string;
}
```

The runtime only collects this metadata. There is no supported widget registry,
renderer, lifecycle, or communication API. Applications must not rely on a
widget definition to communicate with another application. See the [widget
architecture](../architecture/widgets.md).

## Related contracts

- [Settings API](settings.md) — `SettingContext` methods and tracked settings.
- [MarkDB API](markdb.md) — manager operations and returned database handles.
- [Application Lifecycle](../guides/application-lifecycle.md) — startup and shutdown behavior.
- [ADR 0001](../adr/0001-application-structure-and-boundaries.md) — application ownership and lifecycle decision.
