# Storage API

A storage is the object that the library reads and writes. Write one, also called an adapter, to keep hook
state in your own backend. The API is a small part of the WebExtensions
[`browser.storage`](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/API/storage) API.

A storage has `get`, `set`, `remove` and an `onChanged` event. There are two kinds:

- **`Storage`** is synchronous: its methods return plain values. Use it with `usePersistedState`.
- **`AsyncStorage`** is asynchronous: the same methods return promises. Use it with `useAsyncPersistedState`.

`definePersistedState(name, storage)` accepts either kind and detects which one it got. A definition keeps all
its hook keys in one string, the entry, under the storage key `persisted_state_hook:<name>`.

## A complete storage

This synchronous storage over a `Map` is complete:

```js
import { definePersistedState } from '@plq/use-persisted-state'

const data = new Map()
const listeners = new Set()

const memoryStorage = {
  get: keys => Object.fromEntries([...data].filter(([key]) => [keys].flat().includes(key))),
  set: items => {
    for (const [key, value] of Object.entries(items)) data.set(key, value)
  },
  remove: keys => {
    for (const key of [keys].flat()) data.delete(key)
  },
  onChanged: {
    addListener: listener => listeners.add(listener),
    removeListener: listener => listeners.delete(listener),
    hasListener: listener => listeners.has(listener),
  },
}

export const settings = definePersistedState('settings', memoryStorage)
```

If something else can change the data, report each change after you have stored it:

```js
export function changeFromOutside(key, newValue) {
  const oldValue = data.get(key) ?? null

  if (newValue === null) data.delete(key)
  else data.set(key, newValue)

  for (const listener of [...listeners]) listener({ [key]: { oldValue, newValue } })
}

// Each hook on `settings` now shows what this entry holds.
changeFromOutside('persisted_state_hook:settings', '{"theme":"dark"}')
```

An asynchronous storage has the same members, and `get`, `set` and `remove` return promises:

```js
const serverStorage = {
  get: async keys => fetchItems([keys].flat()),
  set: async items => saveItems(items),
  remove: async keys => deleteItems([keys].flat()),
  onChanged: memoryStorage.onChanged,
}
```

Declare `get` with `async`, so the library can tell the kind without calling it.

## Methods

Values are strings. The library writes JSON and expects `get` to return exactly the string that `set` got. If
your backend can hold other data, leave it out of what `get` returns.

| Method | What it does |
| --- | --- |
| `get(keys)` | Takes a key or an array of keys. Returns an object with one property for each key that exists. |
| `set(items)` | Stores each property of `items` under its name. |
| `remove(keys)` | Takes a key or an array of keys, and removes them. |

- **`get` right after `set` returns the new value.** The hooks take what `get` returns, not what a report says.
- **Throw or reject when a write fails.** The setter passes the error to its caller, and the library calls
  `get` to learn what the storage holds. After an asynchronous `remove` that rejects, it does not. So such a
  `remove` has to leave the data in place, or report the change.
- **A synchronous `get` should not throw.** The error reaches the component that renders the hook, or the
  caller of the setter. When an asynchronous `get` rejects, the setter that needed it rejects too. For a hook
  that only reads, the library logs the error with `console.error`.
- **Every promise must settle.** The library runs the reads and writes of an entry one after another, so a
  promise that never settles blocks the ones behind it.

## `onChanged`

The library adds one listener for all hooks of an entry when the first of them mounts, and removes it when the
last one unmounts.

- `addListener(listener)` adds a listener.
- `removeListener(listener)` removes it. It must not throw for a listener that is not registered.
- `hasListener(listener)` says whether it is registered. The library does not call it.

A listener gets an object that maps each changed storage key to its values:

```ts
type StorageChangeListener = (changes: { [key: string]: StorageChange }) => void

interface StorageChange {
  oldValue?: string | null
  newValue?: string | null
}
```

**Store a change before you report it.** For the library, a report only says that a key changed. It then calls
`get` and shows what `get` returns. It ignores `oldValue` and `newValue`, so late and repeated reports do no
harm.

**Report the changes of others.** The library tells its own hooks about their own writes, so you need not
report those. A change that nobody reports shows after the next set, the next report, or when
another hook mounts.

## How the library uses your storage

**Detection.** `definePersistedState` takes a `get` declared `async` as asynchronous. It calls any other `get`
once with `''` and looks for a promise. A `get` that throws then counts as synchronous. If a
storage that counted as synchronous later returns a promise from `get`, the hook throws a `TypeError`.

**Reads.** The library reads the entry when a hook mounts, before each set, and after each report. On an
asynchronous storage, it combines the reads of hooks that have not started yet into one `get` call. When a
change is reported while a set reads, the set reads again, at most five times in all. It does so only while a
hook of the entry is mounted, because only then does the library listen to the storage.

**Writes.** Each set writes the whole entry with one changed key. On an asynchronous storage, the sets and
clears of an entry run one after another. Other pages and other writers are not coordinated, because a storage
has no lock.

**An entry the library cannot read** is never replaced. See [how values are
stored](storage-format.md#an-entry-the-library-cannot-read).

## Listeners of your own

You can add your own listener to a bundled adapter with `storage.onChanged.addListener(listener)`.

### Order of changes

The bundled adapters give every listener the changes in the order of the writes. A listener can write too. Its
change then waits until the current one has reached every listener. After 100 such changes in a row, the
adapter drops the rest and throws an error that names the cause. So stop writing once the entry holds what you
want.

### Errors of listeners

The bundled adapters call every listener, also after one has thrown. With `local-storage` and
`session-storage`, the call that made the first change then throws the error, or an `AggregateError` when
there are several. That call is your `set` or `remove`, the setter of a hook, or `clearPersistedState`. The
change has succeeded by then.

### Storage events

The `local-storage` and `session-storage` adapters turn the browser's [`storage`
event](https://developer.mozilla.org/docs/Web/API/Window/storage_event) into reports.

- The event can arrive late. The adapters report the value that the storage holds now as `newValue`, or `null`
  when the key is gone.
- `localStorage.clear()` in another tab names no key. The adapters then report every key that they have seen
  with a value.
- If you dispatch such an event yourself, for example in a test, change the storage first and pass
  `storageArea`.

## TypeScript

```ts
import type {
  AsyncStorage,
  Storage,
  StorageChange,
  StorageChangeEvent,
  StorageChangeListener,
} from '@plq/use-persisted-state'
```
