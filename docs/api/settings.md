<!-- markdownlint-disable MD010-->

# Settings API reference

Applications receive settings through `ApplicationContext.setting`. The runtime owns one shared settings store, merges application defaults with saved values, tracks mutations, and persists changes. Applications must not construct or save a settings manager.

The application-facing contract is `SettingContext` in [`src/core/types.ts`](../../src/core/types.ts):

```ts
interface SettingContext {
	createContainer(id: string): HTMLElement;
	getSetting(): Record<string, unknown>;
	register(id: string, callback: (value: unknown) => void): () => void;
}
```

## Settings ownership

Declare defaults in your application's `ApplicationDefinition.default_settings`. Values are stored under the application's registered ID. Saved values override defaults, and nested application objects are merged so newly added default fields remain available.

```ts
const definition: ApplicationDefinition = {
	id: 'example',
	name: 'Example',
	default_settings: {
		enabled: true,
		theme: 'system',
	},
	create: () => new ExampleApplication(),
};
```

Use only your own application namespace. A path such as `example.theme` means the root property `example` and nested property `theme`. Do not rely on another application's private settings shape.

## API surface

| Method                   | Returns                   | Behavior                                                          |
| ------------------------ | ------------------------- | ----------------------------------------------------------------- |
| `createContainer(id)`    | `HTMLElement`             | Returns the existing or new UI container associated with the ID.  |
| `getSetting()`           | `Record<string, unknown>` | Returns the current mutable, tracked settings object.             |
| `register(id, callback)` | `() => void`              | Registers a change listener and returns its unsubscribe function. |

The settings manager, dirty tracker, timers, and persistence methods are internal.

## `createContainer(id)`

The returned `HTMLElement` is the application-specific container in OnePlugin's settings tab. Calling the method again with the same ID returns the same element. The container controls UI placement only; it does not create a separate settings store or namespace.

Use Obsidian's `Setting` component or safe DOM APIs with the returned element:

```ts
import { Setting } from 'obsidian';

const container = context.setting.createContainer('example');

new Setting(container)
	.setName('Theme')
	.setDesc('Choose how Example should look.')
	.addDropdown((dropdown) =>
		dropdown
			.addOption('system', 'System')
			.addOption('dark', 'Dark')
			.addOption('light', 'Light')
			.setValue('system'),
	);
```

Keep the ID stable and identify the owning application.

## `getSetting()`

Returns the current mutable settings object. It is backed by the runtime tracking proxy, so normal property assignments and deletions are observed and scheduled for persistence.

Narrow your application's section locally:

```ts
interface ExampleSettings {
	enabled: boolean;
	theme: 'system' | 'dark' | 'light';
}

const settings = context.setting.getSetting();
const example = settings.example as ExampleSettings;

if (example.enabled) {
	renderEnabledState();
}

example.theme = 'dark';
delete example.enabled;
```

Behavior and boundaries:

- Mutate the returned object directly. Cloning it and mutating the clone does not update saved settings.
- The shared manager saves changes asynchronously and flushes pending settings during plugin shutdown. There is no application-facing `saveSettings()` method.
- Values are typed as `unknown` because the shared store does not know an application's shape. Define and validate a local settings type.
- Use the application ID as the top-level namespace. Plugin-wide values such as `databasePath` are not application-owned.

## `register(id, callback)`

Registers a listener for a dot-separated settings path.

- `id` must not contain an empty segment. `example..theme` throws a `TypeError`.
- The callback receives the current value at the registered path after a matching mutation.
- Registration does not invoke the callback initially. Read the current value with `getSetting()` when initial state is needed.
- A parent listener receives nested changes. A child listener does not receive a replacement of one of its parent objects.
- The callback receives `undefined` when its path cannot be resolved after a change.
- The returned function removes that registration. Retain it and call it during `destroy()`.

```ts
async initialize(context: ApplicationContext): Promise<void> {
	this.unsubscribeSettings = context.setting.register(
		'example.theme',
		(value) => {
			if (value === 'dark' || value === 'light' || value === 'system') {
				this.applyTheme(value);
			}
		},
	);
}

async destroy(): Promise<void> {
	this.unsubscribeSettings?.();
}
```

Listener failures are isolated by the settings manager, but application callbacks should still be short and handle their own expected errors.

## Related documentation

- [Application context](../guides/application-context.md) — how the settings capability is delivered.
- [Application development](../guides/application-development.md) — how to define, implement, and register an application.
- [Settings architecture](../architecture/settings.md) — internal loading, tracking, and persistence behavior.
- [ADR 0003](../adr/0003-settings-state-and-change-notifications.md) — settings state and notification design.
