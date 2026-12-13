<!-- markdownlint-disable MD010-->

# Application context guide

Use the `ApplicationContext` you receive in `initialize(context)` to access
Obsidian and OnePlugin capabilities. Do not create replacement settings or
MarkDB services.

```ts
import type { Application, ApplicationContext } from '@/core/types';

class ExampleApplication implements Application {
	private context?: ApplicationContext;
	private unsubscribe?: () => void;

	async initialize(context: ApplicationContext): Promise<void> {
		this.context = context;
		this.unsubscribe = context.setting.register(
			'example.enabled',
			(value) => this.applyEnabled(value),
		);

		// Prepare application-owned state here.
	}

	async start(): Promise<void> {}

	async destroy(): Promise<void> {
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		this.context = undefined;
	}

	private applyEnabled(value: unknown): void {
		// Validate and apply the application's setting.
		void value;
	}
}
```

## Use each capability

- `app` and `plugin` provide Obsidian host APIs. Follow the relevant [Obsidian
  plugin documentation](https://docs.obsidian.md/plugins/build).
- `setting` provides the application's tracked settings object, UI container,
  and change subscriptions. Use the [Settings API](../api/settings.md) for
  signatures and behavior.
- `markdb` provides the restricted database manager. Use the [MarkDB guide](markdb.md)
  for the common workflow and the [MarkDB API](../api/markdb.md) for the full
  returned-handle contract.

## Boundaries

The context is the supported runtime/application boundary. Do not reach into
runtime managers, the settings tab, MarkDB storage files, or another
application's private implementation. Use the [public module API](../api/README.md)
for reusable utilities.

Read the [Application contracts API](../api/applications.md) for the exact
context shape and the [Application lifecycle guide](application-lifecycle.md)
for when the context is available and when resources must be released.
