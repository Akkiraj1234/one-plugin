<!-- markdownlint-disable MD007 MD036 -->

# ADR 0004: MarkDB Architecture and Database Management Strategy

> **Author** : [Akhand Raj](https://github.com/Akkiraj1234)  
> **Status** : Accepted  
> **Date** : 29 November 2026  
> **Decision:** Introduce a centralized MarkDB manager to manage database instances, track mutations, coordinate persistence, and provide applications with a controlled database API.
>
> **Outdated**

## Overview

MarkDB is an Obsidian-compatible database manager and storage provider designed for OnePlugin.

MarkDB itself is not a database. It acts as a central manager responsible for managing multiple database instances and coordinating their operations.

Its primary responsibilities include database lifecycle management, mutation tracking, save coordination, and providing applications with controlled access to database instances.

The underlying persistence, logging, recovery, and physical storage mechanisms are handled through dedicated internal components and documented in their respective ADRs.

For ADR conventions and the complete decision index, see the [ADR index](README.md).

## Table of Contents

- [Context](#context)
- [Decision](#decision)
    - [ADR 0004.001: Centralized MarkDB Manager](#adr-0004001-centralized-markdb-manager)
    - [ADR 0004.002: Managed Database Instances](#adr-0004002-managed-database-instances)
    - [ADR 0004.003: Restricted Application API](#adr-0004003-restricted-application-api)
    - [ADR 0004.004: Centralized Mutation Tracking](#adr-0004004-centralized-mutation-tracking)
    - [ADR 0004.005: Centralized Save Management](#adr-0004005-centralized-save-management)
    - [ADR 0004.006: Shared Data Access](#adr-0004006-shared-data-access)
- [Runtime Lifecycle](#runtime-lifecycle)
- [Alternatives Considered](#alternatives-considered)
- [Consequences](#consequences)
- [Related ADRs](#related-adrs)

## Context

The new MarkDB architecture replaces the [previous model](../history/legacy-markdb-implementation.md) in which individual database instances managed their own cached data and persistence processes.

As OnePlugin grows and multiple applications begin using the same databases, independently managing these responsibilities can introduce duplicated instances, inconsistent data, and uncoordinated save operations.

A centralized system is needed to manage database instances and provide a consistent interface for all applications.

The architecture must:

- Provide a controlled API for applications to perform database operations.
- Ensure the same database is represented by the same managed instance.
- Track mutations across all open database instances.
- Coordinate saving across multiple database instances.
- Prevent unnecessary or duplicate save operations.
- Provide consistent access to shared database data.
- Keep internal persistence and recovery operations under MarkDB's control.

## Decision

We will implement MarkDB as a centralized database manager responsible for managing database instances and coordinating their lifecycle and persistence.

The main MarkDB instance will be initialized by `OnePluginRuntime` and shared with applications through `ApplicationContext`.

MarkDB will own its database instances and coordinate database operations through internal management components.

### ADR 0004.001: Centralized MarkDB Manager

MarkDB will act as the central coordinator for database operations.

Its responsibilities include:

- Managing database instances and their lifecycle.
- Maintaining the database instance registry.
- Coordinating database read and write operations.
- Tracking mutations across open database instances.
- Coordinating automatic and manual save operations.
- Preventing redundant save operations.
- Providing applications with a restricted database API.
- Coordinating internal persistence and recovery components.

MarkDB remains the single authority responsible for managing database instances and their operations.

> **ADR-0004.001 — Version 1.1 — 2026-12-12**
>
> The implementation uses `MarkDbDatabase` as the in-memory mutation owner and `MarkDb` as the save coordinator. FileStream owns chunk persistence and recovery, while MarkDB owns instance lifecycle and save coordination.
>
> **ADR-0004.001 — Version 1.0 — 2026-11-29**
>
> Initial proposal defining centralized database management, managed instances, restricted application access, mutation tracking, save coordination, shared data access, and runtime lifecycle behavior.

### ADR 0004.002: Managed Database Instances

MarkDB will maintain a registry of active database instances. Applications opening the same database must receive the same managed instance.

The application-facing interface will support the following database lifecycle operations:

#### `open(name)`

Opens an existing database.

- Accepts a database name or unique identifier.
- Checks whether the database instance is already open.
- Returns the existing managed instance if it is already open.
- Otherwise, initializes and registers the database instance.
- Does not implicitly create a database.

#### `create(name, type)`

Creates a new database.

- Accepts a database name and database type.
- Checks whether a database with the requested name already exists.
- Creates and registers a new database instance if it does not exist.
- Throws an appropriate error if the database already exists.
- Does not silently overwrite an existing database.

#### `close(database)`

Closes an open database instance.

- Accepts a database instance or its name.
- Coordinates pending changes with the save manager.
- Ensures required persistence operations are completed before closing.
- Removes the instance from the active registry when it is safe to do so.

#### `delete(database)`

Deletes a database.

- Accepts a database instance or its name.
- Coordinates with internal management components before deletion.
- Removes the database and its associated storage according to the deletion policy.
- Prevents deletion while conflicting operations are in progress.

### ADR 0004.003: Restricted Application API

Applications will not receive the complete MarkDB manager. Instead, MarkDB will expose a restricted interface through:

```ts
const db = markdb.getInstance();
```

This interface provides the operations required to interact with databases without exposing internal management capabilities.

Internal save, scheduling, persistence, and recovery operations remain under MarkDB's control and are not exposed through the application-facing CRUD API.

### ADR 0004.004: Centralized Mutation Tracking

MarkDB will centrally track mutations across all open database instances.

Database modifications must be reported to the central manager so it can identify which instances contain pending changes.

The mutation tracking mechanism must:

- Detect changes made to database data.
- Identify which database instance was modified.
- Maintain the dirty state of database instances.
- Notify the save manager when changes need to be persisted.

Applications should not need to manage the persistence state of individual database instances manually.

The internal mutation tracking mechanism may use `DirtyObject` or another suitable implementation. The specific mechanism is not fixed by this decision.

> **ADR-0004.004 — Version 1.1 — 2026-12-12**
>
> `MarkDbDatabase` keeps the latest pending string value, reports mutations to listeners, and maintains the dirty state for the managed database.
>
> Concurrent mutation and save completion still require an explicit mutation generation or revision before save completion can be considered fully coordinated.

### ADR 0004.005: Centralized Save Management

MarkDB will coordinate saving through two internal operations.

#### `save()`

Initiates a normal managed save cycle.

- Checks pending mutations across open database instances.
- Uses the save scheduler to coordinate continuous saving.
- Collects pending changes for persistence.
- Prevents unnecessary duplicate save operations.

#### `flushSave()`

Forces pending changes to be processed immediately.

- Bypasses the normal save scheduling and deduplication delay.
- Processes pending changes across all open database instances.
- Waits for the required persistence operations to complete before returning.

The OnePlugin runtime will call `flushSave()` during shutdown to ensure pending changes are processed before MarkDB closes.

The exact write and recovery procedures are outside the scope of this ADR and belong in the dedicated persistence ADR.

> **ADR-0004.005 — Version 1.1 — 2026-12-12**
>
> `MarkDbDatabase` schedules save work and exposes `flush()`. `MarkDb` serializes persistence through a shared mutex and marks the database saved only after physical persistence succeeds.

### ADR 0004.006: Shared Data Access

Multiple applications may access the same database instance. When one application modifies database data, other applications may still hold outdated values in their local variables or caches.

To maintain consistency, the central MarkDB in-memory buffer will remain the single source of truth.

Applications should retrieve the latest data directly from the central database whenever current information is required. Reads are served from the in-memory buffer rather than requiring each application to read physical storage independently.

Applications may also register callbacks to receive notifications when database data changes. Notifications are asynchronous and must not be treated as a guarantee that local application state is always current.

The following rules apply:

- Read authoritative data directly from MarkDB when current information is required.
- Use callbacks when an application needs to react to database changes.
- Applications may maintain local caches when appropriate.
- Do not rely exclusively on local variables or notifications for data consistency.
- MarkDB remains the single source of truth.

## Runtime Lifecycle

### Initialization

During startup, `OnePluginRuntime` initializes MarkDB by providing its root storage path.

The initialization process is responsible for:

1. Validating the provided MarkDB path.
2. Reading and validating MarkDB metadata and version information.
3. Initializing the internal manager and database registry.
4. Initializing the required persistence and storage components.
5. Performing necessary startup recovery through the WAL manager.
6. Setting up automatic save scheduling.

After initialization, MarkDB becomes available to the OnePlugin runtime and applications.

### Runtime

During normal operation:

1. Applications obtain their restricted database API through `getInstance()`.
2. Applications open or create databases.
3. MarkDB returns existing instances or initializes new ones.
4. Applications read and modify database data.
5. MarkDB tracks mutations across all open instances.
6. The save manager schedules and coordinates persistence.
7. Internal persistence components handle the actual writes.

### Shutdown

During shutdown:

1. Applications are destroyed.
2. The runtime calls `flushSave()`.
3. MarkDB processes all pending changes.
4. Required persistence operations are completed.
5. MarkDB closes its internal resources.

If persistence fails, MarkDB must report the failure rather than silently treating pending changes as saved.

## Alternatives Considered

1. **Independent database managers:** Each database instance would manage its own lifecycle, mutation tracking, and saving. Rejected because database management and persistence should remain centralized.

2. **Exposing the complete MarkDB manager to applications:** Applications would have direct access to internal save and persistence operations. Rejected because applications should not interfere with centralized management.

3. **Independent application database instances:** Each application would maintain its own instance of a shared database. Rejected because this could introduce duplicated state and synchronization problems.

4. **Notification-only data synchronization:** Applications would maintain local copies and rely exclusively on callbacks to synchronize changes. Rejected because asynchronous notifications can be delayed, leaving applications with outdated values.

## Consequences

### Positive

- Centralized management of all database instances.
- Consistent access to shared database instances.
- Clear separation between application responsibilities and internal management.
- Centralized mutation tracking and save coordination.
- Reduced duplication of database instances.
- Controlled access through a restricted application API.
- A single authoritative source of database state.

### Trade-offs

- MarkDB becomes responsible for coordinating multiple internal components.
- Centralized mutation tracking requires careful concurrency management.
- Applications must follow the defined API instead of directly controlling persistence.
- The shared in-memory buffer requires careful handling to prevent uncontrolled mutations.
- Internal save and recovery mechanisms introduce additional coordination complexity.

## Related ADRs

The following decisions are planned as separate ADRs:

- **ADR 0005:** FileStream Architecture and Chunk-Based Storage.
- **ADR 0006:** MarkDB Write-Ahead Logging and Recovery Strategy.

These ADRs define the persistence and physical storage mechanisms without duplicating the manager-level decisions made here:

- [ADR 0005: FileStream Architecture and Chunk-Based Storage](./0005-filestream-architecture-and-chunk-based-storage.md)
- [ADR 0006: MarkDB Write-Ahead Logging and Recovery Strategy](./0006-markdb-write-ahead-logging-and-recovery-strategy.md)
- [ADR 0007: MarkDB Index Management and Synchronization Strategy](./0007-markdb-index-management-and-synchronization-strategy.md)
