# Settings architecture

The settings manager is [`OnePluginSettingTab`](../../src/core/platform/settings/settingstab.ts). It combines registered application defaults with saved Obsidian plugin data, wraps the result in `DirtyObject`, renders the settings UI, and exposes the narrower `SettingContext` contract.

## Data shape and ownership

Plugin-wide values live at the root. Application values live under the application ID. Saved values override defaults; nested application objects are merged so missing default fields remain available.

```ts
{
  databasePath: 'OnePlugin/database',
  'hobby-manager': { enabled: true }
}
```

Applications should modify only their own settings namespace. `createContainer(id)` separates settings UI containers; it does not create a separate settings store.

## Persistence and notifications

- Mutations are tracked by `DirtyObject`.
- A save is scheduled 1.5 seconds after a mutation; another mutation resets the timer and schedules persistence again.
- Shutdown flushes pending settings changes.
- A failed save propagates to the owner and leaves the dirty state available for a later attempt; automatic retries are not provided.
- `register(path, callback)` uses dot-separated paths and returns an unsubscribe function.
- A parent listener receives nested changes; a child listener does not receive a parent replacement.
- Registration does not invoke an initial callback.

See the [Settings API reference](../api/settings.md), [`SettingContext`](../../src/core/types.ts), and [ADR 0003](../adr/0003-settings-state-and-change-notifications.md).
