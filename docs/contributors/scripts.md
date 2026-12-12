# Package scripts

Run commands from the repository root.

| Command | Effect |
| --- | --- |
| `npm run dev` | Start the esbuild watch process. |
| `npm run build` | Type-check and create the production bundle. |
| `npm test` | Run plugin and script tests. |
| `npm run test:plugin` | Run `tests/runtime/*.test.mjs`. |
| `npm run test:scripts` | Run `tests/scripts/*.test.mjs`. |
| `npm run lint` | Run ESLint. |
| `npm run check` | Run lint and all tests. |
| `npm run deploy-test` | Build and copy the plugin to the configured test vault. |

`npm run release` performs versioning, checks, build, Git commit/tag, and push operations. Run it only for an explicitly approved release after inspecting the release workflow. Generated build output and `workflow.json` are local artifacts.

## Roadmap helper

After marking completed tasks in `roadmap.md`, `node scripts/update-changlog.mjs` transfers completed items into the current version section of `changelog.md` and removes them from the roadmap. The script name is historical and intentionally includes `changlog`.

Related implementation files include [`package.json`](../../package.json), [`esbuild.config.mjs`](../../esbuild.config.mjs), [`scripts/deploy-test.mjs`](../../scripts/deploy-test.mjs), [`scripts/build/buildcss.js`](../../scripts/build/buildcss.js), [`scripts/version-bump.mjs`](../../scripts/version-bump.mjs), and [`scripts/release.mjs`](../../scripts/release.mjs).
