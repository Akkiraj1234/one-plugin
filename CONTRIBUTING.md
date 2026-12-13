# Contributing to OnePlugin

Thank you for contributing. This page defines the project-wide expectations;
the detailed contributor workflow lives in
[`docs/contributors/README.md`](docs/contributors/README.md).

## Start here

1. Read the [contributor documentation index](docs/contributors/README.md).
2. Follow [development setup](docs/contributors/setup.md).
3. Choose the relevant [contribution workflow](docs/contributors/workflow.md).
4. Read the [architecture index](docs/architecture/README.md) and relevant
   [ADRs](docs/adr/README.md) before changing structure or behavior.

## Project expectations

- Keep changes focused and preserve existing runtime boundaries and compatibility.
- Add tests for behaviour changes and update relevant documentation.
- Keep plugin code browser-compatible; use Node.js only in development and build tooling.
- Test with a dedicated vault, never a personal vault.
- Do not commit `workflow.json` or generated `build/` output.
- Follow the [contribution workflow](docs/contributors/workflow.md) for checks, reviews, and pull requests.
- Refer to the [package script reference](docs/contributors/scripts.md) for command details.

**Releases:** Do not run version or release commands during normal development. They can modify files, create commits and tags, and push to the remote. Read the [release instructions](docs/contributors/scripts.md#versioning-and-releases) before using them.

## License

Contributions are distributed under the [GPL-3.0 license](LICENSE).
