# Architecture Decision Records

ADRs record decisions that affect OnePlugin's structure, persistence, public boundaries, or long-term compatibility. Read the relevant ADR before changing its area. Implementation instructions belong in the [architecture guides](../architecture/README.md). _before writing please read [ADR writing rules](#adr-writing-rules)._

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

## ADR writing rules

Use the next unused number and preserve existing decision IDs. Include status, date, context, decision, alternatives, consequences, and related ADRs. Do not invent historical rationale; use **Proposed** for an unresolved decision. When an accepted decision changes, preserve the earlier version and explain the change.

### Compatibility note

These records were migrated from the former `docs/adr/` tree. This `adr/` directory is now canonical.

### rules

- Use the next available four-digit ADR number. Never reuse existing IDs.
- Include title, status, date, context, decisions, alternatives, consequences, and related references where applicable.
- Number individual decisions as `ADR 0001.001`, `ADR 0001.002`, etc. Preserve existing identifiers.
- Use the established Markdown format, including bold headings, a Table of Contents, code formatting, and links.
- Keep ADRs focused on **why** decisions are made. Put implementation details in the [architecture guides](../architecture/README.md).
- Use **Proposed** for unresolved decisions. Never invent historical reasoning or claim unimplemented behavior as existing.

### Versioning and change history

Maintain revision history for every decision or architecture section that undergoes a meaningful technical change.

- Add the revision blockquote immediately below the modified section's explanation.
- Start new sections at Version `1.0` and increment the version for each meaningful change.
- Put the newest revision first and preserve all previous entries.
- Use the section's existing identifier; never create a new decision ID just to record a revision.
- Skip revisions for purely cosmetic changes.

**Revision format:**

> **ADR-0001.001 — Version 1.1 — 2026-12-20**
>
> Added a new module boundary rule and clarified responsibilities between the application and persistence layers.

### Updating documentation

When an architectural decision or implementation changes, update the affected ADR and architecture guides together. Keep their explanations, references, and documented behavior consistent. Never silently change an accepted decision.
