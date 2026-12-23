# Storage adapters

This page shows which bundled adapter to use, where its changes arrive, and when it can store nothing. To
install the package and start, see the [README](../README.md).

A storage is the object that a definition reads and writes. A definition is what
`definePersistedState(name, storage)` returns. An adapter is a storage that connects the library to a backend
such as `localStorage`. This page covers the bundled ones.

A definition keeps [all its keys](storage-format.md#one-entry-per-definition) in one string in storage, called
the entry.

## Which adapter to use

| You need | Adapter | Hook |
| --- | --- | --- |
| State that stays after the browser closes | `local-storage` | `usePersistedState` |
| State for one browser tab | `session-storage` | `usePersistedState` |
| A web extension, through `browser.storage` | `browser-storage` | `useAsyncPersistedState` |
| A Chromium extension, through `chrome.storage` | `chrome-storage` | `useAsyncPersistedState` |

Import each one from `@plq/use-persisted-state/storages/<adapter>`. For another backend, write your own
storage with the [storage API](storage-api.md).

### The extension adapters need an extension

`browser-storage` and `chrome-storage` read `browser.storage` or `chrome.storage` as soon as they are imported.
Outside an extension, the import itself throws.

- Where the `browser` or `chrome` global does not exist, as in Node, a unit test or a server render, the import
  throws a `ReferenceError`.
- Where the global exists without `storage`, it throws a `TypeError`. An ordinary page in Google Chrome has
  such a `chrome` global.

## localStorage

Use it for the average web application. The data is [kept across browser
sessions](https://developer.mozilla.org/docs/Web/API/Window/localStorage). The adapter is synchronous.

```js
import { definePersistedState, usePersistedState } from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/local-storage'

const example = definePersistedState('example', storage)

function Counter() {
  const [count, setCount] = usePersistedState(example, 'count', 0)

  return <button onClick={() => setCount(count => count + 1)}>{count}</button>
}
```

Changes made in other tabs of the same origin arrive through the [`storage`
event](https://developer.mozilla.org/docs/Web/API/Window/storage_event). The browser does not fire it in the
page that made the change. The definition passes its own writes to its hooks itself.

`localStorage.clear()` in another tab also arrives. It removes the entries, and every mounted hook on them
resets to its initial value.

## sessionStorage

Use it for state that should last only as long as its tab. The data goes when the tab closes. The adapter is
synchronous, and you use it like the `localStorage` adapter.

```js
import storage from '@plq/use-persisted-state/storages/session-storage'
```

[Each tab has its own `sessionStorage`](https://developer.mozilla.org/docs/Web/API/Window/sessionStorage), so a
change does not reach other tabs. A tab with an opener starts with a copy of the opener page's data. The two
then change separately.

A frame of the same origin inside the same tab shares the data. Its changes arrive through the
[`storage` event](https://developer.mozilla.org/docs/Web/API/Window/storage_event).

## browser.storage

This adapter is only for web extensions, through
[`browser.storage`](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/API/storage). It is
asynchronous, and its import [needs an extension](#the-extension-adapters-need-an-extension).

```js
import { local, sync, managed } from '@plq/use-persisted-state/storages/browser-storage'
```

- Each name is one storage area. The
  [managed area](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/API/storage/managed) is
  read-only for the extension.
- Declare the `"storage"`
  [permission](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/manifest.json/permissions) in
  your `manifest.json` file.

Use it with `useAsyncPersistedState`, as in the [`chrome.storage` example](#chromestorage).

Changes reach the extension's other contexts, such as an options page and the service worker. The adapter
receives them through
[`storage.onChanged`](https://developer.chrome.com/docs/extensions/reference/api/storage#respond_to_storage_updates).

### Chrome before version 148

Chrome provides the `browser` namespace itself from [Chrome
148](https://developer.chrome.com/docs/extensions/develop/concepts/browser-namespace). An extension that
declares a `devtools_page` gets it from Chrome 152. The
[polyfill](https://github.com/mozilla/webextension-polyfill) does nothing there.

For earlier versions, define `browser` with the polyfill, or with the guard from that Chrome guide. The guard
needs [Manifest V3 and Chrome 95](https://developer.chrome.com/docs/extensions/whats-new) or later, because the
adapter needs a storage API that returns promises. The polyfill adds promises to older versions.

```js
// define-browser.js
if (!globalThis.browser) globalThis.browser = chrome
```

Import that module before the adapter, because the adapter reads `browser.storage` as soon as it is imported.

```js
import './define-browser.js'
import { local } from '@plq/use-persisted-state/storages/browser-storage'
```

## chrome.storage

This adapter is only for Chromium-based web extensions, through
[`chrome.storage`](https://developer.chrome.com/docs/extensions/reference/api/storage). It is asynchronous,
and its import [needs an extension](#the-extension-adapters-need-an-extension).

```js
import { definePersistedState, useAsyncPersistedState } from '@plq/use-persisted-state'
import { local } from '@plq/use-persisted-state/storages/chrome-storage'

const example = definePersistedState('example', local)

function Counter() {
  const [count, setCount] = useAsyncPersistedState(example, 'count', 0)

  return <button onClick={() => setCount(count => count + 1).catch(console.error)}>{count}</button>
}
```

- The named exports are `local`, `sync` and `managed`, one per storage area. The managed area is read-only for
  the extension.
- If your extension runs only in Chromium-based browsers, you can use this adapter without the polyfill.
- It needs Manifest V3 and Chrome 95 or later, where `chrome.storage`
  [returns promises](https://developer.chrome.com/docs/extensions/whats-new). For anything older, use
  [`browser-storage`](#browserstorage) with the polyfill.
- You must declare the `"storage"` permission in the
  [extension manifest](https://developer.chrome.com/docs/extensions/reference/manifest).

Changes reach the extension's other contexts through
[`storage.onChanged`](https://developer.chrome.com/docs/extensions/reference/api/storage#respond_to_storage_updates).
For example, a service worker learns what an options page saved.

## When web storage is not available

The `local-storage` and `session-storage` adapters do not throw on import where the page cannot use the storage.
They become inert: they read back nothing and discard every write. This happens:

- without a `window`, as on a server;
- where the browser denies access to the storage, or has none.

The HTML Standard makes the [storage
getter](https://html.spec.whatwg.org/multipage/webstorage.html#dom-localstorage) throw a `SecurityError` for
an opaque origin, such as that of a sandboxed iframe. It also lets the browser throw one where its policy
forbids storage.

### What hooks do on an inert adapter

- A setter call still reaches the other hooks of its definition, because the definition passes its own writes to them.
- A hook that sets before it listens, such as in a layout effect at mount, loses that value. It resets to its
  initial value when it [begins to listen](hooks.md#when-a-hook-listens-for-changes).
- A later `clearPersistedState` call resets the hooks that a set reached. A hook whose reset threw is the
  exception: see [Clearing](hooks.md#clearing).

### On a server

This library targets browsers. Where `window` is undefined, the web adapters are inert, so a hook keeps its
initial value. Node's own `localStorage` and `sessionStorage` stay unused.

Do not define a `window` on the server. A `window` that points at the global object brings back Node's
`sessionStorage`. It also brings back `localStorage` when Node runs with `--localstorage-file`.

`usePersistedState` reads storage during render. So the first render in the browser can differ from the HTML of
the server. The [README on server-side rendering](../README.md#server-side-rendering) shows what to do.

## Calling an adapter directly

An adapter has the methods of the [storage API](storage-api.md#methods), so you can call them yourself. Values
are strings.

```js
import storage from '@plq/use-persisted-state/storages/local-storage'

storage.set({ 'persisted_state_hook:example': '{"count":5}' }) // mounted hooks now show 5
storage.get('persisted_state_hook:example') // { 'persisted_state_hook:example': '{"count":5}' }
storage.remove('persisted_state_hook:example') // mounted hooks reset
```

### When one of several keys fails

This concerns a direct `set` or `remove` with several keys on a web storage adapter. Listeners still learn of
the keys that were changed, even when a later key fails. The call then throws the failure.

If that notification throws too, the call throws an `AggregateError`. It holds the write or removal error
first, then the notification error. The second is itself an `AggregateError` when several listeners threw.

## Import paths

Prefer `@plq/use-persisted-state/storages/<adapter>`. The longer `@plq/use-persisted-state/lib/storages/…`
paths that earlier versions documented still work.

One difference concerns ES module code that imports a web storage adapter by its `lib` path. It receives the
CommonJS exports object rather than the adapter, so it needs an extra `.default`.
