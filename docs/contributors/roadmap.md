# Roadmap and changelog

The root roadmap records planned work. The changelog records completed work that is ready to associate with a package version. A roadmap item is a plan, not a promise that it will ship in a particular release.

## Maintain the roadmap

Edit the root [`ROADMAP.md`](../../ROADMAP.md). Keep tasks short, actionable, and independently verifiable. Group general work under `Future Improvements` and release work under its intended version heading.

Use Markdown task checkboxes:

    ## Future Improvements

    - [ ] Improve runtime error handling.

    ## Release Roadmap

    ### 1.1.0 — Hobby Manager

    - [ ] Introduce the Hobby Manager.
    - [ ] Add hobby creation and editing.

Use `- [ ]` for pending work and `- [x]` or `- [X]` for completed work. Mark a task complete only after its implementation, relevant tests, validation, and documentation are finished. Use nested tasks when a larger item needs to be tracked in smaller parts.

## Transfer completed work

Run the helper only after reviewing the completed tasks:

    node scripts/update-changlog.mjs

The helper reads the version from [`package.json`](../../package.json), finds checked tasks, groups them by their nearest heading, adds them to [`changelog.md`](../../changelog.md), and removes them from the roadmap. `Future Improvements` tasks become ungrouped changelog entries. Existing entries are de-duplicated, and no files are changed when there are no completed tasks.

The filename `changlog` is historical and intentional.

The helper and release script use the tracked [`ROADMAP.md`](../../ROADMAP.md) file, including on case-sensitive systems. Do not create a second lowercase `roadmap.md` file.

After a successful transfer, review both the roadmap and changelog. Keep the two files in the same change. The helper writes the changelog first and uses duplicate detection to make a retry safe if the second write fails.

See the [helper implementation](../../scripts/update-changlog.mjs) and its [tests](../../tests/scripts/update-changlog.test.mjs) for exact behavior. The [Package Scripts guide](scripts.md) lists the command but keeps this page as the source for roadmap rules.
