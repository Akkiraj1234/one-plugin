# Settings guide

Define application defaults in `ApplicationDefinition.default_settings`. Values are stored under the application ID and merged with saved values when the plugin loads.

```ts
const settings = context.setting.getSetting();
const ownSettings = settings['example'] as { enabled?: boolean };
const container = context.setting.createContainer('example');

const unsubscribe = context.setting.register('example.enabled', (value) => {
  if (typeof value === 'boolean') updateUI(value);
});
```

Use only your application's namespace. Containers separate UI; they do not isolate data. Paths are dot-separated, empty segments are invalid, and registration does not invoke an initial callback. Parent listeners receive nested changes. Always retain and call the unsubscribe function when the subscription is no longer needed.

Settings persistence is centralized and debounced. Applications do not call the manager's save methods. See [settings architecture](../architecture/settings.md) and [ADR 0003](../adr/0003-settings-state-and-change-notifications.md).
