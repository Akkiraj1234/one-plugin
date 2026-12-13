# OnePlugin documentation

This is the canonical developer documentation for OnePlugin, an Obsidian plugin that hosts independently loaded applications and shared services.

## Choose a starting point

- **New contributor:** understand the [onePlugin](./contributors/overview.md) then [Set up the repository](contributors/setup.md), then follow [the contribution workflow](contributors/workflow.md).
- **Maintainer planning a release:** Read the [roadmap and changelog guide](contributors/roadmap.md).
- **Understanding the system:** Read [the architecture overview](architecture/README.md), then [the runtime flow](architecture/runtime.md).
- **Building an application:** Start with [application development](guides/application-development.md) and [the application-facing API reference](api/README.md).
- **Working on a subsystem:** Use the [subsystem guides](architecture/README.md#subsystem-guides).
- **Changing an architectural boundary:** Check the [ADR index](adr/README.md) before proposing a change.

## Documentation map

| Area                                   | Purpose                                                                                      |
| -------------------------------------- | -------------------------------------------------------------------------------------------- |
| [Architecture](architecture/README.md) | System boundaries, runtime flow, settings, MarkDB, applications, and build behavior.         |
| [Guides](guides/README.md)             | Task-oriented instructions for application authors and contributors.                         |
| [API reference](api/README.md)         | Public exports from `@modules` and their supported usage.                                    |
| [Contributors](contributors/README.md) | Setup, tests, deployment, review, roadmap, and release boundaries.                           |
| [ADRs](adr/README.md)                  | Accepted architectural decisions and their history.                                          |
| [User documentation](users/README.md)  | User-facing documentation; currently limited because the product is still under development. |

## Guides and API reference

Use a guide when you need to complete a development task and want the recommended sequence, examples, and project conventions. Use the API reference when you need the exact public contract: exported names, method signatures, parameters, return values, errors, and supported behavior.

For example, start with [Application development](guides/application-development.md) to learn how to build and register an application, then use the [API reference](api/README.md) to look up the settings, MarkDB, or utility APIs used by that application. Architecture pages explain internal design and boundaries; they are not substitutes for the public API contract.

## Source of truth

Documentation describes the current implementation in `src/`, `tests/`, `scripts/`, and the root configuration files. If a guide and the implementation disagree, verify the source and update the guide. Planned or placeholder behavior is labeled explicitly.

This `docs/` tree is the single canonical documentation location. Keep topic-specific detail in one page and link to it from indexes and related guides instead of duplicating it.
