# Developer Documentation

Guidance for building applications and understanding OnePlugin's shared services and architecture.

## Application Development

- [Application Development](./guides/application-development.md): Define, implement, and explicitly register an application.
- [Application Lifecycle](./guides/application-lifecycle.md): Startup, failure handling, cleanup, and ordering constraints.
- [Application Context](./guides/application-context.md): The host objects, settings, and MarkDB APIs provided to applications.
- [MarkDB API](./guides/markdb.md): Database operations available to applications and their persistence behavior.
- [All Developer Guides](./guides/README.md): Settings, `DirtyObject`, and application development guides.

## Architecture and Decisions

- [Application Structure and Boundaries](../adr/0001-application-structure-and-boundaries.md): Ownership, registration, runtime lifecycle, and service boundaries.
- [Application Styling and CSS Build](../adr/0002-application-styling-and-css-build.md): Stylesheet ownership and build behavior.
- [Settings State and Change Notifications](../adr/0003-settings-state-and-change-notifications.md): Shared settings, persistence, and subscriptions.
- [DirtyObject Architecture](./architecture/DIRTY-OBJECT.md): Mutation tracking, snapshots, persistence, and synchronization internals.
