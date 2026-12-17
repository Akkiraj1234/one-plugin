# Application lifecycle guide

Implement the three methods in the `Application` contract and let the runtime
call them. The [Application contracts API](../api/applications.md) owns the
signatures; this guide focuses on what application code should do at each
boundary.

## `initialize(context)`

Use initialization to receive the context and prepare application-owned state:

- store the context if later methods need it;
- create settings containers and register setting listeners;
- open or prepare required resources;
- keep cleanup references for every listener, timer, view, or database handle
  you create.

Shared settings and MarkDB are ready before the runtime calls this method. Do
not start work that depends on another application's startup.

## `start()`

Start active behavior only after initialization succeeds. Register commands,
views, observers, and background work through Obsidian's lifecycle-aware APIs
where possible. If startup rejects, the runtime records the application as
failed and attempts `destroy()` on the created instance.

## `destroy()`

Release everything the application owns:

- unsubscribe settings and other listeners;
- stop timers and background tasks;
- remove DOM listeners and views;
- close database handles;
- clear references that keep resources alive.

Make cleanup safe after partial initialization. A missing resource should be
handled as an already-cleaned resource, and one cleanup failure should not stop
the remaining cleanup work.

## Runtime behavior that applications can rely on

Applications are loaded independently, so do not rely on another application's
startup or shutdown order. A failure in one application does not prevent other
registered applications from loading. During unload, the runtime attempts
cleanup for every successful application and continues after failures.

The complete orchestration is documented in [Runtime architecture](../architecture/runtime.md).
For practical runtime debugging or lifecycle changes, use the [Runtime
Development Guide](runtime-development.md).

## Related documentation

- [Application development](application-development.md) — create and register an application.
- [Application context](application-context.md) — use the capabilities received during initialization.
- [Application contracts API](../api/applications.md) — exact interfaces and status of widget definitions.
- [Application architecture](../architecture/applications.md) — ownership and registration design.
