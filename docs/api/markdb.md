# MarkDB API reference

Import supported exports from `@modules`:

```ts
import {
  MarkDbError,
  type MarkDbApplicationApi,
  type ReadBytesResult,
  type ReadContinuation,
  type StreamPosition,
} from '@modules';
```

Applications normally use `context.markdb`, not a directly constructed manager. The API is:

| Export/operation | Supported purpose |
| --- | --- |
| `MarkDbApplicationApi` | Type of the context capability: `open`, `create`, `close`, `delete`. |
| `MarkDbError` | Stable MarkDB error class with categorized failures. |
| `FileStream` | Lower-level chunk-backed stream export; use only when a lower-level integration explicitly requires it. |
| `ReadBytesResult`, `ReadContinuation`, `StreamPosition` | Types for the lower-level stream API. |
| `normalizeStorageDirectory`, `encodeText`, `decodeText` | Exported storage helpers; they do not replace the manager lifecycle. |

The manager and database handle operations are documented in the [MarkDB guide](../guides/markdb.md). Internal manager lifecycle methods and state are not part of the application contract.
