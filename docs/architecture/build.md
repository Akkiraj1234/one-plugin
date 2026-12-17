# Build architecture

The build turns the browser-compatible TypeScript runtime into an Obsidian
plugin bundle. The implementation is in
[`esbuild.config.mjs`](../../esbuild.config.mjs); package scripts select the
development, production, and deployment modes.

## Bundle boundary

The build:

1. type-checks the TypeScript project;
2. bundles [`src/main.ts`](../../src/main.ts) for the browser runtime;
3. treats Obsidian's host API and configured external packages as external;
4. writes generated plugin files under `build/<package-name>/`.

Node APIs belong to build, test, and release tooling. They must not leak into
the code bundled for Obsidian desktop or mobile. The build's `@` alias resolves
source imports. TypeScript also declares `@modules` paths for the module barrel,
but an alias does not change the runtime ownership boundaries described in
[Modules](modules.md).

## CSS ownership

The build has two CSS paths, as required by the accepted
[styling ADR](../adr/0002-application-styling-and-css-build.md):

- `index.css` files are discovered and combined into the plugin's global
  stylesheet. Application selectors must be scoped with the `op-<app-id>`
  namespace.
- `shadow.css` is imported explicitly as text by an application and injected
  into that application's Shadow DOM. It is not part of the global stylesheet.

Other CSS files are not automatically collected. Adding or removing an
`index.css` file requires restarting the development watcher because the file
set is discovered when the build starts.

## Outputs and checks

Generated output is disposable and should not be edited as source. Deployment
copies a built plugin to the configured dedicated test vault; it is separate
from the source architecture. Use the [Package Scripts guide](../contributors/scripts.md)
for command effects and the [development setup](../contributors/setup.md) for
the local workflow.

When a source module becomes part of the application contract, document its
exports in the [API reference](../api/README.md) and keep the runtime bundle
browser-compatible. Do not expose an internal class merely because esbuild can
resolve its path.
