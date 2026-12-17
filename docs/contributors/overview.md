# What is OnePlugin?

OnePlugin is a personal life-management toolkit built for [Obsidian](https://obsidian.md/). Its goal is to bring hobbies, activities, routines, and other everyday tools into one connected workspace.

Rather than being one large application, OnePlugin is designed as an ecosystem of smaller, independent applications that run inside a single Obsidian plugin.

## Why OnePlugin?

People often use different tools to manage different parts of their lives. OnePlugin aims to bring those tools together while keeping the flexibility and data ownership that make Obsidian useful.

Its main goals are:

- **One workspace:** Bring different personal tools together inside Obsidian.
- **Independent applications:** Let each application focus on its own purpose without depending on another application's internal implementation.
- **Shared data:** Provide common services so applications can intentionally access and work with shared data.
- **Application integration:** Build toward a widget system that allows applications to interact and provide a more connected experience.
- **Reusable foundation:** Provide shared capabilities such as settings, storage, and data management instead of making every application implement them independently.
- **Obsidian compatibility:** Follow Obsidian's plugin environment and browser-compatible runtime requirements, including support for desktop and mobile. Node.js is used for development and build tooling, not as a plugin runtime dependency.
- **User-owned data:** Keep data inside the user's vault using UTF-8 text and Markdown-based storage. The goal is to make stored information inspectable and accessible even without OnePlugin.

## Data ownership and compatibility

OnePlugin uses MarkDB to manage application data. Instead of relying on an opaque binary database format, MarkDB uses UTF-8 text and Markdown-based physical files.

This approach is intended to make data easier to inspect, preserve, and work with outside OnePlugin. However, MarkDB also maintains internal storage structures such as chunk headers, indexes, and local recovery files. Not every internal file is intended to be a ready-to-use note.

Because the data lives in the Obsidian vault, it can participate in vault-based storage and synchronization workflows. Applications should still follow MarkDB's storage rules to avoid inconsistent data.

Users may also use tools such as [Dataview](https://blacksmithgu.github.io/obsidian-dataview/) with Markdown-compatible data. Dataview queries require supported metadata, such as frontmatter or inline fields. OnePlugin does not currently provide a dedicated Dataview integration, and not every internal MarkDB file is directly queryable.

See [MarkDB Architecture](../architecture/markdb.md) for details about the storage design.

## How OnePlugin is organized

OnePlugin acts as the host for its internal applications.

The **runtime** manages application registration, shared service initialization, application startup, and shutdown.

Each **application** owns its functionality and resources. Applications receive an `ApplicationContext` containing access to shared services such as settings and MarkDB.

Applications follow three lifecycle methods:

1. `initialize(context)` — receives the shared context and prepares the application.
2. `start()` — starts the application's functionality.
3. `destroy()` — releases resources owned by the application.

**Shared modules** provide reusable functionality through controlled public APIs. This allows applications to use common capabilities without depending on the internal implementation of other applications.

Applications must remain independent. They should not rely on another application's startup order or private implementation.

## Application integration

A long-term goal of OnePlugin is to make its applications work together rather than operate as isolated tools.

Shared data services provide a foundation for this. The planned widget system is intended to provide another way for applications to expose and integrate functionality.

Widget definitions currently exist as placeholders, but a complete widget registration, rendering, and communication API is not yet available. See [Widget Architecture](../architecture/widgets.md) for its current status.

## Project Status

OnePlugin is actively under development. Its application system, storage layer, shared modules, and public APIs are evolving.

The current focus is to build a reliable foundation that makes it possible to develop independent applications, share reusable functionality, and keep user data accessible.

## Learn More

- [Developer Documentation](../README.md) — Browse development guides, architecture, APIs, and contribution resources.
- [Repository Setup](setup.md) — Set up your local environment and prepare to work on OnePlugin.
- [Contribution Workflow](workflow.md) — Understand the development workflow before submitting changes.
- [Architecture Overview](../architecture/README.md) — Learn how OnePlugin is structured and how its components interact.
- [Public API Reference](../api/README.md) — Explore the shared modules and APIs available to applications.
- [Architecture Decision Records](../adr/README.md) — Understand the architectural decisions and the reasoning behind them.
