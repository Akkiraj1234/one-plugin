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
- `register(path, callback): () => void` observes a dot-separated settings path. The callback receives the current value when that path or a descendant changes; registration does not call it immediately. Invoke the returned unsubscribe function during cleanup.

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

Values are typed as `unknown` because the context does not provide application-specific generics. Dot-separated paths cannot represent keys containing periods.

## `markdb`

`markdb` is the restricted `MarkDbApplicationApi`. Applications can call:

- `open(name)` to open an existing database.
- `create(name, type?)` to create a database; the supported type is `text` and defaults to `text`.
- `close(databaseOrName)` to flush and close an open database.
- `delete(databaseOrName)` to close and delete a database and its stored data.

`open()` and `create()` return a database with text-oriented operations such as `read(start?, length?)`, `write(value)`, `replace(start, length, value)`, `insert(offset, value)`, `delete(offset, length)`, and `onChange(listener)`. Writes are scheduled for persistence by MarkDB. Closing a database flushes it. `delete()` is destructive; use it only when the application intends to remove that database.

```ts
const database = await context.markdb.create('focus-timer');
await database.write(JSON.stringify({ sessions: [] }));
const contents = await database.read();
await context.markdb.close(database);
```

The application API does not expose manager lifecycle methods such as initialization or shutdown. See the [MarkDB implementation](../../../src/core/markdb/maindb.ts) only when implementation details are needed.
