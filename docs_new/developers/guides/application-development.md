# Application Development

An application is an independently implemented feature that the OnePlugin runtime creates and supplies with shared services. Application folders are grouped by feature under `src/apps/`; the internal layout is up to the application, but keep its implementation and metadata together.

## Definition Contract

`ApplicationDefinition` is declared in [`src/core/types.ts`](../../../src/core/types.ts).

| Property           | Requirement | Purpose                                                                                                |
| ------------------ | ----------- | ------------------------------------------------------------------------------------------------------ |
| `id`               | Required    | Stable, unique key used for registration and application settings.                                     |
| `name`             | Required    | Human-readable application name.                                                                       |
| `default_settings` | Required    | Defaults stored under `id`; use `{}` when none are needed.                                             |
| `create()`         | Required    | Returns a new object implementing `Application`.                                                       |
| `widgets`          | Optional    | Widget metadata only. Widget integration is unfinished and is not a supported application feature yet. |

An `Application` implements asynchronous `initialize(context)`, `start()`, and `destroy()` methods. See [Application Lifecycle](./application-lifecycle.md) for when the runtime calls them.

## Minimal Example

Suggested layout:

```text
src/apps/focusTimer/
  index.ts
  metadata.ts
```

`index.ts`:

```ts
import type { Application, ApplicationContext } from '@/core/types';

export class FocusTimer implements Application {
	private context?: ApplicationContext;

	async initialize(context: ApplicationContext): Promise<void> {
		this.context = context;
	}

	async start(): Promise<void> {
		const settings = this.context?.setting.getSetting();
		const timerSettings = settings?.['focus-timer'];
		console.log('Focus timer settings loaded:', timerSettings);
	}

	async destroy(): Promise<void> {
		this.context = undefined;
	}
}
```

`metadata.ts`:

```ts
import type { ApplicationDefinition } from '@/core/types';
import { FocusTimer } from './index';

const focusTimer: ApplicationDefinition = {
	id: 'focus-timer',
	name: 'Focus Timer',
	default_settings: {
		durationMinutes: 25,
	},
	create() {
		return new FocusTimer();
	},
};

export default focusTimer;
```

Add the definition to the explicit registration in [`src/registry.ts`](../../../src/registry.ts):

```ts
import { ApplicationRegistry } from '@/core/registry';
import focusTimer from '@/apps/focusTimer/metadata';

export const applicationRegistry = new ApplicationRegistry();
applicationRegistry.register(focusTimer);
```

The registry rejects duplicate IDs. Adding a folder or definition alone does not activate an application; automatic discovery is not implemented.

## Registry Methods

`ApplicationRegistry` is the contributor-facing registration API in [`src/core/registry.ts`](../../../src/core/registry.ts). The plugin's registry is assembled in [`src/registry.ts`](../../../src/registry.ts).

| Method                 | Result                                                     |
| ---------------------- | ---------------------------------------------------------- |
| `register(definition)` | Adds a definition; throws if its ID is already registered. |
| `get(id)`              | Returns the definition or `undefined`.                     |
| `getAll()`             | Returns all registered definitions in registration order.  |
| `has(id)`              | Reports whether an ID is registered.                       |

These methods configure which applications the runtime will load. They are not available through `ApplicationContext` and are not runtime methods for one application to manage another.

## Boundaries

- Keep application-specific behavior in its own folder; shared functionality belongs in `src/core/`.
- Use the supplied context rather than importing another application's private implementation.
- Do not depend on another application's initialization, startup, or shutdown order. Applications are loaded independently and may start concurrently.
- Keep runtime code compatible with Obsidian desktop and mobile; do not use Node.js-only APIs under `src/`.
- Treat `widgets` as reserved until a complete widget API and lifecycle are defined.

For shared services and their application-facing methods, see [Application Context](./application-context.md).
