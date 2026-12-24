# How values are stored

This page shows what the library writes to storage, which values change on the way, and what happens to data
it cannot read. To install the package and start, see the [README](../README.md).

## One entry per definition

A definition is what `definePersistedState(name, storage)` returns. It keeps all its keys in one string in
storage, the entry. The entry is named `persisted_state_hook:<name>` and holds a JSON object with one property
per key:

```
persisted_state_hook:example → {"count":0}
```

Each set replaces the whole entry and keeps the other keys in it. The format has not changed since version 1,
so a new version reads what an old one wrote.

Stored data is not encrypted, so do not store secrets there: see the [security policy](../SECURITY.md). The
library itself sends nothing anywhere: see the [privacy statement](../PRIVACY.md).

## Values JSON cannot carry

The library stores values with `JSON.stringify`, and a few values do not survive it. The hooks show the value
you set until the page reloads or the stored data of the key changes. After a reload, they show what JSON
kept:

| You set | After a reload |
| --- | --- |
| `undefined`, a function | the initial value, because JSON leaves the key out |
| `NaN`, `Infinity`, `-Infinity` | `null` |
| a `Date` | a string |
| a `Map`, a `Set` | an empty object |

Use `null` to store "no value". Store a date as an ISO string, and a map or a set as an array.

A value that `JSON.stringify` refuses, such as an object that contains itself, makes the setter throw or
reject. Nothing is stored then.

## An entry the library cannot read

The library cannot read an entry that is not valid JSON, or that is something other than an object. Another
library under the same name, or a write cut short, can cause this. The library never replaces such an entry.

- The hooks show their initial values, and the problem is logged with `console.error`.
- A setter throws or rejects.

To start over, remove the entry with `clearPersistedState(definition)`. Setting values then works again.

Extension storage can hold values that are not strings. The bundled extension adapters treat such a value as
absent, so the next set **replaces it**. Do not keep your own data under a `persisted_state_hook:` name.

## Existing keys and changed shapes

### The hook does not read your old keys

A hook reads only the entry of its definition. A key that your app wrote before, such as `theme` in
`localStorage`, is ignored. To take it over, read the old key in a function that you pass as the initial value:

```js
import storage from '@plq/use-persisted-state/storages/local-storage'

const settings = definePersistedState('settings', storage)
const oldTheme = () => storage.get('theme').theme ?? 'light'

function useTheme() {
  return usePersistedState(settings, 'theme', oldTheme)
}
```

Once the entry holds `theme`, the hook shows the stored value. The adapter's `get` finds nothing on a server
and where the browser denies access, while a direct `localStorage.getItem` can throw there.

- Keep the old key. Nothing is copied into the entry until the first set.
- Clearing brings the old value back. To get the default instead, remove the old key and set the default.
- `get` returns strings. If your app stored JSON, parse it in the function.
- On a server page, the browser hydrates with the function's result, which can differ from the server's HTML.

### The hook returns the old shape after a release

The library keeps no version of stored state. After a release that changes the shape of a value, the hook
returns what the old release stored. A TypeScript type argument does not check it.

Use a new key name for the new shape:

```js
// The old release stored a string under 'tags'. This one needs an array.
function useTags() {
  return usePersistedState(settings, 'tags.v2', [])
}
```

The hook starts on its initial value. The old key stays in the entry until you
[clear](hooks.md#clearing) the definition.
