# Build and styling architecture

The build is configured in [`esbuild.config.mjs`](../../esbuild.config.mjs). It type-checks with TypeScript, bundles `src/main.ts` for the browser, externalizes Obsidian and supported host packages, and writes generated output under `build/<package-name>/`.

## Stylesheet behavior

[`scripts/build/buildcss.js`](../../scripts/build/buildcss.js) recursively discovers `src/**/index.css` files and combines them into the generated global stylesheet. A `shadow.css` file is not collected globally; importing it from TypeScript loads it as text so an application can inject it into a Shadow DOM root.

Use an application-specific `op-<application-id>` namespace for global selectors. Read [ADR 0002](../adr/0002-application-styling-and-css-build.md) before changing style ownership or build discovery.

`npm run dev` watches the build, but adding, removing, or editing an `index.css` file requires restarting the watcher so discovery runs again. Production builds and deployment collect current files.
