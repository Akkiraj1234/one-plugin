# Contribution workflow

1. Read the relevant architecture guide and ADRs.
2. Make a focused change in the owning area (`src/core/`, `src/apps/`, `src/modules/`, `tests/`, or tooling).
3. Run the narrowest relevant test first.
4. For UI changes, run `npm run deploy-test` against the dedicated test vault and reload the plugin.
5. Before a pull request, run the relevant tests, `npm run lint`, and `npm run build`.
6. Review `git status` and the diff. Do not include `workflow.json`, generated `build/` output, secrets, or unrelated files.

Use `npm test` for all automated tests, `npm run test:plugin` for runtime tests, and `npm run test:scripts` for development-tooling tests. Record the commands actually run in the pull request.

Changes to stable command IDs, settings keys, public module exports, persistence formats, or lifecycle contracts require compatibility analysis and usually an ADR or ADR update. Do not run release or version commands during normal contribution work.

## Pull request contents

Describe the change, why it is needed, the relevant implementation areas, and exactly how it was tested. Include screenshots for UI changes and link the related issue when applicable. If a check does not apply, say so instead of marking it as complete. Address review feedback on the same branch and rerun affected checks.
