<!-- markdownlint-disable MD010 -->

# Application Settings

OnePlugin manages [settings](../../adr/0003-settings-state-and-change-notifications.md) loading, change tracking, and persistence. [Applications](../../adr/0001-application-structure-and-boundaries.md#decision) define defaults and provide their own settings UI when needed.

## Define Defaults

Add `default_settings` to your `ApplicationDefinition`:

```ts
default_settings: {
    theme: 'default',
    showStatistics: true,
},
```

Settings are stored under the application ID. Saved values override defaults; missing values use defaults.

## Access Settings

Use `getSetting()` to read or update settings and `createContainer()` to render application controls.

```ts
const settings = context.setting.getSetting();
const appSettings = settings['hobby-manager'];

const container = context.setting.createContainer('hobby-manager');
```

- Settings are shared through one settings object.
- Each application should modify only its own settings.
- Containers separate UI, not settings data.
- Reusing a container ID returns the existing container.

## Persistence

- Changes are tracked automatically.
- Settings are saved after 1.5 seconds without further changes.
- Pending changes are saved during plugin shutdown.
- No manual save method is exposed to applications.

## Listen for Changes

Use `register()` to observe changes at a settings path:

```ts
const unsubscribe = context.setting.register('hobby-manager.theme', (value) => {
	if (typeof value === 'string') applyTheme(value);
});
```

- Parent-path listeners receive notifications for nested changes.
- Child-path listeners do not receive notifications when only a parent is replaced.
- Registration does not trigger an initial callback.
- Call the returned `unsubscribe()` function when no longer needed.
- Paths use dot-separated property names; empty segments are not allowed.

## References

- [Settings ADR](../../adr/0003-settings-state-and-change-notifications.md)
- [Settings context](../../../src/core/types.ts)
- [Settings manager](../../../src/core/platform/settings/settingstab.ts)
