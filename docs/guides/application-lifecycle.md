# Application lifecycle

The runtime invokes each registered application independently:

```text
create() → initialize(context) → start()
                         │
                         └─ failure → destroy() when possible
```

If `create`, `initialize`, or `start` fails, the runtime records the failure, logs it, shows a notice, and continues with other applications. A shared-service failure is different: runtime startup aborts and performs shared cleanup.

During shutdown, successfully started applications receive `destroy()` before settings and MarkDB are flushed/closed. One cleanup failure is isolated from the others.

Treat `destroy()` as idempotent or at least safe after partial setup. Release Obsidian registrations, DOM listeners, timers, views, subscriptions, and other resources created by the application. Application order is not a dependency API.
