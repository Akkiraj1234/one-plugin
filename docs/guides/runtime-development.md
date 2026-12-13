# Runtime development guide

This guide is for contributors changing or debugging the OnePlugin runtime. It
explains how to find the owner of a behavior and validate a runtime change. The
[runtime architecture](../architecture/runtime.md) is the authoritative page
for the current startup and shutdown design; the [application lifecycle
guide](application-lifecycle.md) is the application-facing contract.

## Read before changing runtime code

- [Architecture index](../architecture/README.md) — system ownership and relationships.
- [Runtime architecture](../architecture/runtime.md) — current runtime flow.
- [Application architecture](../architecture/applications.md) — registration and context boundaries.
- [Modules architecture](../architecture/modules.md) — public versus internal exports.
- [ADR index](../adr/README.md) — decisions that constrain the change.
- [Package scripts](../contributors/scripts.md) — command effects.

Do not treat planned widgets, proposed ADR details, or unregistered application
source as active runtime behavior.

## Runtime structure

| Area | Start here | Owns |
| --- | --- | --- |
| Plugin entry | [`src/main.ts`](../../src/main.ts) | Obsidian `onload` and `onunload` delegation. |
| Registration | [`src/registry.ts`](../../src/registry.ts) | Explicit application definitions. |
| Registry | [`src/core/registry.ts`](../../src/core/registry.ts) | Definition storage and duplicate-ID checks. |
| Runtime | [`src/core/runtime.ts`](../../src/core/runtime.ts) | Shared service setup, application loading, failures, and cleanup. |
| Contracts | [`src/core/types.ts`](../../src/core/types.ts) | Context and lifecycle interfaces. |
| Settings | [`src/core/platform/settings/`](../../src/core/platform/settings/) | Settings state, UI containers, notifications, and persistence. |
| MarkDB | [`src/core/markdb/`](../../src/core/markdb/) | Database lifecycle and storage implementation. |
| Public modules | [`src/modules/`](../../src/modules/) | Selected exports available to applications. |

## Trace a runtime change

1. Name the observable behavior and the entry point that triggers it.
2. Find the owning source file using the table above.
3. Follow inputs through callers, types, state, persistence, notices, and
   cleanup. Check tests before deciding where to patch.
4. Confirm whether the behavior is a runtime contract, an internal detail, or
   an architectural decision. Keep the change in the owning layer.
5. Check compatibility-sensitive values: application IDs, settings paths,
   public exports, lifecycle methods, persisted MarkDB formats, and error codes.
6. Update the owning documentation page. Put signatures in API docs, current
   design in architecture docs, task steps here or in another guide, and
   rationale in an ADR.

The exact startup and shutdown sequence is maintained in [Runtime architecture](../architecture/runtime.md).

## Shared services

| Service | Runtime owner | Application entry point | Detailed reference |
| --- | --- | --- | --- |
| Settings | `OnePluginSettingTab` | `context.setting` | [Settings API](../api/settings.md) |
| MarkDB | `MarkDb` | `context.markdb` | [MarkDB API](../api/markdb.md) |
| Shared utilities | Selected module exports | `@/modules` | [API reference](../api/README.md) |

Applications must not construct the runtime-owned services or reach into their
private state. If a change needs a new application capability, treat it as a
public boundary change and review [ADR 0008](../adr/0008-public-api-and-module-boundaries.md).

## Debugging workflow

Use a small, repeatable reproduction:

- Start at the failing boundary: plugin load, application startup, settings
  mutation, database operation, or unload.
- Check runtime console logs and Obsidian notices. Startup and cleanup failures
  are reported by the runtime; do not hide them with fallback behavior.
- Determine whether the failure occurs before or after `ApplicationContext` is
  created. Shared-service failures and application failures have different
  recovery behavior.
- Inspect the owning state: settings paths/listeners, application maps, database
  handles/pending writes, or lifecycle-bound registrations.
- Confirm cleanup after failure: listeners, timers, open handles, pending saves,
  and runtime references.
- Add a regression test before changing unrelated code.

Keep diagnostics local. Never log vault contents, credentials, or machine-
specific paths.

## Testing runtime changes

Use the commands described in [Package scripts](../contributors/scripts.md).
Runtime and plugin behavior belongs under [`tests/runtime/`](../../tests/runtime/);
development tooling belongs under [`tests/scripts/`](../../tests/scripts/).

For a runtime change, run the focused plugin tests first, then the relevant
lint/build checks. Use deployment only for UI or Obsidian integration work and
only with a dedicated test vault. Record commands that were actually run in
the pull request.

## Related documentation

- [Application development](application-development.md)
- [Application lifecycle](application-lifecycle.md)
- [Application context](application-context.md)
- [Runtime architecture](../architecture/runtime.md)
- [Architecture Decision Records](../adr/README.md)
