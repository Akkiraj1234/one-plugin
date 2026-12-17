# Settings architecture

Settings are a shared runtime service implemented by
[`OnePluginSettingTab`](../../src/core/platform/settings/settingstab.ts). The
settings tab owns loading, default merging, change observation, persistence,
and the settings containers supplied to applications.

## Data ownership

The persisted root object has two kinds of data:

- plugin-wide settings at the root, such as `databasePath`;
- application settings under each application ID.

At initialization, saved data is normalized to an object, root defaults are
merged, and each registered application's defaults are merged with its saved
object. An application owns its own namespace. It should validate its settings
and should not mutate another application's namespace.

The settings tab wraps the merged object in `DirtyObject`. A mutation marks the
object dirty and emits a path-based change event. The tab schedules persistence
and flushes pending persistence during runtime shutdown. A failed save is
reported and leaves the object dirty so a later change or explicit flush can
try again.

## Application context

The runtime exposes a narrow `SettingContext` rather than the settings tab:

```text
ApplicationContext.setting
  ├── getSetting()       -> application's settings object
  ├── createContainer()  -> application's settings UI container
  └── register(path, cb) -> unsubscribe function
```

`createContainer()` creates a settings-area element owned by the application.
`register()` observes a dotted path and returns an unsubscribe function. The
event tree notifies listeners registered for the changed path and its parent
paths. Listener failures are logged without stopping other listeners.

The returned settings object is live. Mutate it through the documented
[Settings API](../api/settings.md), and use the [DirtyObject guide](../guides/dirty-object.md)
for asynchronous mutation rules. Do not mutate settings from a change listener
unless the resulting feedback loop is intentional.

## Persistence timing

The accepted settings decision is recorded in [ADR 0003](../adr/0003-settings-state-and-change-notifications.md):
changes are persisted through a delayed save, saves use immutable snapshots,
shutdown flushes pending work, and `safeDirty` is required when an asynchronous
operation must serialize mutation and save behavior.

The current settings implementation clears its existing timer and creates a new
1.5-second timer on each change. ADR 0003 says that a later change must not
reset an already scheduled timer. This is an implementation/specification gap,
not a new architecture rule; the ADR remains the decision record. Do not use
timer-reset behavior as a compatibility contract until the implementation and
ADR are reconciled.

## UI and lifecycle

The settings tab renders the plugin-wide database path and reattaches registered
application containers when the display is rebuilt. Applications provide their
own settings controls inside their container; the shared tab owns persistence
and the outer layout.

The runtime initializes settings before creating application contexts and flushes
settings before it closes MarkDB during shutdown. Applications should not call
the settings tab directly or persist the whole settings object themselves.

For practical settings controls, see [Application Development](../guides/application-development.md).
For the public object and callback contract, see the [Settings API](../api/settings.md).
