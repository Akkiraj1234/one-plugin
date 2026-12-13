<!-- markdownlint-disable MD010 -->

# Application context

Every registered application receives an `ApplicationContext` during `initialize(context)`. It provides access to Obsidian and OnePlugin's shared services without exposing their internal implementations.

The interface is defined in [`src/core/types.ts`](../../src/core/types.ts):

```ts
interface ApplicationContext {
	app: App;
	plugin: Plugin;
	setting: SettingContext;
	markdb: MarkDbApplicationApi;
}
```

## Capabilities

- **`app` — Obsidian application instance.** Provides access to host APIs such as the vault, workspace, and metadata cache. See the [Obsidian App and Vault documentation](https://docs.obsidian.md/plugins/vault).

- **`plugin` — OnePlugin instance.** Provides access to Obsidian's plugin APIs, including commands, events, views, and plugin data. See the [Obsidian plugin development guide](https://docs.obsidian.md/plugins/build).

- **`setting` — Shared settings capability.** Provides access to application settings, settings UI containers, and change subscriptions. See the [Settings API reference](../api/settings.md) for the contract and usage.

- **`markdb` — Restricted database capability.** Provides applications with `open`, `create`, `close`, and `delete` operations without exposing the internal MarkDB manager. See the [MarkDB guide](markdb.md) and [MarkDB API reference](../api/markdb.md).

## Context boundaries

The context is the supported boundary between applications and the runtime.

- Do not access internal runtime managers or settings implementation details.
- Do not create separate settings or MarkDB managers.
- Do not depend on another application's private implementation.
- Use the shared [public API modules](../api/README.md) for reusable functionality.

For more about how applications receive and use the context, see [Application development](application-development.md) and [Application lifecycle](application-lifecycle.md).
