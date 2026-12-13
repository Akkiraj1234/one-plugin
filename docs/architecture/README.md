# Architecture

This section explains how the current OnePlugin runtime is structured, which
component owns each responsibility, and how the components work together. It
does not define public method contracts or record design rationale.

Use the [API reference](../api/README.md) for public contracts, the
[developer guides](../guides/README.md) for task instructions, and the
[ADR index](../adr/README.md) for decisions and their consequences.

## Topic map

| Topic | Read this when you need to understand… | Implementation |
| --- | --- | --- |
| [Runtime](runtime.md) | Plugin startup, shutdown, shared services, and failure boundaries. | [`src/core/runtime.ts`](../../src/core/runtime.ts), [`src/main.ts`](../../src/main.ts) |
| [Applications](applications.md) | Definitions, registration, ownership, context, and lifecycle relationships. | [`src/core/types.ts`](../../src/core/types.ts), [`src/registry.ts`](../../src/registry.ts) |
| [Settings](settings.md) | Shared settings ownership, tracking, notifications, and persistence. | [`src/core/platform/settings/`](../../src/core/platform/settings/) |
| [MarkDB](markdb.md) | Database ownership, persistence layers, and storage boundaries. | [`src/core/markdb/`](../../src/core/markdb/) |
| [Modules](modules.md) | Public exports and the boundary between reusable modules and internals. | [`src/modules/`](../../src/modules/), [`src/utils/`](../../src/utils/) |
| [Build](build.md) | TypeScript bundling, generated output, and CSS assembly. | [`esbuild.config.mjs`](../../esbuild.config.mjs), [`scripts/build/`](../../scripts/build/) |
| [Widgets](widgets.md) | The current placeholder status of widget definitions. | [`src/core/types.ts`](../../src/core/types.ts) |

## Suggested reading paths

- New contributor: [Runtime](runtime.md) → [Applications](applications.md) →
  the relevant subsystem page.
- Application author: [Applications](applications.md) → [Application contracts
  API](../api/applications.md) → [Application Development](../guides/application-development.md).
- Runtime contributor: [Runtime Development Guide](../guides/runtime-development.md)
  → the owning architecture page → the relevant ADR.
- MarkDB contributor: [MarkDB](markdb.md) → [MarkDB API](../api/markdb.md) →
  the owning MarkDB ADR listed in the [ADR ownership map](../adr/README.md#decision-ownership).

Each topic page labels inactive, proposed, or placeholder behavior. Treat the
current source and tests as the implementation reference when a proposed ADR
or historical document differs from the running code.
