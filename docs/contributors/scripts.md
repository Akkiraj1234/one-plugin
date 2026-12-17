# Package scripts

Run commands from the repository root. This page is a reference for command effects; use the [setup guide](setup.md) for first-time configuration and the [contribution workflow](workflow.md) to decide which checks apply.

To pass arguments to an npm script, add `--` before the arguments:

```sh
npm run release -- patch
```

## Checks and development

| Command | Effect |
| --- | --- |
| `npm run dev` | Start the esbuild watcher. This process stays running until stopped. |
| `npm run build` | Type-check and create the production bundle under `build/`. |
| `npm test` | Run the plugin/runtime and script test suites. |
| `npm run test:plugin` | Run the runtime and plugin tests under `tests/runtime/`. |
| `npm run test:scripts` | Run the development-tooling tests under `tests/scripts/`. |
| `npm run lint` | Run ESLint. |
| `npm run check` | Run lint and all automated tests; it does not run the production build. |
| `npm run deploy-test` | Build the plugin and copy the required files to the configured Obsidian test vault. |

For deployment setup, reload behavior, and the workflow.json rules, see [Development Setup](setup.md). Use a dedicated test vault, never a personal vault.

The build and CSS discovery behavior is documented in [Build and styling architecture](../architecture/build.md). In particular, adding or removing an `index.css` file requires restarting `npm run dev` so the watcher discovers it.

## Versioning and releases

### Update version metadata

This updates `package.json`, `manifest.json`, and `versions.json` without creating a Git commit or tag:

```sh
npm version patch --no-git-tag-version
```

Use `minor`, `major`, or an explicit stable version such as `1.2.0` instead of `patch`. The version lifecycle script runs [`scripts/version-bump.mjs`](../../scripts/version-bump.mjs) to synchronize plugin metadata.

### Create a release

```sh
npm run release -- patch
# or: npm run release -- 1.2.0
```

This is a maintainer-only command. It requires a clean, synchronized branch; runs lint and tests; updates version metadata; transfers completed roadmap items; builds the plugin; creates a release commit and tag; and pushes the branch and tag to origin. Do not run it during normal contribution work or without explicit release approval.

The release workflow is implemented in [`scripts/release.mjs`](../../scripts/release.mjs). It also relies on the roadmap helper and the GitHub Actions workflow linked below.

## Roadmap helper

Roadmap format and changelog transfer behavior are maintained in the [Roadmap and changelog guide](roadmap.md). Do not duplicate those rules here.

The helper command is:

```sh
node scripts/update-changlog.mjs
```

The filename `changlog` is historical and intentional. The helper and release script use the tracked `ROADMAP.md` file.

## Source references

- [`package.json`](../../package.json) — command definitions and lifecycle scripts.
- [`esbuild.config.mjs`](../../esbuild.config.mjs) — production and development build entry points.
- [`scripts/build/buildcss.js`](../../scripts/build/buildcss.js) — global CSS discovery and Shadow DOM stylesheet handling.
- [`scripts/deploy-test.mjs`](../../scripts/deploy-test.mjs) — test-vault deployment.
- [`scripts/version-bump.mjs`](../../scripts/version-bump.mjs) — version metadata synchronization.
- [`scripts/release.mjs`](../../scripts/release.mjs) — release automation.
- [`scripts/release-notes.mjs`](../../scripts/release-notes.mjs) — release-note extraction.
- [`scripts/update-changlog.mjs`](../../scripts/update-changlog.mjs) — roadmap-to-changelog helper.
- [GitHub release workflow](../../.github/workflows/release.yml) — release publishing.
