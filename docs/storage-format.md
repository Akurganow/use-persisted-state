# How values are stored

This page shows what the library writes to storage, and what hooks do when that data changes or cannot be read.
To install the package and start, see the [README](../README.md).

## One entry per definition

A definition is what `definePersistedState(name, storage)` returns. A key is the second argument of a hook.
Each definition keeps all its keys in one string in storage, called the entry.

The entry is named `persisted_state_hook:<name>`. It holds a JSON object with one property per key:

```
persisted_state_hook:example → {"count":0}
```

The library gives storage only strings, and each write replaces the whole entry.

Stored data is not encrypted, so do not store secrets or sensitive data there: see the
[security policy](../SECURITY.md). The library itself sends nothing anywhere: see the
[privacy statement](../PRIVACY.md).

## Changes from other writers

Another writer is anything except this definition that changes the entry: another tab, a second definition of
the same name, or your own code. Hooks learn of such a change when the storage reports it.

The browser does not report a direct `localStorage.setItem` made in the same page. The hooks miss it, and the
next updater starts from the old value and overwrites it. So write through a setter:

```js
// The hook shows 5 and does not see the 100.
localStorage.setItem('persisted_state_hook:example', '{"count":100}')
setCount(count => count + 1) // stores 6
```

The [storage API contract notes](storage-api.md#contract-notes) explain how the bundled adapters handle reports.

A `usePersistedState` hook also reads the entry again when it starts to listen. See
[When a hook listens for changes](hooks.md#when-a-hook-listens-for-changes).

### Removals

A reported change with an absent or `null` `newValue` means that the entry was removed. Every hook on that
entry then resets to the initial value from its latest render, whatever `oldValue` holds.

### Asynchronous storage

One definition runs its own writes and removals one at a time. A failed one rejects for its caller, and those
queued behind it still run. Separate definitions and writers outside the library are not coordinated.

A report can arrive after newer writes have succeeded. Extension storage reports each write on its own
schedule, possibly after the write's promise has settled.

So the definition checks each change that another writer reports. It reads the entry once for all its hooks,
after its pending writes. A reported removal resets the hooks before that.

The hooks take what the entry holds by then. They apply their pending sets to it again. A pending set is a
setter call whose write has not finished.

The definition's own writes need no check, because it passes each one to its hooks before a newer one can
succeed. So a hook does not go back to a value that a newer write replaced, with one exception.

The exception concerns a hook that is loading, which means reading its first value. If storage answers that
read before the read of an older check, the hook can show the older value. An updater, a function that
you pass to the setter, can start from it until the newer change is checked.

## Objects read from storage

A write replaces the whole entry. Still, a hook keeps its value, as the same object, when all of this is true:

- the value came from storage;
- the change left the stored value of the hook's key as it was.

An effect or memo that depends on that value therefore does not run again.

A hook takes the value decoded from storage in these cases:

- the stored value of its own key changed;
- the hook set a value itself, even an equal one, and the write succeeded;
- a removal was reported, and the entry then holds a value, even the same one.

The definition passes each of its own writes to its hooks, whether or not the storage reports it. So a hook
that sets an object shows that object only until the write succeeds. Then it shows a decoded copy.

Hooks of one definition share the objects that they read until the entry changes. Another hook on the same key
receives the same object, and so does a hook that mounts later.

Never change in place a value that a hook returns, or an updater's argument. 

```js
// Wrong: this changes the array that other hooks also hold
todos.push(todo)
// Right: build a new array
setTodos(todos => [...todos, todo])
```

## Values JSON cannot carry

The library stores values with `JSON.stringify`, and a few values do not survive it. No adapter can repair
this. Once a value is written, nothing in storage tells your `null` apart from a `null` that JSON produced.

### `undefined`

Setting `undefined` leaves the key out of the entry, and the other keys stay.

- The hook that set it keeps `undefined`.
- Other mounted hooks on that key keep the value that they had.
- A hook that mounts later uses its initial value.
- A reported removal or clear still resets the hook that set it, even one made in another tab before the set.

Use `null` when you need to store "no value".

### `NaN`, `Infinity` and `-Infinity`

These are written as `null`. Every hook of the definition on that key then gets `null`, also the one that set
the value. The storage does not have to report the write for this. After a reload, hooks read `null` too.

```js
const [ratio, setRatio] = usePersistedState(definition, 'ratio', 0)

setRatio(0 / 0) // ratio is now null, not NaN
```

### Functions

JSON leaves the key out, as it does for `undefined`, and the other keys stay. Under the key `toJSON`, the
library leaves the function out itself. Otherwise `JSON.stringify` would call it and store its result in place
of the whole entry.

### Dates, maps and sets

A `Date` comes back as a string. A `Map` or a `Set` comes back as an empty object. Store an ISO string or an
array instead.

## An entry the library cannot read

The library cannot read an entry that does not parse, the empty string included, or that parses to something
other than an object. Another library under the same name, or a write cut short, can cause this.

A write replaces the whole entry, so there is nothing safe to store. The library never rebuilds such an entry,
and leaves all of it as it is.

- On its first read, a hook logs the problem with `console.error` and mounts on its initial value.
- A setter writes nothing and rolls back, as after [any failed write](hooks.md#when-a-write-fails).
- The setter throws on a synchronous storage and rejects on an asynchronous one. The write failure itself is
  not logged, so handle it.

```js
try {
  setCount(count => count + 1)
} catch (error) {
  console.error(error)
}
```

To start over, remove the entry. Writing then works again.

```js
clearPersistedState(definition)
```

### When a mounted hook receives an unreadable entry

A mounted hook keeps its value and logs the entry with `console.error`. An asynchronous definition does not
log it if storage holds a different entry by the time of its check.

One exception concerns `useAsyncPersistedState` while it loads. The load reads the entry again. The hook then
takes its initial value, unless a newer value from storage reached it meanwhile. It applies its pending sets to
that value.

A load also starts when [`<Activity>`](hooks.md#transitions-discarded-renders-and-activity) shows a hidden hook
again.

### Extension storage: values that are not strings

The library can protect only what the storage returns. Web storage holds only strings, so the library sees
whatever is in the entry.

Extension storage holds any JSON value. The bundled extension adapters treat a value that is not a string as
absent. The library then reads the entry as empty, and its next write **replaces that value**.

So do not keep your own data under a `persisted_state_hook:` name in extension storage, whatever its type.

## Existing keys and changed shapes

### The hook does not read your old keys

A hook reads only its definition's entry. A key that your app wrote before, such as `theme` in
`localStorage`, is ignored.

To take it over, read the old key in a function that you pass as the initial value:

```js
import storage from '@plq/use-persisted-state/storages/local-storage'

const settings = definePersistedState('settings', storage)
const oldTheme = () => storage.get('theme').theme ?? 'light'

function useTheme() {
  return usePersistedState(settings, 'theme', oldTheme)
}
```

This function only reads, so it cannot lose data. Once the entry holds `theme`, the hook shows the stored value
and ignores the function's result. The adapter's `get` finds nothing on a server and where the browser denies
access, so the function then returns `'light'`. A direct `localStorage.getItem` can throw there.

- Keep the old key. Nothing is copied into the entry until the first set of the new one.
- `get` returns strings. If your app stored JSON, parse it in the function.
- A removal or `clearPersistedState` brings the old value back. To get the default, remove the old key and set
  the default:

```js
storage.remove('theme')
setTheme('light')
```

### The hook returns the old shape after a release

The library keeps no version of stored state. After a release that changes the shape of a value, the hook
returns what the old release stored. A TypeScript type argument does not check it.

Use a new key name for the new shape:

```js
const settings = definePersistedState('settings', storage)

// The old release stored a string under 'tags'. This one needs an array.
function useTags() {
  return usePersistedState(settings, 'tags.v2', [])
}
```

The hook starts on its initial value, and the old value is not converted. The old key stays in the entry until
you [clear](hooks.md#clearing) the definition.
