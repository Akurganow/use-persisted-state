# usePersistedState

[![npm version](https://badge.fury.io/js/@plq%2Fuse-persisted-state.svg)](https://www.npmjs.com/package/@plq/use-persisted-state)
[![Tests](https://github.com/Akurganow/use-persisted-state/actions/workflows/main.yml/badge.svg?branch=main)](https://github.com/Akurganow/use-persisted-state/actions/workflows/main.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-support-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/akurganow)

A React `useState` that persists to `localStorage`, `sessionStorage`, extension storage (`browser.storage` / `chrome.storage`), or any custom backend.

## 🚀 Why `@plq/use-persisted-state`?

- 💾 **Any storage** — Persist state to `localStorage`, `sessionStorage`, extension storage, or anything else that implements the [storage API](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-api.md). The storage can be synchronous or asynchronous.
- ⚡ **State in sync** — Components that use the same definition and key stay in sync. With the `localStorage` adapter, changes also reach other browser tabs.
- 🔑 **One definition, many keys** — A definition serves as many keys as you need, so you don't have to define one for each variable.
- 🧩 **Extension support** — Asynchronous adapters for `chrome.storage` and `browser.storage` cover the `local`, `sync` and `managed` areas.
- 🧱 **Import only what you use** — Each adapter has its own entry point, such as `/storages/local-storage`, and bundlers can drop the exports you don't use.
- 🔒 **Typed** — Written in TypeScript, and type definitions ship with the package.
- 📦 **Small** — A single tiny runtime dependency, [`@plq/is`](https://www.npmjs.com/package/@plq/is). The package has ESM and CommonJS exports.

## Requirements

`@plq/use-persisted-state` requires React 19 or later and Node 24 or later, and is tested against React 19. On React 16.8 to 18, use version 2 (`@plq/use-persisted-state@2`).

What the package supports and promises is summarised in the [published claims](https://github.com/Akurganow/use-persisted-state/blob/main/docs/claims.md), which name the document that holds each detail.

## Install

```sh
npm install @plq/use-persisted-state
```

## Quick start

```jsx
import { definePersistedState, usePersistedState } from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/local-storage'

const example = definePersistedState('example', storage)

export default function App() {
  const [count, setCount] = usePersistedState(example, 'count', 0)
  const handleIncrement = () => setCount(prevCount => prevCount + 1)

  return (
    <div>
      {count}
      <button onClick={handleIncrement}>+</button>
    </div>
  )
}
```

This example uses the bundled `localStorage` adapter; [Storage adapters](#storage-adapters) lists the rest and what each one is for.

To try it locally, run the demo app from a repository checkout: `npm ci && npm run demo`. To try it in the browser with nothing to install, [open the demo in StackBlitz](https://stackblitz.com/github/Akurganow/use-persisted-state?startScript=demo).

## API

```ts
import {
  clearPersistedState,
  definePersistedState,
  useAsyncPersistedState,
  usePersistedState,
} from '@plq/use-persisted-state'
```

### `definePersistedState(name, storage)`

```ts
const definition = definePersistedState(name, storage)
```

- `name` — a namespace for this definition. All keys of the hooks that use it are stored together in a single storage entry named `persisted_state_hook:<name>`.
- `storage` — a synchronous or asynchronous storage backend implementing the [storage API](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-api.md).

Returns a `PersistedStateDefinition` for a `Storage` and an `AsyncPersistedStateDefinition` for an `AsyncStorage`.

`definePersistedState` is a plain function, not a hook. Call it once, at module scope, and keep the result. [Keeping definitions and storages stable](#keeping-definitions-and-storages-stable) says why.

It detects once, when called, whether the backend is asynchronous. A `get` declared `async` is recognised without a call, and any other `get` is called once with `''`. Detection never calls `set` or `remove`, and it discards the result of that `get`. A `get` that is called runs its side effects once.

### `usePersistedState(definition, key, initialValue)` and `useAsyncPersistedState(definition, key, initialValue)`

```ts
const [state, setState] = usePersistedState(definition, key, initialValue)
const [asyncState, setAsyncState] = useAsyncPersistedState(asyncDefinition, key, initialValue)
```

Use `usePersistedState` with a definition of a synchronous storage and `useAsyncPersistedState` with a definition of an asynchronous one. A hook given a definition of the other kind throws a `TypeError` that names the right hook, and TypeScript rejects the call.

Of the bundled adapters, `local-storage` and `session-storage` are synchronous. `browser-storage` and `chrome-storage` are asynchronous.

Both work like `useState`: they return the current state and a setter that accepts either a value or an updater function (`prev => next`). In addition, every update is written to the storage backend, and external changes to the stored value update the state.

#### Both hooks

- `initialValue` is a value or a function that returns it.
- The synchronous setter returns `void`. The asynchronous setter returns a `Promise<void>`.
- Values follow `JSON.stringify`: unsupported members may be omitted or transformed, while values that make serialization throw are not persisted. See [Values JSON cannot carry](#values-json-cannot-carry).
- Setters update React state optimistically before persistence. A synchronous setter throws and an asynchronous setter rejects if reading, parsing, serializing, or writing the shared entry fails. Parsing and serialization failures leave the stored entry unchanged. With a bundled web storage adapter, a synchronous setter also throws what a change listener throws, after every listener has run. Several listener errors arrive as an `AggregateError`. With such an adapter, a setter called inside a change listener of the same storage throws none of the listener errors. The call that started the delivery throws them, such as the outer setter or another document's `storage` event. The [storage API](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-api.md#listener-signature) describes the order in which writes made inside a listener reach listeners, and the limit of 100 on them.
- A failed write rolls its update back:
  - When a synchronous setter's write fails, the hook shows the value it held before the set, and the setter throws.
  - A synchronous setter does not roll back when a newer value has reached the hook since the set. The report of a write that landed before a change listener threw is such a value.
  - When an asynchronous setter's write fails, the hook drops that set. The hook shows its confirmed value, with the other pending sets replayed on it, as described under [`useAsyncPersistedState` only](#useasyncpersistedstate-only). It reads nothing, and the setter rejects with the write error. A change in storage that no report brought stays unseen until the next load or report. A load in flight still applies, because a failed write confirms nothing.
  - A failed set does not change the rules for where a later updater starts. [`usePersistedState` only](#usepersistedstate-only) and [`useAsyncPersistedState` only](#useasyncpersistedstate-only) give those rules. If the asynchronous hook still has no value for its key, the updater waits for one.
- A setter acts for the key it was returned for: it writes that key, and while the hook shows another key, the set does not show its value.
- A hook listens to its key once its passive effects have run for that key. It stops when `<Activity>` hides it, when it unmounts, and when it moves to another key or gets a definition of another storage or name. A `usePersistedState` hook also stops for a moment when its subscription moves, as [Keeping definitions and storages stable](#keeping-definitions-and-storages-stable) describes. A hook that `<Activity>` hides, or mounts hidden, listens once `<Activity>` shows it. A hook that does not listen misses the values that other hooks and other writers, such as another tab, store. Each hook's section below says where an updater given to such a hook starts.
- A set made during a render React discards, such as one a suspended transition holds back, writes storage but may not show.
- A setter kept from a render React discarded writes storage. Called before the first microtask after that render, it still acts as during it. A `usePersistedState` updater then starts from that render's read, and after a discarded mount React warns in development that the component has not mounted. A `useAsyncPersistedState` updater starts from what storage holds when its write runs, even after that render set a plain value through the setter. Called after that first microtask, it shows nothing, so it does not warn.

#### `usePersistedState` only

- The hook calls an `initialValue` function when it starts on a key, when a removal resets the key, and when an updater finds nothing stored.
- When `key` changes, the hook shows the new key's stored value, or its `initialValue` when nothing is stored, from the first render with that key.
- A hook given a definition of another storage or another name behaves as on a key change. It shows the new entry's value from the first render, or its `initialValue` when nothing is stored.
- A render React discards, such as one a suspended transition holds back, changes nothing that the hook shows. A setter the consumer calls during that render still writes storage at once, and the write stays.
- An updater for the key the hook shows starts from the last value set for that key through any hook of the definition, or reported to this hook by storage. That value runs ahead of the screen while a transition holds an update back.
- That rule holds while the hook listens, as [Both hooks](#both-hooks) defines it. An updater given to a hook that does not listen starts from what storage holds, or from the `initialValue` given with that key when storage holds nothing.
- One case differs. The hook renders a key before React commits that key. From such a render until the first microtask after it, an updater starts from the value the hook holds. That value is the render's read, or a value set through this hook since. The updater misses a value that another hook has stored since that render. An updater given while such a render runs is in this case. So is one given in a layout effect, when React commits in the same task as the render. When React commits in a later task, as it can in a transition, a layout-effect updater starts from what storage holds.
- A bundled adapter reports a change to its hooks before the listeners you add to it. An updater passed from such a listener therefore starts from that change. A listener on a custom adapter, or a `storage` handler on `window`, can run before the hook receives a change. An updater passed from a listener that runs first starts from the value before that change, so pass the new value itself.
- An updater for a key the hook does not show starts from what storage holds. When storage holds nothing, it starts from the `initialValue` given with that key.
- A setter for a new key can be called inside a transition that stays held back while the key change is pending. A later urgent render then shows the set value, while `useState` shows the value from before the transition. This happens in the commit that changes the key, and while `<Activity>` hides the hook ([#995](https://github.com/Akurganow/use-persisted-state/issues/995)).
- A setter called while rendering writes storage at once. The bundled web storage adapters then notify every other hook on the entry before the setter returns. When another mounted component uses the same key, React warns in development that one component updated another while rendering. React's `useSyncExternalStore` warns the same way. In that case, set the value from an effect or an event handler instead ([#997](https://github.com/Akurganow/use-persisted-state/issues/997)).

#### `useAsyncPersistedState` only

- **Await an asynchronous setter, or give it a `catch`.** It returns a promise, and a rejected one nobody handles ends the process on Node.
- The hook resolves an `initialValue` function when it starts on a key and when a removal resets the key. Its load and its updaters reuse the value resolved at the start.
- The hook renders `initialValue` first and updates once the stored value has loaded. The load reads behind the definition's pending writes, so a value set before it, even in the same commit, is part of what it reads. A set made while the load is in flight replays on the loaded value: a plain value wins over the loaded value, and an updater starts from the loaded value. A set's value comes back as a copy decoded from storage once its write lands, not as the object passed to the setter.
- When `key` changes, the hook shows the new key's `initialValue` from the first render with that key until the new key's value has loaded.
- A hook given a definition of another storage or another name behaves as on a key change. It shows `initialValue` until the new entry's value has loaded.
- An updater given to a setter kept for a key the hook does not show waits until the definition's earlier writes have landed. It then starts from what storage holds, or from the `initialValue` given with that key.
- The hook keeps a confirmed value: the last value it knows storage to hold. The load confirms one, and so do the check of a storage report and a landed write of this hook. A landed write through another hook of the definition confirms one while this hook listens, as [Both hooks](#both-hooks) defines it. The load picks up a write that landed while the hook did not listen, because it runs again each time the hook is shown. A change in storage that nobody reported is confirmed only when a load or the check of another report finds it.
- What the hook shows is its confirmed value with the sets still pending replayed on it, in call order. A set is pending from the call until its write lands or fails. When a value is confirmed, the hook replays the pending sets on it. So a set made while a report is checked, or while the load is in flight, applies on top of that value.
- Once the hook has a value, an updater is shown at once on the value the hook shows. Where its write starts depends on the hook's state at the write's turn in the definition's write queue. The write starts from the confirmed value when all three of these hold at that turn:
  - the hook listens;
  - the hook has confirmed a value since it last began to listen. Until the load lands, a value confirmed before the load began to read counts only if storage still holds it. A value that JSON omits, such as `undefined`, counts only if storage still lacks the key;
  - the hook has not moved to another key, or to a definition of another storage or name, since the updater was given.

  The sets made before it through this hook are replayed on that value first. If a condition fails, the confirmed value may be older than storage. The write then starts from what storage holds, or from `initialValue` when storage holds nothing.
- On a mount, on a key change and when `<Activity>` shows the hook, a set made while the hook renders or in a layout effect can take its turn before the hook's passive effects run. The hook does not listen at that turn, so an updater's write starts from what storage holds. A plain value set through the hook gives the hook a value, but confirms no value until its write lands.
- A write queued after a storage report's check waits until that check has read the entry and applied. An updater passed from a change listener that runs after the hook's own listener therefore starts from what that check found. One passed from a listener that runs first does so too, as long as the adapter delivers the change to the hook before the updater's write takes its turn. The write's own read then serves as the report's check: the hook confirms any item found, and the write starts from the confirmed value. The hook may first show the updater on the value before the change, then on what the read found. The bundled adapters deliver a change to hooks first. A custom adapter that delivers the hook's listener in a later task lets the write run before the hook has the report, so the write starts from the value before the change.
- **Updaters must be pure**, as React asks of `useState` updaters. The hook can call an updater more than once per set. The hook replays the pending sets when it confirms a value and when a set fails. The hook calls an updater when it shows the updater. It also calls the updater on each replay before the write takes its turn, when the replay has a value to apply the updater to. At that turn it calls the updater once, unless reading storage fails first. Each replay calls an updater at most once. 100 updaters given at once to a hook that has loaded take 5,150 calls in all.
- An updater given before the hook has a value for its key waits for one. It is the exception to the optimistic update: it is shown once the hook has a value. The hook has no value for its key at mount, after a key change, or after it gets a definition of another storage or name. A plain value set through the hook gives it one, and so do the load and the landing of a write. A failed set made before the hook had a value leaves it without one. An updater whose write runs before the hook has a value starts from what storage holds, or from `initialValue` when storage holds nothing.
- Sets made while such an updater waits apply in call order.
- A write that lands is shown, even before the hook's passive effects have run and while `<Activity>` hides the hook.
- An updater that waits stays hidden until the hook has a value. If the hook gets one while the write is pending, from the load for example, the updater shows on it. If the write then fails, the updater leaves the screen, and its promise rejects. A waiting updater whose write fails before the hook has a value, for example because reading storage fails, is never shown.

### `clearPersistedState(definition)`

```ts
clearPersistedState(definition) // void
await clearPersistedState(asyncDefinition) // Promise<void>
```

Removes the definition's whole storage entry. Hooks that use the definition fall back to their initial values, even on a storage that does not report its own removals. On an [inert](#storage-adapters) adapter, the hooks that a set reached reset too. The call reads the entry before it removes it, unless the last change the definition passed to its hooks was a value. A read that fails removes nothing. When the read finds no entry, nothing resets unless a value reaches the hooks before the removal lands. A storage that reports its own removals reports none for an absent entry either.

It returns `void` for a synchronous definition. It throws a `TypeError` when the storage's `get` returns a promise, before removing anything, and when its `remove` returns a promise, after issuing the removal. It returns `Promise<void>` for an asynchronous definition, whose removal waits behind the writes queued before it. That promise rejects when the read or the removal fails.

A hook whose functional `initialValue` throws while it resets makes the call throw, or its promise reject, after the removal has landed. That happens when the definition delivers the removal itself, and when the storage rethrows its listeners' errors, as the bundled web storage adapters do. The hooks of one definition count as one listener. Several hook errors form one `AggregateError`, which sits inside the outer one when other listeners threw too. Such a hook keeps the value it showed. A later `clearPersistedState` call does not reset it while the entry is absent, because the definition has already passed the removal to its hooks. The next value that reaches the hook replaces it.

### Keeping definitions and storages stable

Create each definition once, at module scope, and create the storage object once too. Creating a definition or a storage on every render has these effects:

- `definePersistedState` calls the storage's `get` once on every render to tell the storage's kind, unless `get` is declared `async`.
- An asynchronous definition created on every render starts a separate queue of writes on each render. Writes from different renders can then overlap and drop each other's keys. The setter also gets a new identity on every render.
- On a storage that does not report its own writes, components that each create the definition during render miss each other's writes and clears. Asynchronous hooks that mount in different renders miss each other's even when they share the definition, and such a hook misses a clear through the definition of a later render.
- A storage object created on every render makes either hook throw "Maximum update depth exceeded" on its next render, or at mount under StrictMode. The hook of a deprecated factory throws the same error when the factory gets such a storage during render.

A synchronous hook keeps its subscription and its setter when its component creates the definition on every render with the same storage and name. When a parent creates the definition and passes it to several components, both can change in a component when another one that renders earlier mounts or unmounts. On a storage that does not report its own writes, a set or a clear through a setter or a definition from before that change does not reach every hook. On such a storage, an updater given in a layout effect of that change can also miss another hook's write.

On an asynchronous storage, two definitions with the same name are not coordinated. They keep separate write queues, so their writes can overlap and drop each other's keys. A synchronous storage has no write queue.

### TypeScript

The package ships its own type definitions. The storage contract and the hook types are exported from the entry point:

```ts
import type {
  AsyncPersistedStateDefinition,
  AsyncStorage,
  PersistedStateDefinition,
  Storage,
  StorageChange,
  StorageChangeListener,
  UseAsyncPersistedState,
  UsePersistedState,
} from '@plq/use-persisted-state'
```

`Storage` and `AsyncStorage` are the two backend contracts. `StorageChange`, `StorageChangeListener` and `StorageChangeEvent` describe the `onChanged` event an adapter provides. `PersistedStateDefinition` and `AsyncPersistedStateDefinition` type what `definePersistedState` returns. `UsePersistedState<T>` types the tuple of `usePersistedState`, whose setter returns `void`. `UseAsyncPersistedState<T>` types the tuple of `useAsyncPersistedState`, whose setter returns `Promise<void>`. `PersistedState` is deprecated: it types the hook that a synchronous factory returns.

The longer `@plq/use-persisted-state/lib/@types/storage` path that earlier versions documented continues to work and resolves to the same types. Prefer the entry point: `lib/` is kept open for compatibility only.

### Deprecated factories

The default export and the named `createPersistedState` and `createAsyncPersistedState` are deprecated and go in 4.0.0 ([#1018](https://github.com/Akurganow/use-persisted-state/issues/1018)). They still work, with the differences that [Migrating from 2.x](#migrating-from-2x) lists. Each returns a `[hook, clear]` tuple as before, built on the hooks above.

```ts
import createPersistedState from '@plq/use-persisted-state' // default export
// or
import { createPersistedState, createAsyncPersistedState } from '@plq/use-persisted-state' // named exports
```

- The default export detects the backend the way `definePersistedState` does.
- The named `createPersistedState` is for synchronous backends only and does not detect. Given an asynchronous storage, its hook throws a `TypeError` at its first read, before anything is written. Its clear function throws one when `get` returns a promise, before removing anything, and when `remove` returns a promise, after issuing the removal.
- The named `createAsyncPersistedState` skips detection.

## Migrating from 2.x

Version 3 requires React 19 or later and Node 24 or later. [Requirements](#requirements) names the package version to use with older React.

- `react-dom` is no longer a peer dependency. If your app uses it, list it in your own `package.json`.
- The package expects a modern browser. It uses built-ins such as `Object.hasOwn` without polyfills.
- The package root needs a bundler or test runner that reads `exports` in `package.json`. Webpack 4 and Browserify do not, so they cannot bundle it.
- A [custom storage](#use-custom-storage)'s `onChanged.removeListener` must do nothing for a listener that is not registered. The hooks no longer call `hasListener` first.
- The bundled web storage adapters check a `storage` event for a key against what the storage holds. When an event names its `storageArea`, they report a removal if the event carries no value, and then the value the storage holds now, if it holds one. They ignore an event that names no `storageArea` and does not match what the storage holds. In a test, write the event's `newValue` to the storage, or remove the key for a removal, before you dispatch the event.

A factory becomes a definition at module scope plus a hook that takes it. The deprecated factories still work until 4.0.0, with the differences listed below, so this step can wait.

Before:

```jsx
import createPersistedState from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/local-storage'

const [usePersistedState, clear] = createPersistedState('example', storage)

function Counter() {
  const [count, setCount] = usePersistedState('count', 0)

  return <button onClick={clear}>{count}</button>
}
```

After:

```jsx
import { clearPersistedState, definePersistedState, usePersistedState } from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/local-storage'

const example = definePersistedState('example', storage)

function Counter() {
  const [count, setCount] = usePersistedState(example, 'count', 0)

  return <button onClick={() => clearPersistedState(example)}>{count}</button>
}
```

- `createPersistedState(name, storage)` becomes `definePersistedState(name, storage)`. The storage entry keeps its name, `persisted_state_hook:<name>`, so stored values carry over.
- Rename a local `usePersistedState` destructured from a factory, as in `const [usePersistedState, clear] = createPersistedState(...)`, because both names cannot share one scope.
- Import the new `usePersistedState`.
- The returned hook becomes `usePersistedState(definition, key, initialValue)` for a synchronous backend or `useAsyncPersistedState(definition, key, initialValue)` for an asynchronous one.
- `clear()` becomes `clearPersistedState(definition)`. When the entry exists, both now reset the hooks even on a storage that does not report its own removals. In 2.x those hooks kept their values. [`clearPersistedState`](#clearpersistedstatedefinition) says what happens when the entry is absent. Both can now read the entry before they remove it. When that read fails, they remove nothing, and the call throws, or rejects on an asynchronous backend.
- Given an asynchronous storage, the hook of the named `createPersistedState` now throws a `TypeError` at its first read. It used to read the backend as synchronous and lose the entry's other keys ([#1002](https://github.com/Akurganow/use-persisted-state/issues/1002)). Use `definePersistedState` and `useAsyncPersistedState` instead.
- A component can call a deprecated factory during render with a new name or another storage. Its hook then shows, follows and writes the entry of that name in that storage. In 2.x the hook went on writing the entry it started with, and the asynchronous hook also went on showing the value of that entry.
- A component that calls a deprecated factory of a synchronous storage during render no longer reads its entry again on every render. In 2.x a re-render also picked up a value that the storage had not reported. One case is a value that code in the same tab wrote with `localStorage.setItem`. Another is a value from another component's factory, on a storage that does not report its own writes. The hook now misses such a value, as a hook created at module scope always did, and its next updater replaces it. Create the definition once, at module scope, and write through its hooks.
- A deprecated factory called during render needs a storage object that stays the same between renders. Given a storage object created on every render, its hook now throws "Maximum update depth exceeded". In 2.x such a hook worked. Create the storage once, at module scope.
- The `local-storage` and `session-storage` adapters are [inert](#storage-adapters) without a `window`, even where the runtime defines `localStorage` or `sessionStorage`, as Node 26 does for `sessionStorage` ([#999](https://github.com/Akurganow/use-persisted-state/issues/999)). Run tests that need them in a DOM environment such as jsdom.
- A failed write no longer leaves its value on screen. A synchronous hook shows the value it held before the set. An asynchronous hook drops the set, and its setter rejects with the write error. The hook shows its [confirmed value](#useasyncpersistedstate-only) with the other pending sets replayed on it ([#1011](https://github.com/Akurganow/use-persisted-state/issues/1011), [#1014](https://github.com/Akurganow/use-persisted-state/issues/1014), [#1071](https://github.com/Akurganow/use-persisted-state/issues/1071)). To keep the user's input after a failed write, catch the setter's error and keep that input in your own state.
- An asynchronous updater given before the hook has a value for its key now waits for one and is not shown at once. The load gives the hook a value, and so does a plain set. In 2.x the updater started from `initialValue`, and its write replaced the stored value.
- An asynchronous updater can run more than once per set, so it must be pure. An updater's write starts from the hook's confirmed value at its turn in the write queue. When that value may be older than storage, the write starts from what storage holds instead, or from `initialValue` when storage holds nothing. A hook that does not listen is one such case, and [`useAsyncPersistedState` only](#useasyncpersistedstate-only) lists them all. A write queued after a storage report's check waits for that check ([#1071](https://github.com/Akurganow/use-persisted-state/issues/1071), [#1068](https://github.com/Akurganow/use-persisted-state/issues/1068)).
- A `usePersistedState` updater given to a hook that does not listen starts from what storage holds, as [`usePersistedState` only](#usepersistedstate-only) describes. A hook that `<Activity>` hides and a hook that has unmounted are such hooks. In 2.0.0 and earlier such an updater started from the value the hook held. In 2.0.1 it still does, unless the stored value has changed since the hook last read or wrote it.
- On a custom storage that does not report its own writes, a set now reaches every hook of the definition, except a value that [JSON omits](#values-json-cannot-carry), such as `undefined`. The hook that made the set then shows the value decoded from JSON, so a `Date` becomes a string.
- Hooks on the same definition and key now share the object read from storage. Never mutate it in place.
- The modules under `@plq/use-persisted-state/lib/utils/` are internal helpers of the package, and version 3 does not keep their old call shapes. `lib/utils/use-isomorphic-layout-effect` is gone. `lib/utils/get-persisted-value` has no default export, and its `readPersistedValue` requires a parser. `lib/utils/use-storage-handler` takes the hook's record in place of the key, takes no `storageKey`, `storage` or `valueSource` argument. It requires an options object, which can hold `readEntry`. `lib/utils/extension-storage` has no `createListenerRegistry`, and a route of `lib/utils/storage-event-router` has `fireKeyed` in place of `fire`. The package root exports no replacement for these helpers.
- The setter of `UsePersistedState` returns `void`. Code that awaits a setter types its hook with `UseAsyncPersistedState`, whose setter returns `Promise<void>`. `initialValue` is typed as a value or a function that returns it.

The [changelog](https://github.com/Akurganow/use-persisted-state/blob/main/CHANGELOG.md) lists the other breaking changes, such as those for code that calls a storage adapter directly.

## Clear storage

```jsx
import { clearPersistedState, definePersistedState, usePersistedState } from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/local-storage'

const example = definePersistedState('example', storage)

export default function App() {
  const [count, setCount] = usePersistedState(example, 'count', 0)
  const increment = () => setCount(prevCount => prevCount + 1)
  const clear = () => clearPersistedState(example)

  return (
    <div>
      {count}
      <button onClick={increment}>+</button>
      <button onClick={clear}>Clear</button>
    </div>
  )
}
```

## Use sessionStorage

```jsx
import { definePersistedState, usePersistedState } from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/session-storage'

const example = definePersistedState('example', storage)

function Counter() {
  const [count, setCount] = usePersistedState(example, 'count', 0)

  return <button onClick={() => setCount(count + 1)}>{count}</button>
}
```

## Use async storage

```jsx
import { definePersistedState, useAsyncPersistedState } from '@plq/use-persisted-state'
import { local } from '@plq/use-persisted-state/storages/browser-storage'

const example = definePersistedState('example', local)

function Counter() {
  const [count, setCount] = useAsyncPersistedState(example, 'count', 0)

  return <button onClick={() => setCount(count + 1).catch(console.error)}>{count}</button>
}
```

## Use custom storage

The [storage API](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-api.md) is similar to the WebExtensions `browser.storage` API, with a few differences. Any object implementing it works:

<!-- jscpd:ignore-start -->
```jsx
import { definePersistedState, usePersistedState } from '@plq/use-persisted-state'

const storageListeners = new Set()

const myStorage = {
  get: keys => getItemsFromSomeStorage(keys),
  set: items => setItemsToSomeStorage(items),
  remove: keys => removeItemsFromSomeStorage(keys),
  onChanged: {
    addListener: listener => storageListeners.add(listener),
    removeListener: listener => storageListeners.delete(listener),
    hasListener: listener => storageListeners.has(listener),
  },
}

const example = definePersistedState('example', myStorage)

function Counter() {
  const [count, setCount] = usePersistedState(example, 'count', 0)

  return <button onClick={() => setCount(count + 1)}>{count}</button>
}
```
<!-- jscpd:ignore-end -->

This storage is synchronous. If its methods return promises, use `useAsyncPersistedState` with the definition instead.

Your adapter owns that listener set and calls every listener when the backing store changes. That keeps components on the same key in step with changes made outside the definition, such as from another tab. The definition delivers its own writes to its hooks. The [storage API](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-api.md) documents the change payload and carries the complete example, including how to forward a backend's own events to the listeners.

## Storage adapters

The longer `@plq/use-persisted-state/lib/storages/…` paths that earlier versions documented continue
to work. Prefer the shorter ones below: imported from ES module code, the `lib` path hands back the
CommonJS exports object rather than the adapter, so it needs an extra `.default` that the shorter
path does not.

The `local-storage` and `session-storage` adapters are inert where the page cannot use the storage area:
they read back nothing and discard every write. That happens without a `window`, as on a server (see
[server-side rendering](#server-side-rendering)), and where the browser denies access or has no such area.
The [HTML Standard](https://html.spec.whatwg.org/multipage/webstorage.html#dom-localstorage) has the storage
getter throw a `SecurityError` for an opaque origin, such as a sandboxed iframe's. It also lets the browser
throw one where its policy forbids storage.

On an inert adapter, a set still reaches the other hooks of its definition, because the definition delivers its
own writes. A hook that sets before it listens, such as in a layout effect at mount, loses that value. It resets
to its initial value when it begins to listen. A later `clearPersistedState` call resets the hooks that a set
reached, except a hook whose reset threw (see [`clearPersistedState`](#clearpersistedstatedefinition)).

A bundled web storage adapter's `set` and `remove`, called directly with several keys, notify listeners of
the keys that landed even when a later key fails, then rethrow the failure. If that notification throws too,
an `AggregateError` holds the write or removal error first, then the notification error. That second error is
itself an `AggregateError` when several listeners threw.

### [localStorage](https://developer.mozilla.org/docs/Web/API/Window/localStorage) `@plq/use-persisted-state/storages/local-storage`

- Useful for the average web application.
- Synchronous: use it with `usePersistedState`. Changes made in other browser tabs are picked up through the [`storage` event](https://developer.mozilla.org/docs/Web/API/Window/storage_event), including `localStorage.clear()`, which resets every mounted hook whose entry it removed to its initial value.

### [sessionStorage](https://developer.mozilla.org/docs/Web/API/Window/sessionStorage) `@plq/use-persisted-state/storages/session-storage`

- Useful for state that should not outlive the browser session.
- Synchronous: use it with `usePersistedState`.

### [browser.storage](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/API/storage) `@plq/use-persisted-state/storages/browser-storage`

- Only for web extensions. Asynchronous: use it with `useAsyncPersistedState`.
- Named exports for each storage area: `local`, `sync` and `managed` (note that the [managed area](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/API/storage/managed) is read-only for the extension).
- Chrome provides the `browser` namespace itself from [Chrome 148](https://developer.chrome.com/docs/extensions/develop/concepts/browser-namespace), or from Chrome 152 in an extension that declares a `devtools_page`, and the [polyfill](https://github.com/mozilla/webextension-polyfill) does nothing there. To support earlier Chrome versions, define `browser` with the polyfill or with the guard from that guide, `if (!globalThis.browser) globalThis.browser = chrome`. It has to run in a module imported before this adapter, because the adapter reads `browser.storage` as soon as it is imported.
- You need to declare the "storage" [permission](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/manifest.json/permissions) in your `manifest.json` file.

### [chrome.storage](https://developer.chrome.com/docs/extensions/reference/api/storage) `@plq/use-persisted-state/storages/chrome-storage`

- Only for Chromium-based web extensions. Asynchronous: use it with `useAsyncPersistedState`.
- Named exports for each storage area: `local`, `sync` and `managed` (the managed area is read-only for the extension).
- If your extension runs only in Chromium-based browsers, you can use this adapter without the polyfill.
- You must declare the "storage" permission in the [extension manifest](https://developer.chrome.com/docs/extensions/reference/manifest) to use this adapter.

<!-- jscpd:ignore-start -->
```jsx
import { definePersistedState, useAsyncPersistedState } from '@plq/use-persisted-state'
import { local } from '@plq/use-persisted-state/storages/chrome-storage'

const example = definePersistedState('example', local)

function Counter() {
  const [count, setCount] = useAsyncPersistedState(example, 'count', 0)

  return <button onClick={() => setCount(count + 1).catch(console.error)}>{count}</button>
}
```
<!-- jscpd:ignore-end -->

## Server-side rendering

This library targets browser environments. Two things matter when rendering on a server:

- The bundled `local-storage` and `session-storage` adapters are inert wherever `window` is undefined, as on a server, so the hook keeps its initial value. Node's own `localStorage` and `sessionStorage` stay unused. A `window` shim that points at the global object brings back Node's `sessionStorage`, and `localStorage` when Node runs with `--localstorage-file`, so do not define one on the server.
- The synchronous hook reads from storage during render.

When using an SSR framework (Next.js, Remix, etc.), make sure the components using the hook run only on the client — for example, in client-only components or behind a dynamic import that is disabled during SSR.

## How values are stored

Each definition keeps all of its keys in a single storage entry named `persisted_state_hook:<name>`, holding a JSON object with one property per key:

```
persisted_state_hook:example → {"count":0}
```

Storage backends only ever see serialized strings. Anything you persist ends up unencrypted in the underlying storage — do not store secrets or sensitive data (see [SECURITY.md](https://github.com/Akurganow/use-persisted-state/blob/main/SECURITY.md)). The library itself sends nothing anywhere — see [PRIVACY.md](https://github.com/Akurganow/use-persisted-state/blob/main/PRIVACY.md).

A change reported with an absent or `null` `newValue` is the backend's removal signal: every hook on
that entry resets to its latest initial value, whatever `oldValue` holds. On an asynchronous backend a definition
serializes its own writes and removals, so a failed operation rejects its caller without stopping
the ones queued behind it. Separate definitions and writers outside the library are not coordinated.

An asynchronous backend can report a change after newer writes have already landed — extension
storage reports each write on its own schedule, possibly after the write's promise has settled. So
the definition checks each reported change of another definition or writer: it reads the entry once for all
its hooks, behind its pending writes. The hooks take what the entry holds by then, and replay their pending
sets on it. A reported removal always resets the hooks first.

A write of the definition itself needs no such read, because the definition delivers it before any newer
write of its own can land. A hook therefore never steps back to a value that a newer write has replaced,
with one exception. When the backend answers the hook's load before the read of an older check, the hook
can show the older value, and start an updater from it, until the check of the newer change is done.

Every write replaces the definition's whole entry, but a hook whose value came from storage, and whose
stored item a change leaves as it was, keeps the value it holds, with the same identity, so an effect
or memo keyed on it does not run again. A hook whose own key changed, including through its own
write, takes the stored value, decoded from storage. So does a hook after a reported removal, even when
the entry holds the same item again. The definition delivers each of its writes to its
hooks, whether or not the backend reports it. So a hook that sets a value shows the object passed to
the setter only until the write lands, and then a copy decoded from storage.

Hooks of one definition share the objects they read from storage until the entry changes. A sibling
hook on the same key, and a hook mounted later, receive the same object. Never mutate a value a hook
returns, or an updater's argument, in place.

A synchronous hook reads its value during the first render and subscribes after the commit, so it
reads the entry again as it subscribes and catches up with any change made in between, such as a
write from a sibling component's mount effect.
That read also covers a value the hook's own setter set between the render and the subscription,
such as from a mount effect. The hook then shows a copy decoded from storage, not the object passed
to the setter. If that write failed, the hook shows the value it held before the set.
The hook reads the entry again in the same way each time it starts to listen, such as when `<Activity>`
shows it. If the entry is gone, a hook that shows a stored or a set value resets to its initial value.
If the entry exists but lacks the key, the hook resets only when storage held the value it shows, so a
set `undefined` stays.

### An entry the library cannot read

A write replaces the definition's whole entry, so there is nothing safe to store when the entry already
there is a string that will not parse — the empty string included — or parses to something that is
not an object: another library writing under the same key, or a write cut short. Such an entry is
never rebuilt, and every other hook's key stays exactly where it is:

- an initial read reports the entry on `console.error` and the hook mounts on its initial value;
- a storage change carrying such an entry leaves the hook where it is, unless an asynchronous hook's load is in
  flight. That load then reads the entry again, and the hook takes its initial value unless a newer value was confirmed
  meanwhile. The hook replays its pending sets on that value. Showing a hook again in `<Activity>` starts a load. The
  entry is logged on `console.error`, unless storage has moved past it before an asynchronous definition checks it;
- a setter writes nothing and rolls back, as after any failed write. It then throws on
  a synchronous backend or rejects on an asynchronous one, so the failure is yours to handle.
  Nothing is logged for a failed write.

`clearPersistedState` removes the entry and lets writing resume.

This reaches as far as the adapter reports. Web storage holds only strings, so anything under the
key comes back and is checked. Extension storage holds arbitrary JSON, and the bundled adapters
report a non-string value as absent — the library then reads the entry as empty and its next write
**replaces that value**. Storing your own data under a `persisted_state_hook:` key in extension
storage is not safe, whatever its type.

### Values JSON cannot carry

A few values do not survive `JSON.stringify`. This follows from the format rather than from a choice
the library makes, and no adapter can repair it: once a value has been written, nothing in storage
tells a `null` you stored apart from a `null` that JSON produced.

- **`undefined`** — JSON omits that hook key. The writer retains `undefined`, the shared entry is
  rewritten without that key while sibling keys survive, mounted listeners receiving an entry
  without the key keep their current value, and a fresh reader uses its initial value. A reported
  removal or clear still resets the writer, even one made in another tab before the set.
- **`NaN`, `Infinity`, `-Infinity`** — these are written as `null`. The definition delivers that
  `null` to every hook that uses it, including the writer, whether or not the backend reports the
  write. Any reader after a reload also reads back `null`.
- **A function** — JSON omits that hook key, as it omits `undefined`, and sibling keys survive.
  Under the key `toJSON`, the library leaves the function out of the entry itself. Otherwise
  `JSON.stringify` would call it and store its return value in place of the whole entry.

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](https://github.com/Akurganow/use-persisted-state/blob/main/CONTRIBUTING.md) for setup, testing and the commit convention, and [CODE_OF_CONDUCT.md](https://github.com/Akurganow/use-persisted-state/blob/main/CODE_OF_CONDUCT.md) for community standards.

## A note from the creator

I continue to maintain this project, but my available time is limited. In practice, I usually return to it once or twice a year, so responses may take time.

I use AI-assisted development alongside my own engineering judgment to make maintenance more sustainable and help me return to the project more often. I remain responsible for the project's direction and for every change and release.

— Alexander Kurganov

## License

[MIT](LICENSE)
