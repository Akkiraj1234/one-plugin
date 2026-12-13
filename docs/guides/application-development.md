<!-- markdownlint-disable MD010 -->

# Application development

An application is an independent feature that runs inside OnePlugin.

To add one, create its implementation, define its metadata, and register it with the application registry. The runtime handles application startup and shutdown.

Follow the steps below to create your first application.

## 1. Create an application directory

Create a directory inside `src/apps/`:

```text
src/apps/example/
├── index.ts
├── metadata.ts
└── ...
```

Use the files for these purposes:

- `index.ts` — Application implementation.
- `metadata.ts` — Application definition and factory.
- Other files — Application-specific components, logic, styles, and utilities.

You can use [`src/apps/hobbyManager/`](../../src/apps/hobbyManager/) as a reference for the existing project structure.

## 2. Implement the application

In `index.ts`, create a class that implements the `Application` interface.

```ts
import type { Application, ApplicationContext } from '@/core/types';

export class ExampleApplication implements Application {
	private context?: ApplicationContext;

	async initialize(context: ApplicationContext): Promise<void> {
		this.context = context;

		// Prepare the application and access shared services.
	}

	async start(): Promise<void> {
		// Start the application's functionality.
	}

	async destroy(): Promise<void> {
		// Remove listeners, stop tasks, and release resources.
		this.context = undefined;
	}
}
```

Every application implements three methods:

- `initialize(context)` — Receives the shared context and prepares the application.
- `start()` — Starts the application's functionality.
- `destroy()` — Cleans up resources owned by the application.

You do not call these methods yourself. The runtime manages them.

Read the [Application lifecycle guide](application-lifecycle.md) to understand when each method is called and how to handle failures and cleanup.

## 3. Define application metadata

In `metadata.ts`, define how OnePlugin should identify and create your application.

```ts
import type { ApplicationDefinition } from '@/core/types';
import { ExampleApplication } from './index';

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

The definition contains:

| Property           | Purpose                                                       |
| ------------------ | ------------------------------------------------------------- |
| `id`               | Unique identifier and settings namespace for the application. |
| `name`             | Application name.                                             |
| `default_settings` | Default settings for the application.                         |
| `create`           | Factory that creates an application instance.                 |

The `id` must be unique. The registry rejects duplicate IDs.

Keep the ID stable after release. Changing it means the application will use a different settings namespace, so existing saved settings will no longer be associated with the new ID.

## 4. Register the application

Creating the application directory and metadata does not register or activate it.

Applications are registered manually in [`src/registry.ts`](../../src/registry.ts).

First, import your metadata alongside the existing application imports:

```ts
import example from '@/apps/example/metadata';
```

Then add your application alongside the existing registrations:

```ts
applicationRegistry.register(example);
```

Do not create another registry instance. Add your registration to the existing `applicationRegistry`.

Once registered, the runtime will load your application when OnePlugin starts. You do not need to create the application instance or call its lifecycle methods yourself.

## 5. Use the shared services

Applications receive an `ApplicationContext` during `initialize()`. Use the capabilities provided by that context and the supported shared modules.

Do not create separate instances of OnePlugin's shared services or depend on their internal implementation.

See the relevant documentation:

- [Application context](application-context.md) — Available context properties and their boundaries.
- [Settings API reference](../api/settings.md) — Read settings and subscribe to changes.
- [MarkDB guide](markdb.md) — Create and work with application databases.
- [Public API reference](../api/README.md) — Shared modules available through `@modules`.

## 6. Test your application

Add tests for the behaviour you introduce. Also check that your application releases its resources correctly when `destroy()` is called.

Run the project checks:

```bash
npm run test:plugin
npm run lint
npm run build
```

For UI changes, test the plugin in a dedicated Obsidian test vault:

```bash
npm run deploy-test
```

Before submitting your changes, follow the [Contributor workflow](../contributors/workflow.md).

For a deeper explanation of how applications fit into OnePlugin, see the [Application architecture guide](../architecture/applications.md).
