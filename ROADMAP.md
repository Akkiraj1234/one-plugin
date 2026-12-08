<!-- markdownlint-disable MD007 -->

# One-Plugin Roadmap

**One-Plugin — A plugin to make life easier.**

This document outlines the planned development and release milestones for One-Plugin.

## Future Improvements

- [ ] Optimize ChunkManager operations: maintain a tail reference for constant-time append operations, evaluate efficient positional lookup, and document the time complexity of every public method. Consider an indexed tree structure if positional access becomes a bottleneck.
- [ ] Introduce a persistent ordered chunk manifest as the source of truth for logical chunk sequences. Validate manifest integrity and verify that every referenced physical chunk exists during initialization. Report missing or inconsistent chunks as corrupted data instead of silently reconstructing the sequence from physical files.
- [ ] Strengthen chunk publication and WAL recovery: ensure chunk data is safely written before publishing updated chunk metadata, handle interrupted writes and index publication, and verify that startup recovery preserves the last valid committed chunk sequence.
- [ ] Audit and improve runtime tests: verify that every test reflects the current implementation, identify missing edge cases, and add or update tests where needed. Document why each test exists using clear docstrings, including relevant documentation or ADR references where applicable.
- [ ] Audit and improve script tests: verify that every test reflects the current script behavior, identify missing edge cases, and add or update tests where needed. Document the purpose of each test using clear docstrings, including relevant documentation references where applicable.

- [ ] Implement lifecycle-state guards for runtime startup and shutdown, including idempotent `stop()` calls that share concurrent cleanup.
- [ ] Track MarkDB mutation generations so concurrent saves preserve newer mutations instead of marking them as saved.
- [ ] Centralize UTF-8 byte-range validation in `FileStream` and remove duplicate range-slicing logic from `MarkDbDatabase`.
- [ ] Add focused WAL recovery tests for committed, partially applied, incomplete, and corrupted transactions, preserving invalid WAL data for reporting.
- [ ] Add FileStream publication failure tests for interrupted chunk writes, index publication, and obsolete-chunk cleanup; preserve the old index and chunks on failure.
- [ ] Update shutdown documentation to distinguish guaranteed cleanup from best-effort settings and MarkDB persistence behavior.
- [ ] Separate MarkDB database management, persistence, WAL, metadata, and storage operations into clearer responsibility boundaries.
- [ ] Implement the `getSettingDefinitions` method for [dual support](<https://docs.obsidian.md/Plugins/User+interface/Settings#Legacy+imperative+display()+approach>)
- [x] fix Css global build and shadow build according to the ADR-0001.
- [x] Update the DirtyObject `onChange` definition for compatibility (`dffaf07`).
- [x] Add nested property-path tracking to DirtyObject and update its documentation (`514f413`).

## Release Roadmap

### 1.0.0 — Foundation

**Goal: Make the plugin start and stop its apps reliably, give apps the settings they need, and save data safely.**

- [x] Finish the app lifecycle: load apps independently and destroy every running app during plugin shutdown.
- [x] Give each app access to its own settings through the shared app context, and connect that access to the plugin's settings screen and saved settings.
- [x] Finish application settings updates and change notifications, including the placeholder `register()` API.
- [x] Create a shared dirty-state tracker for settings and MarkDB that records changed values and retains a dirty reference until those changes are saved.
- [x] Handle an app failing while it starts: report the problem, clean up that app, and continue loading the other apps.
- [x] Handle shutdown failures: continue destroying the other apps when one app fails to destroy.
- [x] Add runtime tests for independent app loading, shutdown, settings access, and startup or shutdown failures.
- [x] Check that the runtime matches the [Plugin Runtime Architecture](docs/dev/Architecture/PLUGIN.md) guide.
- [x] Finish the main settings screen and plugin-wide settings.
- [ ] Finish integrating MarkDB in `src/core/markdb/` into the plugin:
    - [x] Implement the central MarkDB manager and database lifecycle. (ADR 0003)
    - [x] Implement FileStream with ReadStream and WriteStream. (ADR 0004)
    - [x] Implement WAL transactions and recovery. (ADR 0005)
    - [x] Create the default database on the first plugin startup.
    - [x] Define the database's initial structure, schemas, and data rules.
    - [x] Implement data creation, reading, updating, and deletion.
    - [x] Validate data and provide clear errors.
    - [x] Persist changes and recover data after Obsidian restarts. (ADR 0005)
    - [x] Add tests for MarkDB and its integration with the plugin.
- [x] Update the developer guides for MarkDB, runtime, settings, and development.
- [x] Add tests for changed behavior and ensure existing tests pass.

**Recommended order:** Finish and test the app lifecycle and settings first. Then connect MarkDB and verify its tests.

### 1.1.0 — Hobby Manager

- [ ] Introduce the Hobby Manager.
- [ ] Implement basic hobby creation, viewing, editing, and deletion.
- [ ] Support parent and child hobbies.
- [ ] Integrate Hobby Manager with MarkDB.
- [ ] Add documentation for the new feature.
- [ ] Add and update test cases for the changes.

### 1.2.0 — Hobby Planner

- [ ] First release of Hobby Planner.
- [ ] Plan and organise hobbies through a timeline.

### 1.3.0 — Hobby Ticker

- [ ] First release of Hobby Ticker.
- [ ] Track hobby activities and time spent.
- [ ] Support activity colours and progress tracking.

### 1.4.0 — New Tab Page

- [ ] Introduce a new tab page.
- [ ] Provide a central place to access One-Plugin features.

### 1.5.0 — Hobby Previewer

- [ ] First release of Hobby Previewer.
- [ ] Provide a preview of hobby information and activity.

### 1.6.0 — Data Integration Layer

- [ ] Introduce a data integration layer.
- [ ] Allow users to define rules for fetching external data.
- [ ] Integrate fetched data with Hobby Planner.

---

_This roadmap is subject to change as development progresses. Features and release milestones may be adjusted based on technical requirements and user feedback._

For instructions on organizing roadmap tasks and transferring completed items to the changelog, see the [Roadmap Guide](docs/dev/ROADMAP.md). The [Package Scripts](docs/dev/SCRIPTS.md) guide documents the `node scripts/update-changlog.mjs` helper and its effects.
