# @plq/use-persisted-state: a persisted useState for React

A React hook that works like `useState` and keeps its value in `localStorage`, `sessionStorage`, extension storage (`chrome.storage`, `browser.storage`) or any storage of your own.

[![npm version](https://badge.fury.io/js/@plq%2Fuse-persisted-state.svg)](https://www.npmjs.com/package/@plq/use-persisted-state)
[![Tests](https://github.com/Akurganow/use-persisted-state/actions/workflows/main.yml/badge.svg?branch=main)](https://github.com/Akurganow/use-persisted-state/actions/workflows/main.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/Akurganow/use-persisted-state/blob/main/LICENSE)
[![Support on Ko-fi](https://img.shields.io/badge/Ko--fi-support-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/akurganow)

- 💾 **Any storage.** Use a bundled adapter, or pass an object that implements the small [storage API](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-api.md), synchronous or asynchronous.
- ⚡ **State in sync.** Components that use the same definition and key show the same value. With `localStorage`, other browser tabs follow too.
- 🧩 **Made for browser extensions.** Adapters cover the `local`, `sync` and `managed` areas of `chrome.storage` and `browser.storage`.
- 🔒 **Typed.** Written in TypeScript, with type definitions in the package.
- 📦 **Small.** About 6 kB gzipped with one adapter, without React. It has one tiny runtime dependency and ESM and CommonJS builds, and bundlers drop the exports you don't use.

[Try the demo of each version](#versions) in StackBlitz, or run it from a checkout with `npm ci && npm run demo`.

## Install

```sh
npm install @plq/use-persisted-state
```

### Requirements

React 19 or later, and Node 24 or later for your build and your server. With React 16.8 to 18, use [version 2](#versions).

### Versions

| Version | Status | React | Install | Try and read |
| --- | --- | --- | --- | --- |
| 4 | Prerelease. Its API can still change. | 19 or later | `npm install --save-exact @plq/use-persisted-state@next` | [demo](https://stackblitz.com/github/Akurganow/use-persisted-state/tree/next?startScript=demo&file=demo%2Fsrc%2Fexamples%2FLocalStorageExample.jsx), [docs](https://github.com/Akurganow/use-persisted-state/tree/next/docs) |
| 3 | Current. It gets fixes. | 19 or later | `npm install @plq/use-persisted-state` | [demo](https://stackblitz.com/github/Akurganow/use-persisted-state/tree/main?startScript=demo&file=demo%2Fsrc%2Fexamples%2FLocalStorageExample.jsx), [docs](https://github.com/Akurganow/use-persisted-state/tree/main/docs) |
| 2 | Previous. It gets fixes until version 4 is released. | 16.8 or later | `npm install @plq/use-persisted-state@2` | [demo](https://stackblitz.com/github/Akurganow/use-persisted-state/tree/prev?startScript=demo&file=demo%2Fsrc%2Fexamples%2FLocalStorageExample.jsx), [docs](https://github.com/Akurganow/use-persisted-state/tree/prev#readme) |

Each demo opens in StackBlitz, where you can edit the code.

Stored values carry over to a newer version. The numbers follow [semantic versioning](https://semver.org), so only a new first number brings breaking changes. Prereleases such as `4.0.0-next.0` are the exception. Each one can bring breaking changes, so the command above pins the exact version.

## Quick start

```jsx
import {
  definePersistedState,
  usePersistedState,
} from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/local-storage'

// Once, outside your components
const settings = definePersistedState('settings', storage)

export default function Counter() {
  const [count, setCount] = usePersistedState(settings, 'count', 0)
  const increment = () => setCount(count => count + 1)

  return <button onClick={increment}>{count}</button>
}
```

Click the button, reload the page, and the count is still there. A definition ties a name to a storage. One definition holds as many keys as you need.

## Recipes

### Share state between components and tabs

Use the same definition and the same key. No provider or context is needed.

```jsx
const settings = definePersistedState('settings', storage)

function ThemeButton() {
  const [theme, setTheme] = usePersistedState(settings, 'theme', 'dark')

  return <button onClick={() => setTheme('light')}>{theme}</button>
}

function Page() {
  const [theme] = usePersistedState(settings, 'theme', 'dark')

  return <main className={theme}>Follows the button at once</main>
}
```

With `localStorage`, a change made in one tab also reaches the other tabs of the same origin.

### Use sessionStorage

Change the import. The rest of the code stays the same.

```js
import storage from '@plq/use-persisted-state/storages/session-storage'
```

### Use chrome.storage or browser.storage in an extension

Extension storage is asynchronous, so it has its own hook, `useAsyncPersistedState`.

```jsx
import {
  definePersistedState,
  useAsyncPersistedState,
} from '@plq/use-persisted-state'
import { local } from '@plq/use-persisted-state/storages/chrome-storage'

const settings = definePersistedState('settings', local)

function Counter() {
  const [count, setCount] = useAsyncPersistedState(settings, 'count', 0)
  const increment = () => {
    setCount(count => count + 1).catch(console.error)
  }

  return <button onClick={increment}>{count}</button>
}
```

- Declare the `"storage"` permission in `manifest.json`. `chrome-storage` needs Manifest V3 and Chrome 95 or later.
- The hook shows the initial value until the stored value has loaded. It has no loading flag, so a component cannot tell "still loading" from "nothing stored".
- To change a value based on the previous one, pass a function, as above. The function waits for the stored value. `setCount(count + 1)` before the load has finished would overwrite it.
- The setter returns a promise. Await it, or give it a `catch`.
- Import these adapters only in extension code. Anywhere else, the import itself throws an error.

[Storage adapters](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-adapters.md) covers the `sync` and `managed` areas, Firefox and the `browser` polyfill.

### Reset the state

```js
import { clearPersistedState } from '@plq/use-persisted-state'

clearPersistedState(settings)
```

This removes every key of the definition from storage, and all its hooks return to their initial values. To reset one key, set its initial value again. For an asynchronous storage, `clearPersistedState` returns a promise.

### Type the state

The type comes from the initial value. Name it yourself when the initial value says too little, such as `null` or `[]`.

```tsx
type User = { name: string }

const [user, setUser] = usePersistedState<User | null>(
  settings,
  'user',
  null,
)
```

### Handle a failed write

A write can fail, for example when `localStorage` is full. The hook then returns to the value it had, and the setter throws. An asynchronous setter rejects.

```js
try {
  setDraft(text)
} catch (error) {
  showMessage('Your draft was not saved')
}
```

### Server-side rendering

The server has no `localStorage`, so it renders the initial value. The browser reads the stored value in its first render. When the two differ, React reports a hydration error. `'use client'` alone does not prevent it, because Next.js renders client components on the server too.

Render the component only in the browser. In Next.js, wrap it in a client file:

```jsx
'use client'
import dynamic from 'next/dynamic'

export default dynamic(() => import('./Counter'), { ssr: false })
```

Without `next/dynamic`, show the component after the page has hydrated:

```jsx
'use client'
import { useSyncExternalStore } from 'react'
import Counter from './Counter'

const subscribe = () => () => {}

export default function CounterInBrowser() {
  const isBrowser = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  )

  return isBrowser ? <Counter /> : null
}
```

Either way, the first HTML holds nothing in the component's place.

`useAsyncPersistedState` causes no such mismatch, because it renders the initial value first in the browser too.

### Use your own storage

Any object with `get`, `set`, `remove` and `onChanged` works. This one keeps values in memory:

```js
const items = new Map()

const memoryStorage = {
  get: keys => {
    const wanted = [keys].flat()
    const found = [...items].filter(([key]) => wanted.includes(key))

    return Object.fromEntries(found)
  },
  set: entries => {
    for (const key in entries) items.set(key, entries[key])
  },
  remove: keys => {
    for (const key of [keys].flat()) items.delete(key)
  },
  onChanged: {
    addListener() {},
    removeListener() {},
    hasListener: () => false,
  },
}

const settings = definePersistedState('settings', memoryStorage)
```

Create one definition per name. If the methods return promises, use `useAsyncPersistedState`. A storage that others can change, such as a server or another tab, must also report those changes through `onChanged`. The [storage API](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-api.md) shows how.

## API

| Call | What it does |
| --- | --- |
| `definePersistedState(name, storage)` | Creates a definition. Call it once, outside your components. |
| `usePersistedState(definition, key, initialValue)` | Returns `[value, setValue]` for a synchronous storage. |
| `useAsyncPersistedState(definition, key, initialValue)` | The same for an asynchronous storage. `setValue` returns a promise. |
| `clearPersistedState(definition)` | Removes the stored entry and resets the hooks. |

- `initialValue` is a value or a function that returns one, as in `useState`.
- `setValue` takes a value or an updater, a function `previous => next`. Keep the updater pure, because `useAsyncPersistedState` can run it more than once.
- Given a definition of the other kind of storage, a hook throws a `TypeError` that names the right hook.

[How the hooks behave](https://github.com/Akurganow/use-persisted-state/blob/main/docs/hooks.md) describes every rule: key changes, failed writes, updates that wait for a load, and `<Activity>`.

### Storage adapters

Import an adapter from `@plq/use-persisted-state/storages/<adapter>`.

| Adapter | Also follows changes from |
| --- | --- |
| `local-storage` | other tabs of the same origin |
| `session-storage` | same-origin frames in the same tab |
| `chrome-storage` | other parts of the extension |
| `browser-storage` | other parts of the extension |

- `local-storage` and `session-storage` have a default export. Use them with `usePersistedState`.
- `chrome-storage` and `browser-storage` export `local`, `sync` and `managed`, which is read-only. Use them with `useAsyncPersistedState`.

## Good to know

- **Values are stored as JSON.** A `Date` comes back as a string, `undefined` and functions are not stored, and `NaN` becomes `null`. See [values JSON cannot carry](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-format.md#values-json-cannot-carry).
- **Nothing is encrypted.** Do not store secrets. The library itself sends nothing anywhere. See [SECURITY.md](https://github.com/Akurganow/use-persisted-state/blob/main/SECURITY.md) and [PRIVACY.md](https://github.com/Akurganow/use-persisted-state/blob/main/PRIVACY.md).
- **One definition is one storage entry.** It is named `persisted_state_hook:<name>` and holds all keys. The hook does not read other `localStorage` keys that your app wrote before. See [how to take over an existing key](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-format.md#existing-keys-and-changed-shapes).
- **Write through the hooks.** The hooks do not see a direct `localStorage.setItem` in the same tab, and the next update can overwrite it.
- **Do not mutate a stored object in place.** Components with the same key share it. Set a new object instead.

## Migrating from 2.x

Stored values carry over, and the old `createPersistedState` factories still work until version 4. [Migrating from 2.x to 3](https://github.com/Akurganow/use-persisted-state/blob/main/docs/migrating-to-v3.md) lists what you must change and what can wait.

## Documentation

- [How the hooks behave](https://github.com/Akurganow/use-persisted-state/blob/main/docs/hooks.md): the full rules of the hooks and setters
- [Storage adapters](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-adapters.md): what each bundled adapter needs and reports
- [How values are stored](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-format.md): the entry, values JSON cannot carry, and entries the library cannot read
- [Storage API](https://github.com/Akurganow/use-persisted-state/blob/main/docs/storage-api.md): how to write an adapter
- [Migrating from 2.x to 3](https://github.com/Akurganow/use-persisted-state/blob/main/docs/migrating-to-v3.md)
- [Published claims](https://github.com/Akurganow/use-persisted-state/blob/main/docs/claims.md): the environments and entry points the package supports
- [Changelog](https://github.com/Akurganow/use-persisted-state/blob/main/CHANGELOG.md)

## Help and contributing

Have a question? [Ask in Discussions](https://github.com/Akurganow/use-persisted-state/discussions/categories/q-a). Found a bug? [Open an issue](https://github.com/Akurganow/use-persisted-state/issues/new/choose). Contributions are welcome: [CONTRIBUTING.md](https://github.com/Akurganow/use-persisted-state/blob/main/CONTRIBUTING.md) explains the setup and the commit convention, and the [code of conduct](https://github.com/Akurganow/use-persisted-state/blob/main/CODE_OF_CONDUCT.md) applies.

## A note from the creator

I continue to maintain this project, but my available time is limited. In practice, I usually return to it once or twice a year, so responses may take time.

I use AI-assisted development alongside my own engineering judgment to make maintenance more sustainable and help me return to the project more often. I remain responsible for the project's direction and for every change and release.

— Alexander Kurganov

## License

[MIT](https://github.com/Akurganow/use-persisted-state/blob/main/LICENSE)
