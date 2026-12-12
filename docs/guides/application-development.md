# Application development

An application has a definition, an implementation, and an explicit registration entry.

## Minimal definition

```ts
import type { ApplicationDefinition } from '@/core/types';
import { ExampleApplication } from './index';

const example: ApplicationDefinition = {
  id: 'example',
  name: 'Example',
  default_settings: { enabled: true },
  create: () => new ExampleApplication(),
};

export default example;
```

Register the definition from [`src/registry.ts`](../../src/registry.ts). Adding files under `src/apps/` does not activate an application.

## Implementation rules

Implement `initialize(context)`, `start()`, and `destroy()`. Initialize dependencies and register resources in `initialize()`, start active work in `start()`, and release everything owned by the application in `destroy()`. Make cleanup safe after partial initialization because the runtime calls it after failed startup when an instance exists.

Use the context contracts. Do not access runtime maps, settings-manager internals, MarkDB manager lifecycle methods, or another application's private implementation. Do not rely on startup order. Keep browser-compatible code under `src/`.

## Validation

Add focused tests for behavior that can run without Obsidian. For UI changes, build and deploy to a dedicated test vault. Run the relevant tests, lint, and production build before opening a pull request; see [contributor workflow](../contributors/workflow.md).
