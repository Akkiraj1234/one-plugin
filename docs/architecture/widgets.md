# Widget status

Widget definitions are currently a placeholder in [`src/core/types.ts`](../../src/core/types.ts). The runtime collects optional `WidgetDefinition` values from registered application definitions, but it does not expose a widget registry, rendering lifecycle, or cross-application communication API.

Do not build application behavior on widget collection or assume that one application can call another through widgets. A future widget contract needs a separate architectural decision covering ownership, registration, lifecycle, communication, and failure handling.

This page replaces the former placeholder architecture note and intentionally documents the limitation rather than presenting planned functionality as available.
