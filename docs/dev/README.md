# Developer Documentation

Use this index to find setup instructions, development workflows, and the current architecture notes for OnePlugin.

## Start Here

- [Getting Started](GettingStarted.md) — Install the tools, clone the repository, configure a dedicated Obsidian test vault, and submit a pull request.
- [Development Setup](DEVELOPMENT.md) — Configure and use the local development and test-vault workflow.
- [Package Scripts](SCRIPTS.md) — Find available npm commands, their effects, and release safety notes.

## Project Workflows

- [Roadmap Guide](ROADMAP.md) — Maintain the root `roadmap.md` and transfer completed tasks to the changelog.
- [Contributing Guidelines](../../CONTRIBUTING.md) — Review expectations, contribution scope, tests, and pull requests.
- [Repository Instructions for Coding Agents](../../AGENTS.md) — Required repository guidance for AI coding agents.

## Architecture

- [Architecture Overview](../../ARCHITECTURE.md) — The system-level design and links to detailed architecture notes.
- [Plugin Runtime](Architecture/PLUGIN.md) — The implemented plugin entry point, registry, runtime startup, and shutdown flow.
- [Application Architecture](Architecture/APPLICATION.md) — Reserved for application-level lifecycle and implementation details.
- [MarkDB developer guide](Architecture/MARKDB.md) — Application API, data rules, persistence, and storage boundaries.
- [Widget Architecture](Architecture/WIDGETS.md) — Reserved for the planned widget communication system.

The Plugin Runtime and MarkDB guides reflect the current source. The application and widget notes remain placeholders until their implementation details are documented.

## Historical reference

- [Legacy MarkDB Implementation](legacy/legacy-markdb-implementation.md) — Preserved documentation for the implementation replaced by the proposed MarkDB design.
