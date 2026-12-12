# Architecture

OnePlugin is a single Obsidian plugin runtime that hosts independently defined applications. The plugin owns startup, shared services, and shutdown; applications own their feature behavior and resources.

```mermaid
flowchart TD
    O[Obsidian] --> M[src/main.ts]
    M --> R[src/core/runtime.ts]
    R --> S[Settings manager]
    R --> D[MarkDB manager]
    R --> C[ApplicationContext]
    C --> A[Registered applications]
    R --> W[Collected widget definitions]
```

The widget collection exists in the current runtime, but there is no supported widget communication API. Treat it as reserved infrastructure, not as an application integration contract.

## System boundaries

- **Plugin entry point:** `src/main.ts` delegates Obsidian lifecycle callbacks to `OnePluginRuntime`.
- **Composition root:** `src/registry.ts` explicitly registers application definitions.
- **Runtime:** `src/core/runtime.ts` initializes settings and MarkDB, creates contexts, loads applications independently, and performs cleanup.
- **Application contracts:** `src/core/types.ts` defines definitions, contexts, and lifecycle methods.
- **Public modules:** `src/modules/index.ts` is the application-facing export boundary.
- **Internal services:** `src/core/` and `src/utils/` contain implementation details unless re-exported through `@modules`.

## Subsystem guides

- [Runtime and plugin infrastructure](runtime.md)
- [Applications and application development](applications.md)
- [Settings](settings.md)
- [MarkDB](markdb.md)
- [Build and styling](build.md)
- [Widget status](widgets.md)
- [DirtyObject internals](../api/dirty-object.md)

## Architectural decisions

See the [ADR index](../adr/README.md) for accepted decisions about application boundaries, settings, MarkDB persistence, storage, recovery, indexing, and styling.

## Important status distinctions

- An application becomes active only when its definition is registered in `src/registry.ts`.
- `hobbyManager` is registered. `newTab` has source files and metadata but is not registered.
- `WidgetDefinition` is a placeholder type; widget runtime behavior and communication are not finalized.
- The public application API is narrower than the internal classes used to implement it.
