# Migrating from 2.x to 3

This page is for an app on `@plq/use-persisted-state` 2.x. Your stored values carry over to version 3. The
old factories (the default export, `createPersistedState` and `createAsyncPersistedState`) still work until
4.0.0. So you can upgrade now and move to the new API later.

## What you must do

Do the steps that concern your app, in this order. Without them, an app, a build or a test can break.

1. Upgrade to React 19 or later and Node 24 or later. On React 16.8 to 18, stay on version 2
   (`@plq/use-persisted-state@2`).
2. Install version 3 with `npm install @plq/use-persisted-state@3`.
3. If your app uses `react-dom`, list it in your own `package.json`. The package no longer asks for it as a
   peer dependency, which is a package that your app must provide.
4. Use a bundler and a test runner that read `exports` in `package.json`. Webpack 4 and Browserify do not, so
   they cannot bundle the package root.
5. Check the browsers you support. The package expects a modern browser and uses built-ins such as
   `Object.hasOwn` without polyfills.
6. If you wrote your own storage adapter, make its
   [`onChanged.removeListener`](storage-api.md#onchanged) ignore a listener that is not registered. The hooks
   no longer call `hasListener` first.
7. If you pass an asynchronous storage to the named `createPersistedState`, use `createAsyncPersistedState`
   or the [new API](#move-to-the-new-api). The hook now throws a `TypeError`. In 2.x it lost other stored
   keys ([#1002](https://github.com/Akurganow/use-persisted-state/issues/1002)).
8. If a component calls a factory during render, move the factory call and its storage to module scope. With a
   new storage object on every render, the hook now throws "Maximum update depth exceeded". In 2.x it worked.
   An asynchronous factory called on every render can also
   [lose keys](hooks.md#keep-definitions-and-storages-stable).
9. Run your type check. Where an asynchronous hook has the type `UsePersistedState`, change it to
   `UseAsyncPersistedState`. The [TypeScript changes](#typescript) say why.
10. If you import from `lib/utils`, update those imports. The list of
    [changed modules](#imports-from-libutils) says how.
11. Run tests that need `localStorage` or `sessionStorage` in a DOM environment such as jsdom. Without a
    `window`, the two web storage adapters are
    [inert](storage-adapters.md#when-web-storage-is-not-available): they read nothing and discard every write.
12. If a test dispatches a `storage` event, first write the event's `newValue` to the storage. For a removal,
    first remove the key.

## Move to the new API

A factory becomes two things: a definition and a hook that takes it. A definition binds a name to a storage,
and you create it once, at module scope. This move can wait until 4.0.0.

Before:

```jsx
import createPersistedState from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/local-storage'

const [usePersistedState, clear] = createPersistedState('example', storage)

export function Counter() {
  const [count, setCount] = usePersistedState('count', 0)

  return (
    <>
      <button onClick={() => setCount(count => count + 1)}>{count}</button>
      <button onClick={clear}>Reset</button>
    </>
  )
}
```

After:

```jsx
import { clearPersistedState, definePersistedState, usePersistedState } from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/local-storage'

const example = definePersistedState('example', storage)

export function Counter() {
  const [count, setCount] = usePersistedState(example, 'count', 0)

  return (
    <>
      <button onClick={() => setCount(count => count + 1)}>{count}</button>
      <button onClick={() => clearPersistedState(example)}>Reset</button>
    </>
  )
}
```

A synchronous storage, such as `localStorage`, answers at once. An asynchronous storage, such as extension
storage, answers with a promise.

| Old | New |
| --- | --- |
| `createPersistedState(name, storage)` | `definePersistedState(name, storage)` |
| `createAsyncPersistedState(name, storage)` | `definePersistedState(name, storage)` |
| The returned hook, synchronous storage | `usePersistedState(definition, key, initialValue)` |
| The returned hook, asynchronous storage | `useAsyncPersistedState(definition, key, initialValue)` |
| `clear()` | `clearPersistedState(definition)` |

If you wrote an asynchronous storage, declare its `get` with `async`. `createAsyncPersistedState` never checked
the kind of storage, but `definePersistedState` [detects it](storage-api.md#how-does-it-tell-the-two-kinds-apart).
A `get` that is not declared `async` and throws for an empty key counts as synchronous.

The stored [entry](storage-format.md#one-entry-per-definition) keeps its name,
`persisted_state_hook:<name>`, so the new code reads what the old code wrote.

If you named the factory's hook `usePersistedState`, drop that name. You now import a hook with the same
name, and both cannot share one scope.

## What behaves differently

### Every app

**A failed write no longer leaves its value on screen**
([#1011](https://github.com/Akurganow/use-persisted-state/issues/1011),
[#1014](https://github.com/Akurganow/use-persisted-state/issues/1014),
[#1071](https://github.com/Akurganow/use-persisted-state/issues/1071)). The hook [rolls the set
back](hooks.md#when-a-write-fails):

- A synchronous hook shows the value it held before the set, and the setter throws.
- An asynchronous hook drops the set, and its setter rejects with the write error. The hook then shows the
  last value it knows storage to hold, with your other pending sets applied to it.

To keep the user's input, catch the error and keep the input in your own state:

```js
try {
  setDraft(text) // synchronous storage
} catch {
  setUnsavedDraft(text)
}
```

For an asynchronous storage, write `setDraft(text).catch(() => setUnsavedDraft(text))`.

**Hooks on the same definition and key share the object read from storage.** Never
[change it in place](storage-format.md#objects-read-from-storage). Return a new object, as in
`setUser(user => ({ ...user, name }))`.

**A clear can read the entry before it removes it.** This applies to `clear()` and to
[`clearPersistedState`](hooks.md#clearing). When that read fails, nothing is removed. The call then throws,
or rejects on an asynchronous storage.

**A synchronous updater can start from storage.** An updater is a function you pass to a setter. It starts
from storage when its hook does not [listen for changes](hooks.md#when-a-hook-listens-for-changes), for
example when `<Activity>` hides it or it has unmounted.

In 2.0.0 and earlier, such an updater started from the value the hook held. In 2.0.1 it still does, unless
the stored value has changed since the hook last read or wrote it.

**The bundled web storage adapters check a `storage` event for a key against the storage.** If the storage
still holds a value, they report that value, not the event's. If the event carries no value, they first
report a removal. They ignore an event that names no `storageArea` and does not match the storage.

**The web storage adapters are inert without a `window`.** They read nothing and discard every write, even
where the runtime defines `localStorage` or `sessionStorage`. In 2.x they used those globals. Node 26 defines
`sessionStorage` ([#999](https://github.com/Akurganow/use-persisted-state/issues/999)).

**Renderers without a `window`, such as Ink,** now run two of the hooks' internal effects as layout effects
instead of passive effects. You need not change anything for this.

### Asynchronous storages

**An early updater now waits.** Given before the hook has a value for its key, an updater waits for one and
is not shown at once. The load gives the hook a value, and so does a plain set.

In 2.x, such an updater started from `initialValue`, and its write replaced the stored value. Sets made while
it waits now apply in call order. If reading storage fails, the waiting set is not shown and its promise
rejects.

**An updater can run more than once per set, so it must be pure.** It must only compute the next value from
the previous one. Its write starts from the last value the hook knows storage to hold. When that value may be
older than storage, the write starts from what storage holds, or from `initialValue` when it holds nothing.

A hook that does not listen for changes is one such case. The [updater
rules](hooks.md#useasyncpersistedstate-updaters) list them all.

**Other changes:**

- After a storage reports a change, the definition reads the entry again. A write queued after that read waits
  for it ([#1071](https://github.com/Akurganow/use-persisted-state/issues/1071),
  [#1068](https://github.com/Akurganow/use-persisted-state/issues/1068)).
- When a write succeeds, the hook shows the stored value, even while `<Activity>` hides it.
- An updater for a key the hook does not show runs after the definition's earlier writes. It starts from
  storage, or from that key's `initialValue`, not from the hook's memory.
- Setting the primitive value a hook already holds can run the component once more. Its children and effects
  do not run.
- A key change can cost one more commit.

### Custom storages

A custom storage is an adapter you wrote. It reports its own writes when it calls its `onChanged` listeners
for them. These changes concern a storage that does not.

- A set now reaches every hook of the definition, except a value that
  [JSON omits](storage-format.md#values-json-cannot-carry), such as `undefined`. The hook that made the set
  then shows the value decoded from JSON, so a `Date` becomes a string.
- A clear of an existing entry now resets the hooks. In 2.x they kept their values.

If your code calls an adapter directly or adds its own change listeners, read the breaking changes in the
[changelog](https://github.com/Akurganow/use-persisted-state/blob/main/CHANGELOG.md).

### Factories called during render

**A new name or another storage now takes effect.** The hook shows, follows and writes the entry of that name
in that storage. In 2.x the hook went on writing the entry it started with. The asynchronous hook also went
on showing that entry's value.

**A synchronous factory's hook no longer reads its entry on every render.** It now misses a value that the
storage did not report, and its next updater replaces that value. A hook created at module scope already
behaved this way.

In 2.x, a re-render picked up such values. One example is a value that code in the same tab wrote with
`localStorage.setItem`. Another is a write from another component's factory, on a storage that does not
report its own writes. Create the definition once, at module scope, and write through its hooks.

### TypeScript

- `UsePersistedState<T>` now types only the synchronous hook, whose setter returns `void`.
- `UseAsyncPersistedState<T>` is new, and its setter returns `Promise<void>`. Use it to type code that
  awaits a setter.
- On a setter typed `UsePersistedState`, a cast to `Promise` or an `instanceof` check no longer compiles.
- The type check still accepts `await` on such a setter, so search your code for it.
- The default export and both named factories return these narrower types.
- `initialValue` is typed as a value or a function that returns it.

### Imports from `lib/utils`

The modules under `@plq/use-persisted-state/lib/utils/` are internal helpers, and version 3 does not keep
their old call shapes. The package root exports no replacement for them.

- `use-isomorphic-layout-effect` is gone.
- `get-persisted-value` has no default export, and its `readPersistedValue` requires a parser.
- `use-storage-handler` takes the hook's record in place of the key. It no longer takes `storageKey`,
  `storage` or `valueSource`. It requires an options object with `parseEntry` and `changes`, which can also
  hold `readEntry`.
- `extension-storage` has no `createListenerRegistry`.
- A route of `storage-event-router` has `fireKeyed` in place of `fire`.

## Deprecated factories

The default export, `createPersistedState` and `createAsyncPersistedState` are deprecated and will be removed
in 4.0.0 ([#1018](https://github.com/Akurganow/use-persisted-state/issues/1018)). Until then they work, with
the differences listed above. Each returns a `[hook, clear]` pair as before, built on the new hooks.

```ts
// The default export
import createPersistedState from '@plq/use-persisted-state'
```

```ts
// The named exports
import { createAsyncPersistedState, createPersistedState } from '@plq/use-persisted-state'
```

- The default export detects whether the storage is synchronous or asynchronous, as `definePersistedState`
  does.
- The named `createPersistedState` is for synchronous storages only and does not detect the kind.
- The named `createAsyncPersistedState` skips detection.

If the named `createPersistedState` gets an asynchronous storage, its hook throws a `TypeError` at its first
read, before anything is written. Its clear function throws one too: see [when clearing
fails](hooks.md#when-clearing-fails).
