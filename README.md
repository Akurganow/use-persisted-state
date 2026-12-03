# usePersistedState

[![npm version](https://badge.fury.io/js/@plq%2Fuse-persisted-state.svg)](https://www.npmjs.com/package/@plq/use-persisted-state)
[![Tests](https://github.com/Akurganow/use-persisted-state/actions/workflows/main.yml/badge.svg?branch=main)](https://github.com/Akurganow/use-persisted-state/actions/workflows/main.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-support-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/akurganow)

A React `useState` that persists to `localStorage`, `sessionStorage`, extension storage (`browser.storage` / `chrome.storage`), or any custom backend.

## 🚀 Why `@plq/use-persisted-state`?

- ⚡ **Seamless Cross-Component Sync** — Keep state synchronized across components, with cross-tab updates via the `localStorage` adapter.
- 🧩 **First-Class Extension Support** — Native async adapters for `chrome.storage` (`local`, `sync`, `managed`) and `browser.storage` for WebExtensions.
- 🧱 **Modular Adapters & Tree-Shaking** — Import only what you use (`/storages/local-storage`, `/storages/chrome-storage`) with zero extra bloat.
- 🔒 **Type-Safe & React 19 Ready** — Written in TypeScript with shipped types and full React 19 support.
- 📦 **Ultra Lightweight** — Single tiny runtime dependency ([`@plq/is`](https://www.npmjs.com/package/@plq/is)) with clean ESM and CommonJS exports.

## Features

- Persist state to `localStorage`, `sessionStorage`, extension storage, or almost anything else that implements the [storage API](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-api.md)
- One state factory serves as many keys as needed, so you don't have to call the factory for each variable
- Supports both synchronous and asynchronous storage backends
- Components using the same key stay in sync; with the `localStorage` adapter, changes also propagate across browser tabs
- Written in TypeScript — type definitions ship with the package
- A single tiny runtime dependency: [`@plq/is`](https://www.npmjs.com/package/@plq/is)

## Requirements

To use `@plq/use-persisted-state`, you must use `react@16.8.0` or greater, which includes Hooks.
The library is tested against React 19. The peer range allows React 16.8 and above, though only 19 is exercised in CI.

## Install

```sh
npm install @plq/use-persisted-state
```

## Quick start

```jsx
import createPersistedState from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/local-storage'

const [usePersistedState] = createPersistedState('example', storage)

export default function App() {
  const [count, setCount] = usePersistedState('count', 0)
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

To try it locally, run the demo app from a repository checkout: `npm ci && npm run demo`.

## API

### `createPersistedState(name, storage)` — default export

```ts
const [usePersistedState, clear] = createPersistedState(name, storage)
```

- `name` — a namespace for this factory. All keys created by the returned hook are stored together in a single storage entry named `persisted_state_hook:<name>`.
- `storage` — a synchronous or asynchronous storage backend implementing the [storage API](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-api.md).

Returns a `[usePersistedState, clear]` tuple. The default export detects whether the backend is asynchronous from the shape of its methods wherever it can — a `get` declared `async` settles the question without a call. Only when that does not hold does it call `get('')` once, as a method of your storage, to see whether the result is a `Promise`; `set` and `remove` are never invoked, so detection cannot write to your storage. All three members must be functions. If even a read during setup is undesirable, import one of the named factories below instead — they skip detection entirely.

### Named factories

```ts
import { createPersistedState, createAsyncPersistedState } from '@plq/use-persisted-state'
```

- `createPersistedState(name, storage)` — for synchronous backends only (`localStorage`, `sessionStorage`).
- `createAsyncPersistedState(name, storage)` — for asynchronous backends only (`browser.storage`, `chrome.storage`, custom promise-based backends).

### `usePersistedState(key, initialValue)`

```ts
const [state, setState] = usePersistedState(key, initialValue)
```

Works like `useState`: returns the current state and a setter that accepts either a value or an updater function (`prev => next`). In addition, every update is written to the storage backend, and external changes to the stored value update the state.

- Values follow `JSON.stringify`: unsupported members may be omitted or transformed, while values that make serialization throw are not persisted. See [Values JSON cannot carry](#values-json-cannot-carry).
- Setters update React state optimistically before persistence, except a set that waits for storage on an asynchronous backend, which is shown at its turn in the write queue; see below. A synchronous setter throws and an asynchronous setter rejects if reading, parsing, serializing, or writing the shared entry fails. Parsing and serialization failures leave the stored entry unchanged. A load or a report of the entry can replace a value whose write failed ([#1011](https://github.com/Akurganow/use-persisted-state/issues/1011)). The report can come from another writer or, on a backend that [reports its own writes](#how-values-are-stored), from this factory's write of any key.
- **Await an asynchronous setter, or give it a `catch`.** It returns a promise, and a rejected one nobody handles ends the process on Node 15 and later.
- With an asynchronous backend, the hook renders `initialValue` first and updates once the stored value has loaded. The load reads behind the factory's pending writes, so a value set before it, even in the same commit, is part of what it reads; a value set while it is in flight wins over it.
- When `key` changes on a synchronous backend, the hook shows the new key's stored value, or its `initialValue` when nothing is stored, from the first render with that key. A render React discards, such as one a suspended transition holds back, changes nothing that the hook shows; a setter the consumer calls during that render still writes storage at once, and the write stays.
- When `key` changes on an asynchronous backend, the hook shows the new key's `initialValue` from the first render with that key until the new key's value has loaded. An updater function given in the meantime, to that visit's setter or to one kept from an earlier visit of the key, waits for storage, as described below.
- A render React discards, such as one a suspended transition holds back, on an asynchronous backend. This covers values set during that render and later calls of a setter kept from it. The first three are alternative cases; the fourth note applies to all three, the fifth to the first and third:
  - Through the setter of a discarded mount, a render that would have mounted the hook, a set never reaches the hook, so the set does not show its value, whichever key it is for.
  - Otherwise, through the setter that render returns for the key the hook shows: that is the key's own setter, and a later call of it acts like any setter of that key. During the render itself, the set does not show its value. Later updaters start from that value, and a load still in flight is not applied. The hook keeps showing what it showed, its `initialValue` if nothing had loaded, until a stored change shows the write (see the fourth note). [A report being checked](#how-values-are-stored) when the render sets the value is dropped. A set that waits for storage is the exception: it is shown at its turn (see "On an asynchronous backend" below).
  - Otherwise, through the setter that render returns for another key, the set does not show its value until that key commits through the hook. The setter's writes reach storage in the order they were called, with the factory's other writes. Once its key commits through the hook, the setter acts like any setter of that key.
  - A write whose set does not show its value still reaches storage and stays, and the hook shows it as it shows any stored change: through a later load or, on a backend that reports its own writes, through the report of that write.
  - An updater given to the setter of a discarded mount, or to one a discarded render returns for another key before that key commits through the hook, starts from storage or from the last value the setter set; which of the two is not specified ([#992](https://github.com/Akurganow/use-persisted-state/issues/992)).
- A setter acts for the key it was returned for: it writes that key, and while the hook shows another key, the set does not show its value.
- A set through the setter of a discarded mount, a render that would have mounted the hook, can make React warn, in development, about an update to a component that has not mounted ([#1012](https://github.com/Akurganow/use-persisted-state/issues/1012)). Only a set that the hook applies at once can: on a synchronous backend, any set; on an asynchronous backend, the first plain value the setter is given while none of its earlier sets waits for storage, and every set after it. React never gives this warning during a render, so no set made during that render gives it. A plain value set then can still be that first one, so every set after it can warn. React gives this warning at most once per component name.
- On a synchronous backend, an updater function for the key the hook shows starts from the last value set through this hook's setters or reported by storage, which runs ahead of what is on screen while a transition holds an update back. For a key the hook does not show, it starts from what storage holds, or from the `initialValue` given with that key when storage holds nothing. An updater given to the setter of a discarded mount, or to one a discarded render returns for another key before that key commits through the hook, starts from storage or from the value its render read or the last value it set; which of the two is not specified ([#992](https://github.com/Akurganow/use-persisted-state/issues/992)).
- On an asynchronous backend:
  - An updater function for the key the hook shows starts from the last value set through this hook's setters or applied from storage, which runs ahead of what is on screen while a transition holds an update back.
  - Before the hook has a value for that key, loaded, reported or set through its setters, whether at mount or after a key change, an updater waits for storage instead: it runs once the factory's earlier writes have landed. If the hook has a value for that key by then, the updater starts from it, as above; otherwise it starts from what storage holds then, or from the `initialValue` given with that key when storage holds nothing. An updater for a key the hook does not show runs behind the factory's writes in the same way; for a setter a discarded render returns, see "A render React discards, such as one a suspended transition holds back, on an asynchronous backend" above.
  - While an update for the key the hook shows waits, until its write settles, every later set for that key, a plain value included, waits behind it, so values are shown and stored in the order the setters were called.
  - A set that waits is shown at its turn. A plain value, or an updater on a value the hook already has, is shown then even if reading the entry fails, and its setter rejects; an updater that needs the stored value does not run. If `<Activity>` hides the hook then, it is shown once the hook is shown again and its write has landed, and later updaters start from it meanwhile. Once the hook has moved to another key or unmounted, even if it has come back to that key since, it is not shown; its write lands either way, the next visit loads it, and a setter kept past unmount starts from it.

### `clear()`

Removes the factory's whole storage entry. Hooks created by that factory fall back to their initial values. An entry that was not there is not reported as removed, so nothing resets. Returns `void` for synchronous backends and `Promise<void>` for asynchronous ones.

### TypeScript

The package ships its own type definitions. The storage contract and the hook's own types are exported from the entry point:

```ts
import type { Storage, AsyncStorage, StorageChange, StorageChangeListener } from '@plq/use-persisted-state'
```

`Storage` and `AsyncStorage` are the two backend contracts. `StorageChange`, `StorageChangeListener` and `StorageChangeEvent` describe the `onChanged` event an adapter provides. `PersistedState` and `UsePersistedState` type the hook and the tuple it returns.

The longer `@plq/use-persisted-state/lib/@types/storage` path that earlier versions documented continues to work and resolves to the same types. Prefer the entry point: `lib/` is kept open for compatibility only.

## Clear storage

```jsx
import createPersistedState from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/local-storage'

const [usePersistedState, clear] = createPersistedState('example', storage)

export default function App() {
  const [count, setCount] = usePersistedState('count', 0)
  const increment = () => setCount(prevCount => prevCount + 1)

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
import createPersistedState from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/session-storage'

const [usePersistedState, clear] = createPersistedState('example', storage)
```

## Use async storage

```jsx
import createPersistedState from '@plq/use-persisted-state'
// or, to skip async detection:
import { createAsyncPersistedState } from '@plq/use-persisted-state'
import { local } from '@plq/use-persisted-state/storages/browser-storage'

const [usePersistedState, clear] = createPersistedState('example', local)
```

## Use custom storage

The [storage API](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-api.md) is similar to the WebExtensions `browser.storage` API, with a few differences. Any object implementing it works:

```jsx
import createPersistedState from '@plq/use-persisted-state'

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

const [usePersistedState, clear] = createPersistedState('example', myStorage)
```

Your adapter owns that listener set and calls every listener when the backing store changes, which is what keeps components on the same key in sync. The [storage API](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-api.md) documents the change payload and carries the complete example, including how to forward a backend's own events to the listeners.

## Storage adapters

The longer `@plq/use-persisted-state/lib/storages/…` paths that earlier versions documented continue
to work. Prefer the shorter ones below: imported from ES module code, the `lib` path hands back the
CommonJS exports object rather than the adapter, so it needs an extra `.default` that the shorter
path does not.

### [localStorage](https://developer.mozilla.org/docs/Web/API/Window/localStorage) `@plq/use-persisted-state/storages/local-storage`

- Useful for the average web application.
- Synchronous. Changes made in other browser tabs are picked up through the [`storage` event](https://developer.mozilla.org/docs/Web/API/Window/storage_event), including `localStorage.clear()`, which resets every mounted hook whose entry it removed to its initial value.

### [sessionStorage](https://developer.mozilla.org/docs/Web/API/Window/sessionStorage) `@plq/use-persisted-state/storages/session-storage`

- Useful for state that should not outlive the browser session.
- Synchronous.

### [browser.storage](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/API/storage) `@plq/use-persisted-state/storages/browser-storage`

- Only for web extensions. Asynchronous.
- Named exports for each storage area: `local`, `sync` and `managed` (note that the [managed area](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/API/storage/managed) is read-only for the extension).
- Chrome provides the `browser` namespace itself from [Chrome 148](https://developer.chrome.com/docs/extensions/develop/concepts/browser-namespace), or from Chrome 152 in an extension that declares a `devtools_page`, and the [polyfill](https://github.com/mozilla/webextension-polyfill) does nothing there. To support earlier Chrome versions, define `browser` with the polyfill or with the guard from that guide, `if (!globalThis.browser) globalThis.browser = chrome`. It has to run in a module imported before this adapter, because the adapter reads `browser.storage` as soon as it is imported.
- You need to declare the "storage" [permission](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/manifest.json/permissions) in your `manifest.json` file.

### [chrome.storage](https://developer.chrome.com/docs/extensions/reference/api/storage) `@plq/use-persisted-state/storages/chrome-storage`

- Only for Chromium-based web extensions. Asynchronous.
- Named exports for each storage area: `local`, `sync` and `managed` (the managed area is read-only for the extension).
- If your extension runs only in Chromium-based browsers, you can use this adapter without the polyfill.
- You must declare the "storage" permission in the [extension manifest](https://developer.chrome.com/docs/extensions/reference/manifest) to use this adapter.

```jsx
import createPersistedState from '@plq/use-persisted-state'
import { local } from '@plq/use-persisted-state/storages/chrome-storage'

const [usePersistedState, clear] = createPersistedState('example', local)
```

## Server-side rendering

This library targets browser environments. Two things matter when rendering on a server:

- The bundled `local-storage` and `session-storage` adapters can be imported without `localStorage` / `sessionStorage`. Where the global is missing the adapter reads back nothing and discards every write, so the hook keeps its initial value rather than throwing.
- The synchronous hook reads from storage during render.

When using an SSR framework (Next.js, Remix, etc.), make sure the components using the hook run only on the client — for example, in client-only components or behind a dynamic import that is disabled during SSR.

## How values are stored

Each factory keeps all of its keys in a single storage entry named `persisted_state_hook:<name>`, holding a JSON object with one property per key:

```
persisted_state_hook:example → {"count":0}
```

Storage backends only ever see serialized strings. Anything you persist ends up unencrypted in the underlying storage — do not store secrets or sensitive data (see [SECURITY.md](https://github.com/Akurganow/use-persisted-state/blob/main/SECURITY.md)).

A change reported with an absent or `null` `newValue` is the backend's removal signal: every hook on
that entry resets to its latest initial value, whatever `oldValue` holds. On an asynchronous backend a factory
serializes its own writes and removals, so a failed operation rejects its caller without stopping
the ones queued behind it. Separate factories and writers outside the library are not coordinated.

**Reports its own writes:** every bundled adapter does, except a web storage adapter whose global
(`localStorage` or `sessionStorage`) is missing; such an adapter stores nothing (see [Server-side
rendering](#server-side-rendering)). The extension adapters report every change to their area, whoever
made it, on their own schedule. The web storage adapters report their own writes as they make them, and
other documents' changes through the `storage` event; a write made directly to `localStorage` or
`sessionStorage` in the same document is not reported (see the [Storage API contract
notes](docs/storage-api.md#contract-notes)). Some custom adapters report only other writers' changes. A
hook on such an adapter still shows its own sets and the changes the adapter reports. Other hooks of the
same factory and key are not told of that hook's writes. They pick one up only from a later reported
change to the entry, or from their next read, such as a remount or key change. `clear()` empties storage
but does not reset mounted hooks.

An asynchronous backend can report a change after newer writes have already landed — extension
storage reports each write on its own schedule, possibly after the write's promise has settled. So
before an asynchronous hook applies a reported change to its key, it reads the entry again behind the
factory's pending writes and applies the change only if storage still holds it and the hook has not
set a newer value since. A report that storage has moved past is dropped; the change that moved it is
reported in turn. A hook therefore never steps back to a value its own newer write or anyone else's
has replaced, and a removal, too, resets a hook only while its key is still absent.

Every write replaces the factory's whole entry, but a hook whose value came from storage, and whose
stored item a change leaves as it was, keeps the value it holds, with the same identity, so an effect or
memo keyed on it does not run again. A hook whose own key changed, including through its own write,
takes the stored value, decoded from storage. A value you set is not one read from storage: until the
backend reports that write back, the next change to the entry, or a load that reads it, decodes the
hook's item again, so with a backend that does not report its own writes, a sibling's write still gives
that value a new identity once.

A synchronous hook reads its value during the first render and subscribes after the commit, so it
reads the entry again as it subscribes and catches up with any change made in between, such as a
write from a sibling component's mount effect.

### An entry the library cannot read

A write replaces the factory's whole entry, so there is nothing safe to store when the entry already
there is a string that will not parse — the empty string included — or parses to something that is
not an object: another library writing under the same key, or a write cut short. Such an entry is
never rebuilt, and every other hook's key stays exactly where it is:

- an initial read reports the entry on `console.error` and the hook mounts on its initial value;
- a storage change carrying such an entry is reported and ignored, leaving the hook where it is;
- a setter keeps the value you set in memory, writes nothing, and then throws on a synchronous
  backend or rejects on an asynchronous one, so the failure is yours to handle. Earlier versions
  reported it on `console.error` instead; nothing is logged for a failed write now.

The factory's `clear` removes the entry and lets writing resume.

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
  without the key keep their current value, and a fresh reader uses its initial value.
- **`NaN`, `Infinity`, `-Infinity`** — these are written as `null`. A storage change reported by the
  backend applies that `null` to every listening component, including the writer. Any reader after
  a reload also reads back `null`.

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](https://github.com/Akurganow/use-persisted-state/blob/main/CONTRIBUTING.md) for setup, testing and the commit convention, and [CODE_OF_CONDUCT.md](https://github.com/Akurganow/use-persisted-state/blob/main/CODE_OF_CONDUCT.md) for community standards.

## A note from the creator

I continue to maintain this project, but my available time is limited. In practice, I usually return to it once or twice a year, so responses may take time.

I use AI-assisted development alongside my own engineering judgment to make maintenance more sustainable and help me return to the project more often. I remain responsible for the project's direction and for every change and release.

— Alexander Kurganov

## License

[MIT](LICENSE)
