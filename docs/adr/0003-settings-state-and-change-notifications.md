<!-- markdownlint-disable MD036 MD010 MD007-->

# ADR 0003: Settings State and Change Notifications

> **Author** : [Akhand Raj](https://github.com/Akkiraj1234)  
> **Status** : Accepted  
> **Date** : 22 November 2026  
> **Decision:** Use one shared settings object with dirty tracking, debounced saving, and path-based change listeners.

## Overview

This ADR defines how OnePlugin settings are loaded, updated, saved, and shared with applications.

Applications access the complete settings object through `SettingContext.getSetting()`. `DirtyObject` tracks changes and creates save snapshots, while `settingEventTree` manages path-based change notifications.

For ADR conventions and the complete decision index, see the [ADR index](README.md).

## Table of Contents

- [Context](#context)
- [Decision](#decision)
    - [ADR 0003.001: Shared Settings Object](#adr-0003001-shared-settings-object)
    - [ADR 0003.002: Change Tracking and Persistence](#adr-0003002-change-tracking-and-persistence)
    - [ADR 0003.003: Path-Based Change Notifications](#adr-0003003-path-based-change-notifications)
    - [ADR 0003.004: Application Settings UI](#adr-0003004-application-settings-ui)
    - [ADR 0003.005: Usage Rules and Limitations](#adr-0003005-usage-rules-and-limitations)
- [Alternatives Considered](#alternatives-considered)
- [Consequences](#consequences)
- [Version History](#version-history)

## Context

Each application provides default settings under its application ID. During initialization, saved settings are merged with these defaults so that missing values from newer defaults are preserved.

Applications also need to react to setting changes. For example, a listener registered for `hobby-manager` should be notified when `hobby-manager.enabled` changes.

Saving after every change creates unnecessary writes, while saving only during shutdown risks losing recent changes. The settings system must handle both concerns.

## Decision

### ADR 0003.001: Shared Settings Object

**V0.1**

`OnePluginSettingTab` loads saved settings, merges them with the defaults, and wraps the resulting object in `DirtyObject`.

Applications access the complete settings object:

```ts
const settings = context.setting.getSetting();
const hobbyManager = settings['hobby-manager'];
```

Each application should only read and update its own settings. Plugin-wide settings, such as `databasePath`, remain in the same object.

The shared object is mutable, and ownership is maintained through developer conventions rather than runtime restrictions.

### ADR 0003.002: Change Tracking and Persistence

**V0.1**

`DirtyObject` uses a recursive Proxy to track changes to nested plain objects and arrays. It records mutation paths and maintains a shared dirty state.

- Saving is scheduled 1.5 seconds after a change.
- Further changes do not reset an already scheduled timer.
- Nearby changes are grouped into one save.
- `DirtyObject.save()` creates an immutable snapshot and persists it through `plugin.saveData()`.
- `flushSave()` cancels the pending timer and attempts to save the latest settings during shutdown.
- Failed saves are logged, and the object remains dirty.
- There is no automatic retry loop.

Another change or a shutdown save attempt can trigger another save.

**Concurrency Limitation**

`DirtyObject.save()` acquires a mutex while creating and persisting its snapshot. However, direct Proxy mutations do not acquire this mutex.

A direct mutation during an ongoing save can occur while an older snapshot is being persisted. The newer mutation remains dirty, but may not be included in that snapshot.

This is a known V1 limitation. Developers must use `safeDirty()` for operations that access or modify shared settings across asynchronous boundaries.

```ts
await dirty.safeDirty(async (settings) => {
	settings['hobby-manager'].enabled = false;

	await someAsyncOperation();

	settings['hobby-manager'].theme = 'dark';
});
```

`safeDirty()` serializes protected operations against other mutex-protected operations, including saves.

### ADR 0003.003: Path-Based Change Notifications

**V0.1**

`settingEventTree` uses a Trie to store listeners by dot-separated paths.

For example, registering `hobby-manager.enabled` creates:

```text
root
└── hobby-manager
    └── enabled
```

When `hobby-manager.enabled` changes, listeners registered for both `hobby-manager` and `hobby-manager.enabled` are notified.

Each listener receives the current value at its registered path.

- `register(path, callback)` registers a listener.
- Registration returns an unsubscribe function.
- Listener errors are logged without stopping other listeners.

### ADR 0003.004: Application Settings UI

**V0.1**

Applications can request their own settings container through `createContainer(id)`.

- Containers are added to OnePlugin's settings tab.
- Applications do not need a container if they have no settings UI.
- Root settings currently include the database path control.
- The database path Save button updates `databasePath` in memory. Normal dirty tracking handles persistence.

### ADR 0003.005: Usage Rules and Limitations

**V0.1**

Applications must follow these rules:

1. Always update the object returned by `getSetting()`. Changes to copied objects are not tracked.
2. Use `safeDirty()` for operations that access or modify shared settings across asynchronous boundaries.
3. Avoid changing settings inside listener callbacks to prevent additional notifications and potential loops.
4. Listener paths use dots as separators. Setting keys containing dots are unsuitable for path-based listeners.
5. Each application is responsible for validating its own settings values.
6. Do not assume a delayed save has succeeded. Save failures are logged.

## Alternatives Considered

1. **Save only during shutdown:** Rejected because unexpected shutdowns could cause recent changes to be lost.
2. **Save after every mutation:** Rejected because frequent UI changes create unnecessary writes.
3. **Use a flat listener map:** Rejected because parent-path notifications require manual prefix matching.
4. **Give every application a separate settings store:** Rejected because Obsidian already stores plugin data in one object.
5. **Make settings immutable:** Rejected because applications need simple, direct updates.
6. **Add automatic retries:** Rejected because retry rules and failure handling have not been designed.

## Consequences

- Settings are stored and saved through one central system.
- Nearby changes are grouped into fewer storage writes.
- Applications can listen to exact and parent setting paths.
- Settings ownership relies on developer conventions.
- The current API does not provide strong type safety.
- Direct Proxy mutations are not automatically synchronized with ongoing saves.
- `safeDirty()` provides synchronization for protected asynchronous operations.
- Listener errors do not stop other listeners.
- Dot-separated paths limit which setting keys can be observed.

## Version History

**V0.1**

Initial accepted decision defining shared settings, dirty tracking, debounced persistence, and path-based change notifications.
