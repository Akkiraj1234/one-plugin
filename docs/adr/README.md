# Architecture Decision Records

Use this folder to document decisions that affect OnePlugin's architecture, system structure, data formats, dependencies, or long-term compatibility.

ADRs explain **what was decided and why**. Routine implementation details belong in code comments or developer guides.

> [!IMPORTANT]
> Please read the [Guide](#guide) before writing an ADR.

## Accepted ADRs

- [ADR 0001: Application Styling and CSS Build Strategy](./0001-application-styling-and-css-build.md)
- [ADR 0002: Settings State and Change Notifications](./0002-settings-state-and-change-notifications.md)

## Proposed MarkDB ADRs

- [ADR 0003: MarkDB Architecture and Database Management Strategy](./0003-markdb-architecture-and-persistence-strategy.md)
- [ADR 0004: FileStream Architecture and Chunk-Based Storage](./0004-FileStream-Architecture-and-Chunk-Based-Storage.md)
- [ADR 0005: MarkDB Write-Ahead Logging and Recovery Strategy](./0005-markdb-write-ahead-logging-and-recovery-strategy.md)
- [ADR 0006: MarkDB Index Management and Synchronization Strategy](./0006-markdb-index-management-and-synchronization-strategy.md)

## Guide

### 1. ADR Naming Convention

Name each ADR using a unique, sequential number and a short, descriptive lowercase title. Use hyphens (`-`) instead of spaces.

Format: `NUMBER-decision-title.md`

Examples:

```text
0001-application-styling-and-css-build.md
0002-settings-state-and-change-notifications.md
```

Never reuse an existing ADR number.

### 2. ADR Structure

Every ADR must begin with:

```md
# ADR 0001: Decision Title

> **Author** : [Author Name](https://github.com/username)
> **Status** : Proposed
> **Date** : 29 November 2026
> **Decision:** Short description of the decision.
```

Use the following sections:

- **Overview:** Briefly explain the purpose.
- **Table of Contents:** Link to the main sections.
- **Context:** Explain the problem and relevant constraints.
- **Decision:** Describe the chosen approach.
- **Alternatives Considered:** Explain the alternatives considered and why they were rejected.
- **Consequences:** Document the benefits and trade-offs.
- **Related ADRs:** Link to related decisions.

> [!NOTE]
> Sections that have no relevant content may be omitted.

### 3. Decision IDs

Give every independent decision a unique, permanent ID.

Use the format `ADR_NUMBER.DECISION_NUMBER`.

Examples:

- `ADR 0004` — Entire ADR.
- `ADR 0004.001` — Decision 001.
- `ADR 0004.002` — Decision 002.

Never reuse an existing Decision ID, even if the decision is deprecated or replaced.

### 4. Version History

When an existing decision changes, preserve its previous version using Markdown blockquotes.

The initial decision must be written normally. Use blockquotes only when documenting changes in future versions.

Example:

```md
### 001: WAL Record Format

**V0.1**

The WAL format does not use sequential record numbers.

> **V1.2**
>
> Sequential record numbers have been introduced
> to improve readability.
```

Reference a specific version using `ADR 0004.001 V1.2`.

Never silently overwrite an earlier decision. Explain what changed and why. Create a new ADR when a separate architectural decision is needed.

### 5. Writing Rules

- Keep ADRs short, clear, and focused.
- Explain why a decision was made.
- Never reuse ADR numbers or Decision IDs.
- Link related decisions instead of repeating their content.
- Keep implementation instructions in developer documentation.
- Use GitHub Markdown alerts when useful:

```md
> [!NOTE]
> Additional information.

> [!IMPORTANT]
> A rule contributors must follow.

> [!WARNING]
> A potential compatibility or data-loss issue.
```

Use alerts sparingly and preserve the history of architectural decisions.
