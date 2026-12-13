# Developer guides

Guides are task-oriented instructions. They explain how to perform a task in
this repository and link to the exact API or design page instead of copying
its contract.

Use the [API reference](../api/README.md) when you need a method signature,
return value, error, or supported behavior. Use [architecture](../architecture/README.md)
when you need ownership or implementation structure. Use an [ADR](../adr/README.md)
when you need the reasoning behind an important decision.

## Choose a guide

### Application authors

- [Application development](application-development.md) — create, define,
  register, and test an application.
- [Application context](application-context.md) — use the context capabilities
  from application code.
- [Application lifecycle](application-lifecycle.md) — implement safe startup,
  failure cleanup, and shutdown behavior.
- [MarkDB](markdb.md) — perform common application database work.
- [DirtyObject](dirty-object.md) — use tracked mutable state in an application.

Recommended path: application development → application context → relevant API
reference → lifecycle. Add the MarkDB or DirtyObject guide only when the
application uses that capability.

### Runtime contributors

- [Runtime development](runtime-development.md) — locate runtime ownership,
  investigate failures, make changes, and validate them.
- [Application lifecycle](application-lifecycle.md) — understand the contract
  the runtime provides to applications.

Start with the [architecture index](../architecture/README.md), then use the
runtime guide for the change or debugging workflow.
