<!-- markdownlint-disable MD007 MD036 -->

# ADR 0006: MarkDB Write-Ahead Logging and Recovery Strategy

> **Author** : [Akhand Raj](https://github.com/Akkiraj1234)
> **Status** : Accepted
> **Date** : 29 November 2026
> **Plugin Version** : 0.1.5
> **Decision:** Introduce a per-database, append-only WAL to preserve pending mutations and recover incomplete database writes.

## Overview

MarkDB needs to recover pending changes when Obsidian closes unexpectedly or a storage operation fails.

This ADR defines WAL organization, record format, transaction handling, and recovery.

For ADR conventions and the complete decision index, see the [ADR index](README.md).

Database management is covered in [ADR 0004](./0004-markdb-architecture-and-persistence-strategy.md).

## Context

MarkDB collects mutations before applying them to persistent storage. An unexpected shutdown during a write may leave incomplete or inconsistent database data.

A WAL provides a persistent record of pending transactions so they can be recovered during startup.

## Decision

MarkDB will maintain a separate WAL file for each database. WAL records must be appended before applying their corresponding changes to the database.

### ADR 0006.001: WAL Organization

WAL files will be stored inside a `.wal` directory under the configured database root.

- Each database has its own WAL file.
- The `.wal` directory remains hidden and local to the device.
- The database root must not be hidden.
- WAL files are managed internally by MarkDB.

> **ADR-0006.001 — Version 1.1 — 2026-12-12**
>
> FileStream uses a per-stream WAL for chunk snapshots. The WAL remains a local persistence component owned and coordinated by the storage lifecycle.
>
> **ADR-0006.001 — Version 1.0 — 2026-11-29**
>
> Initial proposal for per-database WAL files, append-only transaction records, UUIDv7 identifiers, and startup recovery.

### ADR 0006.002: WAL Format

The WAL uses a custom line-oriented text format. Each record contains an
operation timestamp, consumer type, action, target path, and associated data.

| Field         | Description                      |
| ------------- | -------------------------------- |
| Timestamp     | Unix timestamp in milliseconds   |
| Consumer type | Component responsible for replay |
| Action        | `CREATE`, `UPDATE`, or `DELETE`  |
| Target path   | Affected storage path            |
| Data          | Associated operation data        |

Every WAL file begins with a version header containing the format version and
commit identifier:

```text
MARKDB-WAL | v1 | <commit-id>
```

> **ADR-0006.002 — Version 1.1 — 2026-12-12**
>
> The WAL format is generic rather than transaction-specific. It is an append-only operation log containing an operation timestamp, consumer type, action, target path, and associated data.
>
> WAL headers use `MARKDB-WAL | v1 | <commit-id>` and contain neither a physical file size nor a header creation timestamp. WAL records retain their own Unix timestamp in milliseconds.
>
> Supported actions are `CREATE`, `UPDATE`, and `DELETE`. Consumers interpret the `type` field and own recovery replay. The WAL implementation owns header and record parsing, appending, reader lifecycle, and cleanup.

### ADR 0006.003: Write and Commit Process

The WAL manager collects pending mutations, assigns transaction IDs, appends `PREPARE`, applies the transaction, updates commit metadata, and confirms the commit before WAL cleanup.

WAL files use Obsidian's `DataAdapter`, and subsequent transaction records are written with `DataAdapter.append()` rather than rewriting the existing log.

Only one unresolved transaction per database may be processed at a time.

### ADR 0006.004: Startup Recovery

During startup, MarkDB scans WAL files and compares transaction IDs with the corresponding database commit ID.

- Matching IDs mean that the database has already committed the transaction.
- Non-matching IDs mean that the prepared transaction must be replayed.
- Incomplete or corrupted transactions must be reported and preserved.
- Recovery must complete before an affected database becomes available.

> **ADR-0006.004 — Version 1.1 — 2026-12-12**
>
> FileStream replays chunk operations during initialization. Incomplete or corrupted WAL data must be reported and preserved; invalid WAL files must not be silently discarded.

### ADR 0006.005: Synchronization Policy

WAL files remain local and must not be synchronized. Database files use Markdown so they work with normal Obsidian Sync settings.

## Alternatives Considered

1. **Memory-only logging:** Rejected because pending changes can be lost after an unexpected shutdown.
2. **JSON or YAML:** Rejected in favour of a simpler append-oriented text format.
3. **One global WAL:** Rejected because each database should have independent recovery.
4. **Direct writes without WAL:** Rejected because interrupted writes may leave inconsistent data.

## Consequences

WAL persistence adds storage complexity and requires commit tracking, but provides recovery records and separates local recovery state from synchronized database content.

## Related ADRs

- [ADR 0004: MarkDB Architecture and Database Management Strategy](./0004-markdb-architecture-and-persistence-strategy.md)
- [ADR 0005: FileStream Architecture and Chunk-Based Storage](./0005-filestream-architecture-and-chunk-based-storage.md)

## References

- [RFC 9562: UUIDv7](https://www.rfc-editor.org/rfc/rfc9562.html)
- [Obsidian Sync Settings](https://obsidian.md/help/sync/settings)
