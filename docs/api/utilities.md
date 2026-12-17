<!-- markdownlint-disable MD010-->

# Utility API reference

Shared utility exports are available from `@/modules`. They are general-purpose helpers for immutable data, structural comparison, narrowing, descriptors, and asynchronous serialization.

```ts
import {
	AsyncMutex,
	deepEqual,
	deepFreeze,
	isRecord,
	isTrackable,
	sameDescriptor,
	structuredImmutableClone,
} from '@/modules';
```

Use the public exports from `@/modules` instead of importing files under `src/utils/` directly. For tracked mutable state, see [`DirtyObject` API](dirty-object.md); the utilities here do not replace the `DirtyObject` lifecycle.

## Public surface

| Export                     | Signature                                                     | Returns             | Purpose                                                                     |
| -------------------------- | ------------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------- |
| `structuredImmutableClone` | `(value: V) => V`                                             | Deeply frozen clone | Create an independent clone and freeze it recursively.                      |
| `deepFreeze`               | `<T>(value: T) => T`                                          | Same value          | Recursively freeze all object and array data properties.                    |
| `AsyncMutex`               | `new AsyncMutex()`                                            | Mutex instance      | Serialize asynchronous critical sections in FIFO order.                     |
| `deepEqual`                | `(a: unknown, b: unknown) => boolean`                         | Equality result     | Compare primitives and nested property structures without invoking getters. |
| `isTrackable`              | `(value: unknown) => value is object`                         | Type guard          | Check whether a value can be recursively proxied by `DirtyObject`.          |
| `sameDescriptor`           | `(a?: PropertyDescriptor, b?: PropertyDescriptor) => boolean` | Descriptor equality | Compare data or accessor descriptors by flags and references.               |
| `isRecord`                 | `(value: unknown) => value is Record<string, unknown>`        | Type guard          | Narrow a non-array object value to a string-keyed record shape.             |

## `structuredImmutableClone(value)`

Creates an independent clone with the platform `structuredClone` API, then recursively freezes every object in the clone.

```ts
const original = {
	name: 'Ada',
	preferences: { theme: 'dark' },
};

const snapshot = structuredImmutableClone(original);

console.log(snapshot !== original); // true
console.log(Object.isFrozen(snapshot)); // true
console.log(Object.isFrozen(snapshot.preferences)); // true

snapshot.preferences.theme = 'light'; // Throws in strict mode
```

- `value` must be an object or array; primitives are rejected.
- The input and clone are independent, including nested objects.
- Circular object references in a clone remain circular.
- The function follows the platform `structuredClone` rules. Unsupported values, such as functions, throw from `structuredClone`.
- Symbol-keyed properties are not preserved by `structuredClone`, so they are not expected in the result.

Throws `TypeError` when `value` is `null`, undefined, a primitive, or another non-object value.

## `deepFreeze(value)`

Recursively freezes an object and all nested objects reachable through own data-property values. It returns the original value, not a clone.

```ts
const settings = deepFreeze({
	theme: 'dark',
	tags: ['work'],
});

console.log(Object.isFrozen(settings)); // true
console.log(Object.isFrozen(settings.tags)); // true
```

- Primitive values pass through unchanged.
- Repeated references and circular references are handled without infinite recursion.
- Symbol-keyed and non-enumerable own data properties are frozen when they are reached.
- Accessors are not invoked; nested values behind getters are not traversed.
- This function freezes in place. Use `structuredImmutableClone()` instead when the input must remain mutable.

## `AsyncMutex`

`AsyncMutex` serializes asynchronous critical sections and grants access in FIFO order.

```ts
const mutex = new AsyncMutex();

await mutex.runExclusive(async () => {
	await saveProfile();
});

const release = await mutex.acquire();
try {
	await refreshCache();
} finally {
	release();
}
```

### `new AsyncMutex()`

Creates an unlocked mutex.

### `acquire()`

Returns `Promise<() => void>`.

- If the mutex is unlocked, the returned promise resolves immediately.
- If it is locked, the caller waits in FIFO queue order.
- The returned release function is idempotent.
- Always release in `finally` when using `acquire()` directly.

### `runExclusive(callback)`

Signature: `(callback: () => Promise<T> | T) => Promise<T>`.

The callback can be synchronous or asynchronous. The mutex is released after resolution or rejection.

```ts
const value = await mutex.runExclusive(async () => {
	const latest = await loadLatest();
	return latest.name;
});
```

If the callback throws or rejects, `runExclusive()` rejects with the original error and releases the mutex. The mutex does not protect unrelated mutations that bypass the critical section.

## `deepEqual(a, b)`

Compares two values structurally. Primitive values use `Object.is()`, so `NaN` equals `NaN` and `0` differs from `-0`.

```ts
deepEqual({ value: 1, tags: ['a'] }, { tags: ['a'], value: 1 }); // true
deepEqual(0, -0); // false
deepEqual(Number.NaN, Number.NaN); // true
```

For objects, `deepEqual()` compares:

- Prototype identity.
- Symbol and string own keys.
- Property key presence.
- Descriptor flags.
- Data-property values recursively.
- Data versus accessor descriptor kind.
- Getter and setter function references for accessor descriptors.

It does not invoke getters and does not compare sparse arrays as if they contain `undefined`. Function-valued properties compare by reference. Objects with different prototypes compare unequal.

## `isTrackable(value)`

Narrows a value to `object` when it is one of the plain object shapes supported by `DirtyObject` recursive proxying:

- Standard objects with `Object.prototype`.
- Objects with a `null` prototype.
- Standard arrays with `Array.prototype`.

```ts
if (isTrackable(value)) {
	// Plain object or standard array
}

isTrackable({}); // true
isTrackable(Object.create(null)); // true
isTrackable([]); // true
isTrackable(new Date()); // false
isTrackable(new Map()); // false
```

Primitives, functions, class instances, built-in objects with custom prototypes, and custom array subclasses return `false`.

## `sameDescriptor(a, b)`

Compares two `PropertyDescriptor` values.

```ts
const first = Object.getOwnPropertyDescriptor(source, 'name');
const second = Object.getOwnPropertyDescriptor(target, 'name');

if (!sameDescriptor(first, second)) {
	console.log('The property definition differs');
}
```

- Two `undefined` descriptors are equal.
- A descriptor and `undefined` are unequal.
- Data descriptors compare `writable`, `value`, `configurable`, and `enumerable`.
- Data-property values use `Object.is()`.
- Accessor descriptors compare `get`, `set`, `configurable`, and `enumerable` by reference.
- Data and accessor descriptors are unequal.

## `isRecord(value)`

Narrows unknown input to `Record<string, unknown>` when it is a non-null, non-array object.

```ts
const parsed: unknown = JSON.parse(input);

if (isRecord(parsed)) {
	console.log(parsed.theme);
}
```

This is a structural guard, not a full JSON schema validator:

- Plain objects, null-prototype objects, and other non-array objects pass.
- `null` and arrays fail.
- Primitive values fail.
- The guard does not validate keys or values and does not reject built-in objects.

Use additional checks or a schema validator when the required property types and value constraints must be enforced.

## Related documentation

- [`DirtyObject` API](dirty-object.md) — tracked state, snapshots, persistence, and protected mutations.
- [DirtyObject guide](../guides/dirty-object.md) — short application usage examples.
- [Application API index](README.md) — public module exports and import guidance.
