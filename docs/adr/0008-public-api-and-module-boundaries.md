# ADR 0008: Public API and Module Boundaries

**Status:** Accepted  
**Date:** 13 December 2026

## Context

OnePlugin contains runtime managers, storage components, settings UI code, and
shared utilities. Applications need reusable capabilities, but importing
internal source files would couple them to implementation details and make
resource ownership unclear.

The repository therefore has two kinds of application contract:

- capabilities delivered through `ApplicationContext`, such as settings and
  MarkDB;
- selected reusable exports collected by `src/modules/index.ts`.

The boundary must be explicit so that an export is not mistaken for ownership
of the service that implements it.

## Decision

### 0008.001: Canonical module barrel

[`src/modules/index.ts`](../../src/modules/index.ts) is the canonical source
barrel for selected application-facing exports. Only values explicitly
re-exported by that file are part of the shared module surface. Internal files
under `src/core/` and `src/utils/` are not public merely because they are
importable by the build.

The current barrel exports selected MarkDB types/helpers, `FileStream` and its
read result types, `DirtyObject`/`safeDirty`, and shared utility functions.

### 0008.002: Context capabilities remain runtime-owned

The runtime creates settings and MarkDB services and supplies them through
`ApplicationContext`. Applications use `SettingContext` and
`MarkDbApplicationApi`; they do not construct `OnePluginSettingTab`, `MarkDb`,
or storage managers themselves.

The returned MarkDB database handle is usable through the documented handle
methods, but its persistence coordination and physical storage remain owned by
MarkDB.

### 0008.003: Internal storage is not an application contract

Lower-level exports such as `FileStream` and text/path helpers are documented
as lower-level integrations. They do not grant access to MarkDB lifecycle
management, chunk/index ownership, WAL state, or direct vault file ownership.
Applications should prefer `context.markdb` for database work.

### 0008.004: Compatibility and runtime constraints

Changes to the module barrel, context contracts, exported names, and return
shapes are compatibility-sensitive. New exports require a stable responsibility
and API documentation. Runtime exports must remain compatible with Obsidian
desktop and mobile and must not introduce Node-only dependencies.

The source barrel is the contract; an alias is only valid when the TypeScript
and bundler configurations both resolve it. The current build config resolves
the `@` source alias, while `@modules` is declared in TypeScript paths but is
not configured as an esbuild alias. Documentation therefore uses the
build-compatible `@/modules` path until that configuration is aligned.

## Alternatives considered

1. **Let applications import any `src/` file:** Rejected because it exposes
   implementation details and bypasses lifecycle ownership.
2. **Expose every runtime manager through the barrel:** Rejected because
   applications should receive capabilities, not service ownership.
3. **Create a separate package for every shared helper:** Rejected because the
   current plugin has one small, explicit shared module boundary.

## Consequences

- Applications have one documented barrel for reusable exports.
- Settings and MarkDB remain centrally owned runtime services.
- Lower-level storage exports can support specialized integrations without
  becoming the normal application path.
- Public API changes require updates to API documentation and compatibility
  review.
- The `@modules`/esbuild alias mismatch remains a tooling issue; this ADR does
  not silently claim that alias is currently bundle-safe.

## Related decisions and references

- [ADR 0001: Application structure and boundaries](0001-application-structure-and-boundaries.md)
- [ADR 0003: Settings state and change notifications](0003-settings-state-and-change-notifications.md)
- [ADR 0004: MarkDB architecture and persistence](0004-markdb-architecture-and-persistence-strategy.md)
- [API reference](../api/README.md)
- [Modules architecture](../architecture/modules.md)
