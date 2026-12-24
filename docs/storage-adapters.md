# Storage adapters

This page shows which bundled adapter to use, what it needs, and which changes it follows. An adapter is a
storage that connects the library to a backend such as `localStorage`. To install the package and start, see
the [README](../README.md).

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
event](https://developer.mozilla.org/docs/Web/API/Window/storage_event), `localStorage.clear()` included.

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

- Each name is one storage area. The [managed
  area](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/API/storage/managed) is read-only for
  the extension.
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
- It needs Manifest V3 and Chrome 95 or later, where `chrome.storage` [returns
  promises](https://developer.chrome.com/docs/extensions/whats-new). For anything older, use
  [`browser-storage`](#browserstorage) with the polyfill.
- You must declare the `"storage"` permission in the [extension
  manifest](https://developer.chrome.com/docs/extensions/reference/manifest).

In the `sync` area, [Chrome
limits](https://developer.chrome.com/docs/extensions/reference/api/storage#property-sync) one item to 8 KB,
and an extension to 120 writes a minute. A definition is one item, so all its keys share the 8 KB, and each
set is one write.

In the `managed` area, a setter rejects. A hook shows a value only when the administrator's policy holds an
entry in the library's format under `persisted_state_hook:<name>`.

Changes reach the extension's other contexts through
[`storage.onChanged`](https://developer.chrome.com/docs/extensions/reference/api/storage#respond_to_storage_updates).
For example, a service worker learns what an options page saved.

## When web storage is not available

Importing `local-storage` or `session-storage` never throws.

- **In a browser that denies the storage or has none**, the adapter keeps values in memory. The hooks work,
  and the values are gone after a reload. The browser can deny it in a sandboxed iframe or where the user
  blocks site data.
- **Without a `window`, as on a server**, the adapter reads nothing and discards every write. The same holds
  for a `window` that has neither the storage nor a `document`. Node's own `localStorage` and
  `sessionStorage` stay unused. An app that renders there, such as a terminal app, needs [its own
  storage](storage-api.md).
- **Where a package adds the storage to `window`**, as some do for React Native, the adapter uses it.

Do not point `window` at the global object on a server. The adapter would then use Node's `sessionStorage`,
which all requests share.

## Calling an adapter directly

An adapter has the methods of the [storage API](storage-api.md#methods), so you can call them yourself. Values
are strings.

```js
import storage from '@plq/use-persisted-state/storages/local-storage'

storage.set({ 'persisted_state_hook:example': '{"count":5}' }) // mounted hooks now show 5
storage.get('persisted_state_hook:example') // { 'persisted_state_hook:example': '{"count":5}' }
storage.remove('persisted_state_hook:example') // mounted hooks reset
```

The adapters report your write to the hooks. With several keys in one call, the keys that were changed before
a failure are still reported.

## Import paths

Import from `@plq/use-persisted-state/storages/<adapter>`. The longer
`@plq/use-persisted-state/lib/storages/<adapter>` paths that earlier versions documented still work.

ES module code that imports `local-storage` or `session-storage` by its `lib` path gets the CommonJS exports
object, so it needs an extra `.default`.
