<!-- markdownlint-disable MD007 MD036-->

# ADR 0002: Application Styling and CSS Build Strategy

> **Author** : [Akhand Raj](https://github.com/Akkiraj1234)  
> **Status** : Accepted  
> **Date** : 16 November 2026  
> **Decision:** Separate global application styles from Shadow DOM styles using filename conventions.

## Overview

This ADR defines how CSS is organized and processed across OnePlugin applications.

Applications use `index.css` for regular DOM styles and `shadow.css` for Shadow DOM styles. The build system collects global styles and embeds Shadow DOM styles as strings.

For ADR conventions and the complete decision index, see the [ADR index](README.md).

## Table of Contents

- [Context](#context)
- [Decision](#decision)
    - [ADR 0002.001: Global DOM Styles](#adr-0002001-global-dom-styles)
    - [ADR 0002.002: CSS Namespace Convention](#adr-0002002-css-namespace-convention)
    - [ADR 0002.003: Shadow DOM Styles](#adr-0002003-shadow-dom-styles)
    - [ADR 0002.004: CSS Build Responsibilities](#adr-0002004-css-build-responsibilities)
- [Alternatives Considered](#alternatives-considered)
- [Consequences](#consequences)
- [Example Structure](#example-structure)
- [Version History](#version-history)

## Context

OnePlugin applications may render their UI in either the regular DOM or Shadow DOM.

Each application should own its stylesheets, while the build system handles collecting global styles and embedding Shadow DOM styles.

## Decision

### ADR 0002.001: Global DOM Styles

**V0.1**

Each application can provide an `index.css` file.

- The build system discovers all `index.css` files under `src/`.
- Discovered files are combined into one `styles.css`.
- Obsidian loads the generated stylesheet normally.

### ADR 0002.002: CSS Namespace Convention

**V0.1**

Global application styles must use a unique namespace based on the application ID.

Use the `op-` prefix followed by the application ID in kebab-case.

```css
/* Hobby Manager */
.op-hobby-manager {
}

.op-hobby-manager .header {
}

.op-hobby-manager .container {
}

/* New Tab */
.op-new-tab {
}

.op-new-tab .header {
}

.op-new-tab .container {
}
```

Avoid unscoped selectors that could affect other applications or Obsidian. Custom properties and keyframe names must also use application-specific names.

### ADR 0002.003: Shadow DOM Styles

**V0.1**

Shadow DOM styles use a separate `shadow.css` file.

- These files are not included in the global stylesheet.
- Applications must explicitly import them into their TypeScript files.
- esbuild's `text` loader embeds their contents as JavaScript strings.
- Applications are responsible for injecting the styles into their Shadow DOM.

Example:

```ts
import shadowStyles from './shadow.css';

const shadowRoot = container.attachShadow({ mode: 'open' });

const style = document.createElement('style');
style.textContent = shadowStyles;

shadowRoot.appendChild(style);
```

Shadow DOM provides style isolation, so application root namespace selectors are unnecessary. Custom properties and keyframe names should still be named carefully.

### ADR 0002.004: CSS Build Responsibilities

**V0.1**

The build system follows these rules:

| File               | Build behavior                                           |
| ------------------ | -------------------------------------------------------- |
| `index.css`        | Automatically discovered and combined into `styles.css`. |
| `shadow.css`       | Explicitly imported and embedded as a string.            |
| Other `.css` files | Not automatically collected.                             |

## Alternatives Considered

1. **Single root stylesheet:** Rejected because applications should own their styles.
2. **Collect every CSS file globally:** Rejected because Shadow DOM styles must remain separate.
3. **Manual stylesheet registration:** Rejected because applications should not register global styles individually.

## Consequences

- Applications own and maintain their stylesheets.
- Global styles are collected automatically during the build.
- Shadow DOM styles remain separate from the global stylesheet.
- Developers must follow the application namespace convention.
- Applications are responsible for injecting their Shadow DOM styles.
- Shadow CSS imported through the text loader does not receive the same CSS processing as the global stylesheet.

## Example Structure

```text
src/
├── main.ts
├── registry.ts
├── core/
│   └── index.css
└── apps/
    ├── hobbyManager/
    │   ├── index.ts
    │   ├── metadata.ts
    │   └── index.css
    └── newTab/
        ├── index.ts
        ├── metadata.ts
        ├── render.ts
        ├── index.css
        └── shadow.css
```

## Version History

**V0.1**

Initial accepted decision defining CSS organization, application namespaces, and build behavior for global and Shadow DOM styles.
