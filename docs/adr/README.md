# Architecture Decision Records

ADRs record decisions that affect OnePlugin's structure, persistence, public boundaries, or long-term compatibility. Read the relevant ADR before changing its area. Implementation instructions belong in the [architecture guides](../architecture/README.md).

## Accepted decisions

- [ADR 0001: Application structure and boundaries](0001-application-structure-and-boundaries.md)
- [ADR 0002: Application styling and CSS build](0002-application-styling-and-css-build.md)
- [ADR 0003: Settings state and change notifications](0003-settings-state-and-change-notifications.md)
- [ADR 0004: MarkDB architecture and persistence](0004-markdb-architecture-and-persistence-strategy.md)
- [ADR 0006: MarkDB write-ahead logging and recovery](0006-markdb-write-ahead-logging-and-recovery-strategy.md)
- [ADR 0007: MarkDB index management and synchronization](0007-markdb-index-management-and-synchronization-strategy.md)

## Proposed decisions

- [ADR 0005: FileStream architecture and chunk-based storage](0005-filestream-architecture-and-chunk-based-storage.md) — proposed; implementation and accepted status must be checked before treating every detail as a contract.

## ADR writing rules

Use the next unused number and preserve existing decision IDs. Include status, date, context, decision, alternatives, consequences, and related ADRs. Do not invent historical rationale; use **Proposed** for an unresolved decision. When an accepted decision changes, preserve the earlier version and explain the change.

## Compatibility note

These records were migrated from the former `docs/adr/` tree. This `adr/` directory is now canonical.
