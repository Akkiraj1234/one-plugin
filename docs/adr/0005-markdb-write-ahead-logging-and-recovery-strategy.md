<!-- markdownlint-disable MD007 MD036 -->

# ADR 0005: MarkDB Write-Ahead Logging and Recovery Strategy

> **Author** : [Akhand Raj](https://github.com/Akkiraj1234)  
> **Status** : Proposed  
> **Date** : 29 November 2026  
> **Plugin Version** : 0.1.5  
> **Decision:** Introduce a per-database, append-only WAL to preserve pending mutations and recover incomplete database writes.

## Overview

MarkDB needs to recover pending changes when Obsidian closes unexpectedly or a storage operation fails.

This ADR defines WAL organization, record format, transaction handling, and recovery.

For ADR conventions and the complete decision index, see the [ADR index](README.md).

Database management is covered in [ADR 0003](./0003-markdb-architecture-and-persistence-strategy.md).

## Table of Contents

- [Context](#context)
- [Decision](#decision)
    - [ADR 0005.001: WAL Organization](#adr-0005001-wal-organization)
    - [ADR 0005.002: WAL Format](#adr-0005002-wal-format)
    - [ADR 0005.003: Write and Commit Process](#adr-0005003-write-and-commit-process)
    - [ADR 0005.004: Startup Recovery](#adr-0005004-startup-recovery)
    - [ADR 0005.005: Synchronization Policy](#adr-0005005-synchronization-policy)
- [Alternatives Considered](#alternatives-considered)
- [Consequences](#consequences)
- [Related ADRs](#related-adrs)

## Context

MarkDB collects mutations before applying them to persistent storage. An unexpected shutdown during a write may leave incomplete or inconsistent database data.

A WAL provides a persistent record of pending transactions so they can be recovered during startup.

## Decision

MarkDB will maintain a separate WAL file for each database. WAL records must be appended before applying their corresponding changes to the database.

### ADR 0005.001: WAL Organization

**V0.1**

WAL files will be stored inside a `.wal` directory under the configured database root.

```text
OnePlugin/
├── databases/
│   ├── hobby-manager.md
│   └── new-tab.md
└── .wal/
    ├── hobby-manager.wal
    └── new-tab.wal
```

- Each database has its own WAL file.
- The `.wal` directory remains hidden and local to the device.
- The database root must not be a hidden directory.
- WAL files are managed internally by MarkDB.

### ADR 0005.002: WAL Format

**V0.1**

The WAL will use a custom line-oriented text format.

Each record contains four fields:

| Field          | Description                    |
| -------------- | ------------------------------ |
| Timestamp      | Unix timestamp in milliseconds |
| Transaction ID | Unique transaction identifier  |
| Operation      | Operation type                 |
| Data           | Plain-text operation data      |

Every WAL file begins with a version header:

```text
MARKDB-WAL: v1
```

Example:

```text
1795942800000 | <transaction-id> | UPDATE | enabled=false
1795942800100 | <transaction-id> | UPDATE | theme=dark
1795942800200 | <transaction-id> | PREPARE |
```

Transaction IDs will use **UUIDv7**.

UUIDv7 combines time-based ordering with random data. It can be generated independently on each device without a central service, with an extremely low probability of collision.

All records belonging to one transaction must share the same ID.

The data field remains plain text. Reserved characters and newlines must be escaped so records can be parsed reliably.

### ADR 0005.003: Write and Commit Process

**V0.1**

The WAL manager will:

1. Collect pending mutations.
2. Group them into a transaction.
3. Generate a UUIDv7 transaction ID.
4. Append the transaction records to the WAL.
5. Append a `PREPARE` record.
6. Apply the transaction to the database.
7. Update the database's `lastCommitId`.
8. Confirm the database commit before cleaning up the WAL.

The database metadata will maintain:

```text
lastCommitId
```

This identifies the last successfully committed transaction.

WAL files will use Obsidian's `DataAdapter` for storage. New files receive a version header, and subsequent transaction records are written using `DataAdapter.append()` rather than rewriting the entire WAL.

Only one unresolved transaction per database may be processed at a time.

### ADR 0005.004: Startup Recovery

**V0.1**

During startup, MarkDB will scan WAL files, validate their records, and compare their transaction IDs against the corresponding database's `lastCommitId`.

Recovery follows two cases:

**Transaction IDs match:**

The database has already committed the transaction. The WAL can be removed.

**Transaction IDs do not match:**

The transaction has not been confirmed as committed. MarkDB must replay the prepared transaction, persist the changes, update `lastCommitId`, and then remove the WAL.

Incomplete or corrupted transactions must be reported and preserved rather than silently discarded.

Recovery must not make an affected database available until its pending transaction has been resolved.

### ADR 0005.005: Synchronization Policy

**V0.1**

WAL files must remain local to each device and must not be synchronized.

- Database files use Markdown (`.md`) so they work with normal Obsidian Sync settings.
- WAL files use the hidden `.wal` directory to keep local recovery data separate.
- The configured database root must not start with a dot.
- No additional Sync settings should be required for database files.

A local WAL does not provide cross-device transaction coordination or conflict resolution.

## Alternatives Considered

1. **Memory-only logging:** Rejected because pending changes can be lost after an unexpected shutdown.
2. **JSON or YAML:** Rejected in favour of a simpler append-oriented text format.
3. **One global WAL:** Rejected because each database should have independent recovery.
4. **Direct writes without WAL:** Rejected because interrupted writes may leave inconsistent data.

## Consequences

### Positive

- Pending transactions have a persistent recovery record.
- Each database has an independent WAL.
- Transaction IDs identify individual operations.
- Startup recovery can detect and replay incomplete transactions.
- WAL records can be appended without rewriting the entire log.
- Recovery files remain separate from synchronized database content.

### Trade-offs

- Adds storage and implementation complexity.
- Requires transaction ID and commit tracking.
- Recovery must complete before databases become available.
- Custom records require parsing and escaping.
- WAL writes do not guarantee protection against every hardware or operating-system failure.
- Cross-device synchronization conflicts remain a separate problem.

## Related ADRs

- [ADR 0003: MarkDB Architecture and Database Management Strategy](./0003-markdb-architecture-and-persistence-strategy.md)
- [ADR 0004: FileStream Architecture and Chunk-Based Storage](./0004-FileStream-Architecture-and-Chunk-Based-Storage.md)

## References

- [RFC 9562: UUIDv7](https://www.rfc-editor.org/rfc/rfc9562.html)
- [Obsidian Sync Settings](https://obsidian.md/help/sync/settings)

## Version History

**V0.1**

Initial proposal for per-database WAL files, append-only transaction records, UUIDv7 identifiers, and startup recovery.
