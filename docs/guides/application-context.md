# Application context

`ApplicationContext` is defined in [`src/core/types.ts`](../../src/core/types.ts):

```ts
interface ApplicationContext {
  app: App;
  plugin: Plugin;
  setting: SettingContext;
  markdb: MarkDbApplicationApi;
}
```

`app` and `plugin` are the Obsidian host objects. `setting` exposes `createContainer`, `getSetting`, and `register`. `markdb` exposes only the restricted application database operations described in the [MarkDB guide](markdb.md).

The context is a capability boundary. Do not cast it to reach runtime managers or construct a second settings or MarkDB service.
