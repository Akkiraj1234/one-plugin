# Application Context

The runtime passes an [`ApplicationContext`](../../../src/core/types.ts) to `initialize()`. It contains Obsidian host objects plus the supported settings and MarkDB application APIs. Internal managers are not exposed as application APIs.

## `app`

`app` is Obsidian's `App` instance. Use Obsidian APIs for vault and workspace access, not Node.js filesystem APIs.

```ts
const vault = context.app.vault;
```

## `plugin`

`plugin` is the owning Obsidian `Plugin` instance, not a OnePlugin runtime manager. It exposes the host plugin API; for example, `context.plugin.manifest.version` is available. Prefer `setting` for application preferences so they use OnePlugin's shared defaults, tracking, and persistence.

## `setting`

`setting` implements `SettingContext` with three methods:

- `getSetting(): Record<string, unknown>` returns the shared mutable settings object. Application values are grouped under the application's stable ID. Narrow values from `unknown` before using them.
- `createContainer(id: string): HTMLElement` creates or reuses a settings-tab container for the application's controls. It separates UI, not data.
- `register(path: string, callback: (value: unknown) => void): () => void` subscribes to a dot-separated path and returns an unsubscribe function.

```ts
const pluginVersion = context.plugin.manifest.version;
const allSettings = context.setting.getSetting();
const ownSettings = allSettings['focus-timer'];

const settingsContainer = context.setting.createContainer('focus-timer');
const unsubscribe = context.setting.register(
	'focus-timer.durationMinutes',
	(value) => console.log('Duration changed:', value),
);

// In destroy():
unsubscribe();
```

Values are typed as `unknown` because the context does not provide application-specific generics. For defaults, persistence, notification behavior, and cleanup, see [Application Settings](./settings.md).

## `markdb`

`markdb` implements the restricted `MarkDbApplicationApi`:

```ts
interface MarkDbApplicationApi {
	open(name: string): Promise<MarkDbDatabase>;
	create(name: string, type?: 'text'): Promise<MarkDbDatabase>;
	close(database: MarkDbDatabase | string): Promise<void>;
	delete(database: MarkDbDatabase | string): Promise<void>;
}
```

The returned database handle supports text reads and mutations. See [MarkDB API](./markdb.md) for handle methods, UTF-8 byte offsets, persistence, and limitations.

```ts
const database = await context.markdb.open('focus-timer');
const contents = await database.read();
```

The context does not expose manager lifecycle methods such as initialization or shutdown. See the [MarkDB API guide](./markdb.md) for supported operations and source references.
