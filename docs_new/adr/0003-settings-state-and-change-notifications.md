<!-- markdownlint-disable MD036 MD010 MD007-->

# ADR 0003: Settings State and Change Notifications

**Author:** [Akhand Raj](https://github.com/Akkiraj1234)  
**Status:** Accepted  
**Date:** 10 December 2026

## Table of Contents

- [Context](#context)
- [Decision](#decision)
    - [ADR 0003.001: Shared Settings Object](#adr-0003001-shared-settings-object)
    - [ADR 0003.002: Proxy-Based Change Tracking](#adr-0003002-proxy-based-change-tracking)
    - [ADR 0003.003: Debounced Persistence](#adr-0003003-debounced-persistence)
    - [ADR 0003.004: Hierarchical Change Notifications](#adr-0003004-hierarchical-change-notifications)
    - [ADR 0003.005: Separate Settings UI](#adr-0003005-separate-settings-ui)
- [Alternatives Considered](#alternatives-considered)
- [Consequences](#consequences)

## Context

[OnePlugin applications](./0001-application-structure-and-boundaries.md#decision) share Obsidian's plugin-level storage for persistence.

A shared settings architecture is needed to manage application defaults, track changes, persist updates, and notify applications when relevant settings change.

## Decision

### ADR 0003.001: Shared Settings Object

OnePlugin uses a single settings object for all applications and plugin-wide configuration.

- Application settings are grouped under their application IDs.
- Plugin-wide settings remain at the root.
- Saved values override defaults, while missing values retain their defaults.
- Applications are responsible for modifying only their own settings.

### ADR 0003.002: Proxy-Based Change Tracking

The shared settings object is managed through [DirtyObject](../developers/architecture/DIRTY-OBJECT.md).

- Nested mutations are tracked through a proxy.
- Successful mutations report their property paths.
- The settings manager uses these changes to coordinate persistence and notifications.

### ADR 0003.003: Debounced Persistence

Settings changes are persisted through Obsidian's `saveData()` API.

- Changes are saved after 1.5 seconds without further mutations.
- Further changes reset the pending save timer.
- Pending changes are flushed during plugin shutdown.
- Failed saves leave the settings dirty; automatic retries are not provided.

### ADR 0003.004: Hierarchical Change Notifications

Settings listeners are registered against dot-separated property paths.

- Changes notify listeners registered at the changed path and its parent paths.
- Listeners receive the current value at their registered path.
- A Trie is used to organize listeners and match paths efficiently.
- Listener failures are isolated and logged.

### ADR 0003.005: Separate Settings UI

Each application can have its own settings container.

- Containers separate application settings interfaces.
- All applications continue to use the shared settings object.
- Plugin-wide settings are rendered in the root settings section.

## Alternatives Considered

1. **Separate settings stores:** Rejected because OnePlugin uses a single plugin-level persistence system.
2. **Save every mutation:** Rejected because it creates unnecessary storage writes.
3. **Save only during shutdown:** Rejected because changes could remain unpersisted during runtime.
4. **Flat listener lookup:** Rejected because hierarchical subscriptions require parent-path matching.

## Consequences

- Settings state and persistence remain centralized.
- Application settings ownership is based on convention, not runtime enforcement.
- Parent listeners receive nested changes, but child listeners do not receive parent replacements.
- Dot-separated paths cannot reliably address property names containing periods.
- Array mutations are tracked for persistence but do not trigger path-based notifications for numeric indices.

## References

- [Settings context](../../src/core/types.ts)
- [Settings manager](../../src/core/platform/settings/settingstab.ts)
- [Settings event tree](../../src/core/platform/settings/settingeventtree.ts)
- [DirtyObject implementation](../../src/utils/dirtyObj.ts)
- [Settings guide](../developers/guides/settings.md)
