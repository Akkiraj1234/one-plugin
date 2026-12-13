# Architecture Decision Records

ADRs record decisions that affect OnePlugin's structure, persistence, public boundaries, or long-term compatibility. Read the relevant ADR before changing its area. Implementation instructions belong in the [architecture guides](../architecture/README.md).

## Accepted decisions

- [ADR 0001: Application structure and boundaries](0001-application-structure-and-boundaries.md)
- [ADR 0002: Application styling and CSS build](0002-application-styling-and-css-build.md)
- [ADR 0003: Settings state and change notifications](0003-settings-state-and-change-notifications.md)
- [ADR 0004: MarkDB architecture and persistence](0004-markdb-architecture-and-persistence-strategy.md)
- [ADR 0006: MarkDB write-ahead logging and recovery](0006-markdb-write-ahead-logging-and-recovery-strategy.md)
- [ADR 0007: MarkDB index management and synchronization](0007-markdb-index-management-and-synchronization-strategy.md)
- [ADR 0008: Public API and module boundaries](0008-public-api-and-module-boundaries.md)

## Proposed decisions

- [ADR 0005: FileStream architecture and chunk-based storage](0005-filestream-architecture-and-chunk-based-storage.md) — proposed; implementation and accepted status must be checked before treating every detail as a contract.

## Decision ownership

Use this map to find the ADR that owns a decision without treating related
implementation details as a second decision:

| Area | Owning ADR | Current status |
| --- | --- | --- |
| Application ownership, registration, lifecycle, context, and widget status | [0001](0001-application-structure-and-boundaries.md) | Accepted |
| Application UI styling and CSS build behavior | [0002](0002-application-styling-and-css-build.md) | Accepted |
| Settings state, persistence, notifications, and settings UI | [0003](0003-settings-state-and-change-notifications.md) | Accepted |
| MarkDB manager, handles, mutation ownership, and persistence coordination | [0004](0004-markdb-architecture-and-persistence-strategy.md) | Accepted; contains implementation notes marked outdated/V1 |
| FileStream chunk/storage design | [0005](0005-filestream-architecture-and-chunk-based-storage.md) | Proposed |
| MarkDB WAL format and recovery strategy | [0006](0006-markdb-write-ahead-logging-and-recovery-strategy.md) | Accepted; verify current implementation notes |
| MarkDB file-index ownership and synchronization | [0007](0007-markdb-index-management-and-synchronization-strategy.md) | Accepted; V1 implementation notes qualify planned parts |
| Public module exports and application API boundary | [0008](0008-public-api-and-module-boundaries.md) | Accepted |

ADR 0001's styling statement defines application ownership only; detailed CSS
discovery, namespacing, and Shadow DOM behavior belong to ADR 0002. MarkDB
implementation notes in ADR 0004, 0006, and 0007 describe current status but do
not expand those ADRs into a general application API decision.

## ADR writing rules

Use the next unused number and preserve existing decision IDs. Include status, date, context, decision, alternatives, consequences, and related ADRs. Do not invent historical rationale; use **Proposed** for an unresolved decision. When an accepted decision changes, preserve the earlier version and explain the change.

## Compatibility note

These records were migrated from the former `docs/adr/` tree. This `adr/` directory is now canonical.
