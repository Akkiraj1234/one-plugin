# Widget architecture

Widgets are a reserved extension point, not a usable runtime subsystem yet.
The current contract is the `WidgetDefinition` placeholder in
[`src/core/types.ts`](../../src/core/types.ts).

## Current behavior

An application definition may include optional widget definitions. During
startup, the runtime collects those definitions into its internal widget map
after application loading. The map is currently only storage: there is no
widget registry API, renderer, view mounting, lifecycle callback, or
application-to-widget communication protocol.

The existing `newTab` source contains widget-related code, but that application
is not registered and its source does not turn widgets into an active runtime
feature. Do not infer a supported widget API from those files.

## Boundary

Applications may declare metadata only where the current types allow it. They
must not depend on the runtime's internal widget map or invent cross-application
communication through widget objects. A real widget subsystem would need an
explicit contract for ownership, registration, rendering, cleanup, and
communication before implementation.

Until that contract exists, treat widgets as planned/reserved functionality.
The [application architecture](applications.md) and [runtime architecture](runtime.md)
describe the active boundaries.
