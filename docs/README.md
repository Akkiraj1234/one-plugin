# OnePlugin documentation

This is the canonical documentation tree for OnePlugin, an Obsidian plugin
that hosts independently loaded applications and shared services.

## Choose a starting point

| If you are… | Start with | Then read |
| --- | --- | --- |
| New to the repository | [Contributor index](contributors/README.md) | [Overview](contributors/overview.md), [setup](contributors/setup.md), and [workflow](contributors/workflow.md) |
| Building an application | [Application development guide](guides/application-development.md) | [Application API](api/applications.md), [context guide](guides/application-context.md), and the APIs your application uses |
| Understanding the runtime | [Architecture index](architecture/README.md) | [Runtime architecture](architecture/runtime.md) and [Runtime Development Guide](guides/runtime-development.md) |
| Looking up a method or return value | [API reference](api/README.md) | The focused API page for that contract |
| Changing a design boundary | [ADR index](adr/README.md) | The owning ADR, then the related architecture page |
| Running checks or preparing a release | [Package scripts](contributors/scripts.md) | [Setup](contributors/setup.md) and [roadmap/changelog](contributors/roadmap.md) |
| Looking for historical behavior | [History index](history/README.md) | The document marked as historical |
| Using the plugin | [User documentation](users/README.md) | User-facing pages as they become available |

## Documentation categories

- [Architecture](architecture/README.md) explains the current structure,
  ownership, relationships, and runtime workflows.
- [Guides](guides/README.md) explain how to complete a development task.
- [API reference](api/README.md) defines public names, signatures, return
  values, errors, and supported behavior.
- [Contributors](contributors/README.md) covers repository setup, checks,
  workflow, scripts, and planning maintenance.
- [ADRs](adr/README.md) record important decisions, alternatives, and
  consequences. They are not implementation tutorials.
- [History](history/README.md) preserves behavior from superseded versions and
  is not a source for current implementation.
- [Users](users/README.md) contains user-facing product documentation.

## How the categories connect

Start with a category index, then follow its topic link. A topic should answer
one kind of question and link outward instead of copying another page:

```text
Category index
  -> guide for the task
      -> API reference for exact calls and return values
          -> architecture for ownership and implementation location
              -> ADR for rationale and consequences
```

If a page describes a public contract, keep the authoritative detail in the
API reference. If it describes current internal design, keep it in
architecture. If it explains why a design was chosen, keep it in an ADR.

## Source of truth

Documentation follows the current source in `src/`, tests, scripts, and root
configuration. Planned or placeholder behavior is labeled explicitly. When a
page and the implementation disagree, verify the source and update the owning
page rather than adding a second explanation.
