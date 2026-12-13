# Application development

OnePlugin applications are explicitly registered definitions with a factory and a lifecycle implementation. Adding a directory under `src/apps/` does not activate an application.

## Current runtime model

The current runtime:

- Collects definitions from [`src/registry.ts`](../../src/registry.ts).
- Initializes the shared settings and MarkDB services before creating application contexts.
- Gives every registered application the same `ApplicationContext` object shape.
- Runs each application's `create() → initialize(context) → start()` pipeline independently.
- Continues loading other applications when one application's factory, initialization, or startup fails.
- Attempts `destroy()` for an application that was created but failed later in startup.
- Does not provide application dependencies, startup-order guarantees, runtime application discovery, or a public application-status API.
- Does not provide a widget registration or communication API yet; `widgets` is reserved infrastructure.

The [application lifecycle guide](application-lifecycle.md) documents startup and shutdown behavior in detail.

## Define an application

An `ApplicationDefinition` supplies stable metadata, default settings, optional reserved widget metadata, and a factory:

```ts
import type {
	Application,
	ApplicationDefinition,
} from '@/core/types';

class ExampleApplication implements Application {
	async initialize(context: ApplicationContext): Promise<void> {
		// Store context and register resources here.
	}

	async start(): Promise<void> {
		// Start active work here.
	}

	async destroy(): Promise<void> {
		// Release everything created by this application.
	}
}

const example: ApplicationDefinition = {
	id: 'example',
	name: 'Example',
	default_settings: {
		enabled: true,
	},
	create: () => new ExampleApplication(),
};

export default example;
```

The `id` is the application settings namespace and must be unique. The registry rejects duplicate IDs. Keep it stable after release because saved settings use it.

Define settings defaults in `default_settings`; saved application values are merged with them during shared settings initialization. See the [Settings API reference](../api/settings.md) for the exact settings contract.

## Register the definition

Register the definition from the composition root:

```ts
import example from '@/apps/example/metadata';
import { applicationRegistry } from '@/core/registry';

applicationRegistry.register(example);
```

In this repository, [`src/registry.ts`](../../src/registry.ts) currently registers Hobby Manager. The `newTab` source exists but is not active because it is not registered. Do not instantiate applications from UI code or rely on directory scanning.

## Implement the lifecycle

### `initialize(context)`

Use initialization to receive shared capabilities and prepare resources:

- Store the context or the specific capabilities the application needs.
- Read the current settings values.
- Create settings UI containers.
- Register settings listeners, Obsidian events, commands, views, and other resources.
- Prepare state needed by `start()` without starting long-running work too early.

The context is the supported boundary. Use [Application context](application-context.md), [Settings API](../api/settings.md), and the [MarkDB guide](markdb.md) for the available capabilities. Do not access runtime maps, the settings manager, the MarkDB manager, or another application's private implementation.

### `start()`

Use `start()` to begin active behavior after initialization completes. Keep startup asynchronous and bounded. If it rejects, the runtime records the application failure, attempts cleanup, and continues loading other registered applications.

Do not assume another application has started. There is no dependency or ordering contract.

### `destroy()`

Release every resource created by the application:

- Unsubscribe listeners and events.
- Clear timers and stop background work.
- Unregister views or commands owned by the application.
- Release database handles and other application-owned resources.
- Remove or reset references that would retain the application.

The runtime may call `destroy()` after partial initialization when `initialize()` or `start()` fails. Make cleanup safe when a resource was never created, and safe to call more than once from the application's perspective.

## Resource ownership

Use Obsidian's registration helpers where available, and keep cleanup with the lifecycle owner. Applications share the context but do not share private state. Cross-application communication is not currently supported.

Keep plugin runtime code browser-compatible for desktop and mobile. Node.js APIs belong in tests, build tools, and release scripts, not in `src/`.

## Testing

Add focused tests for application behavior that can run without Obsidian. Test:

- Definition registration and stable IDs.
- Settings defaults and application-owned settings behavior.
- Initialization, startup, and cleanup success paths.
- Cleanup after initialization or startup failure.
- Resource release and listener unsubscription.

For UI changes, build and deploy to a dedicated test vault. Follow the [contributor workflow](../contributors/workflow.md). For exact lifecycle guarantees, see [Application lifecycle](application-lifecycle.md), [runtime architecture](../architecture/runtime.md), and the contracts in [`src/core/types.ts`](../../src/core/types.ts).
