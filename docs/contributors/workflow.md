<!-- markdownlint-disable MD036 -->

# Contribution workflow

Contributions to OnePlugin are mainly focused on three areas:

- **[Core and shared modules](#core-and-shared-modules)** — Improve the plugin runtime, shared infrastructure, reusable modules, and utilities.
- **[Applications](#applications)** — Add new applications or improve existing application features and behaviour.
- **[Scripts and tooling](#scripts-and-tooling)** — Improve development tools, build processes, project maintenance, and automation scripts.

Before making changes, read the documentation related to the area you want to work on.

## Table of contents

- [Important](#important)
- [Core and shared modules](#core-and-shared-modules)
- [Applications](#applications)
- [Scripts and tooling](#scripts-and-tooling)
- [Pull request contents](#pull-request-contents)

## Important

1. Read the relevant architecture guides and ADRs before changing existing behaviour or structure.
2. Keep changes focused on the area you are working on.
3. Check existing issues and discuss substantial changes before implementation; work on a separate branch.
4. Preserve compatibility-sensitive IDs, settings keys, public exports, and saved data formats.
5. Add or update tests when changing behaviour.
6. For UI changes, run `npm run deploy-test` against the dedicated test vault and reload the plugin.
7. Before opening a pull request, run the relevant tests, `npm run lint`, and `npm run build`.
8. Review `git status` and your diff. Do not include `workflow.json`, generated `build/` output, secrets, or unrelated files.

## Core and shared modules

The core contains the main plugin runtime and shared infrastructure. It is responsible for application registration, lifecycle coordination, and shared services.

The main areas are:

- [`src/core/`](../../src/core/) — Runtime, application contracts, registry, and shared infrastructure.
- [`src/modules/`](../../src/modules/) — Public modules that applications can import.
- [`src/utils/`](../../src/utils/) — Shared utility functions and reusable helpers.
- [`src/main.ts`](../../src/main.ts) — Main Obsidian plugin entry point.
- [`src/registry.ts`](../../src/registry.ts) — Application registration.

Keep application-specific feature logic inside its owning application instead of placing it in the core.

**Read these documents before contributing:**

- [Architecture overview](../architecture/README.md)
- [Runtime architecture](../architecture/runtime.md)
- [MarkDB architecture](../architecture/markdb.md)
- [Public API reference](../api/README.md)
- [Architecture Decision Records](../adr/README.md)

**Tests**

Run:

```bash
npm run test:plugin
```

Add or update relevant tests under [`tests/runtime/`](../../tests/runtime/) when changing runtime or shared infrastructure behaviour.

## Applications

Applications contain their own feature logic and are located under [`src/apps/`](../../src/apps/).

You can contribute by creating new applications, improving existing features, fixing application bugs, or improving their UI.

Applications must follow the existing application architecture and use the supported shared APIs from the [`src/modules`](../api/README.md) barrel. Use the application context to access shared services. Do not access private runtime internals or another application's private implementation.

**Read these documents before contributing:**

- [Application architecture](../architecture/applications.md)
- [Application development guide](../guides/application-development.md)
- [Application context](../guides/application-context.md)
- [Application lifecycle](../guides/application-lifecycle.md)
- [Public API reference](../api/README.md)
- [Application structure and boundaries — ADR 0001](../adr/0001-application-structure-and-boundaries.md)
- [Settings state and notifications — ADR 0003](../adr/0003-settings-state-and-change-notifications.md)

For applications that use MarkDB, also read the [MarkDB guide](../guides/markdb.md) and the relevant [MarkDB ADRs](../adr/README.md).

**Tests**

Run:

```bash
npm run test:plugin
```

Add or update tests for the behaviour you change. Use the existing tests under [`tests/runtime/`](../../tests/runtime/) where appropriate.

For UI changes, also run `npm run deploy-test` and verify the application in the dedicated Obsidian test vault.

## Scripts and tooling

Scripts and development tools help maintain the project, build the plugin, deploy it to the test vault, and automate development tasks.

The main locations are:

- [`scripts/`](../../scripts/) — Build, deployment, release, and maintenance scripts.
- [`scripts/build/`](../../scripts/build/) — Build-related tooling.
- [`tests/scripts/`](../../tests/scripts/) — Tests for development scripts.
- [`package.json`](../../package.json) — Available project commands.
- [`esbuild.config.mjs`](../../esbuild.config.mjs) — Build configuration.

Keep tooling separate from the plugin runtime. Node.js APIs and modules belong in development and build tools, not in browser-compatible plugin code.

**Read these documents before contributing:**

- [Package scripts reference](scripts.md)
- [Build architecture](../architecture/build.md)
- [Repository setup](setup.md)

**Tests**

Run:

```bash
npm run test:scripts
```

Add or update tests under [`tests/scripts/`](../../tests/scripts/) when changing script behaviour.

Do not run release or version commands during normal contribution work. Release scripts can modify files, create commits and tags, and push changes.

## Pull request contents

Describe what you changed, why it was needed, which implementation areas were affected, and exactly how you tested it.

Include screenshots for UI changes and link the related issue when applicable. Record the commands you actually ran. If a check does not apply, say so instead of marking it as complete.

Address review feedback on the same branch and rerun the affected checks.
