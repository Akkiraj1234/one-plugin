<!-- markdownlint-disable MD007 MD036-->

# ADR 0001: Application Styling and CSS Build Strategy

## Table of Contents

- [Context](#context)
- [Decision](#decision)
    - [ADR 0001.001: Global DOM Styles](#adr-0001001-global-dom-styles)
    - [ADR 0001.002: CSS Namespace Convention](#adr-0001002-css-namespace-convention)
    - [ADR 0001.003: Shadow DOM Styles](#adr-0001003-shadow-dom-styles)
    - [ADR 0001.004: CSS Build Responsibilities](#adr-0001004-css-build-responsibilities)
- [Alternatives Considered](#alternatives-considered)
- [Consequences](#consequences)

## Context

[OnePlugin applications](./0001-application-structure-and-boundaries.md#decision) can render their UI in either the regular DOM or Shadow DOM.

Regular DOM stylesheets can be processed and bundled by esbuild. However, Shadow DOM styles require a different approach because they must be injected directly into their respective shadow roots.

To support both styling environments, we need a consistent way to organize, discover, and process application stylesheets.

## Decision

### ADR 0001.001: Global DOM Styles

Each application can provide its own `index.css` file.

- The build system discovers all `index.css` files under `src/`.
- Discovered files are combined into one `styles.css`.
- Obsidian loads the generated stylesheet normally.

### ADR 0001.002: CSS Namespace Convention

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
```

Avoid unscoped selectors that could affect other applications or Obsidian. Custom properties and keyframe names must also use application-specific names.

### ADR 0001.003: Shadow DOM Styles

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

### ADR 0001.004: CSS Build Responsibilities

The build system follows these rules:

| File               | Build behavior                                           |
| ------------------ | -------------------------------------------------------- |
| `index.css`        | Automatically discovered and combined into `styles.css`. |
| `shadow.css`       | Explicitly imported and embedded as a string.            |
| Other `.css` files | Not automatically collected.                             |

## Alternatives Considered

1. Single root stylesheet: Rejected because applications should own their styles.
2. Collect every CSS file globally: Rejected because Shadow DOM styles must remain separate.
3. Manual stylesheet registration: Rejected because applications should not register global styles individually.

## Consequences

- Applications own and maintain their stylesheets.
- Global styles are collected automatically during the build.
- Shadow DOM styles remain separate from the global stylesheet.
- Developers must follow the application namespace convention.
- Applications are responsible for injecting their Shadow DOM styles.
- Shadow CSS imported through the text loader does not receive the same CSS processing as the global stylesheet.
