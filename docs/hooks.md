# How the hooks behave

This page is the reference for `usePersistedState`, `useAsyncPersistedState` and `clearPersistedState`. To
install the package and write a first component, start with the [README](../README.md).

## Words used on this page

- **Storage**: the object that reads and writes the data, such as a bundled adapter for `localStorage`.
- **Definition**: what `definePersistedState(name, storage)` returns. You pass it to the hooks.
- **Key**: the string that names one value of a definition.
- **Entry**: the one string in storage that holds all keys of a definition. Its name is
  `persisted_state_hook:<name>`.
- **Setter**: the function a hook returns to change its value. One call of it is a **set**.
- **Updater**: a function `previous => next` that you pass to a setter in place of a plain value.

## Two hooks for two kinds of storage

```ts
const [value, setValue] = usePersistedState(definition, key, initialValue)
const [value, setValue, { isLoading }] = useAsyncPersistedState(asyncDefinition, key, initialValue)
```

Use `usePersistedState` with a synchronous storage, such as `local-storage` and `session-storage`. Use
`useAsyncPersistedState` with an asynchronous one, such as `browser-storage` and `chrome-storage`. A hook
given a definition of the other kind throws a `TypeError` that names the right hook. TypeScript rejects the
call too.

All hooks with the same storage object, name and key show one value. It does not matter which component they
are in, or whether they use one definition or two. While nothing is stored, each hook shows its own initial
value, so pass the same one everywhere.

## Initial value

`initialValue` is a value or a function that returns it. A hook shows it while storage holds nothing for the
key. A stored `null` is a value.

The hook takes `initialValue` when it starts on a key and ignores a later one, as `useState` does. After a
[clear](#clearing), it shows that first value again.

- The synchronous hook shows the stored value from the first render.
- The asynchronous hook shows `initialValue` until the stored value has [loaded](#loading).

## Setting a value

A setter takes a plain value or an updater. Every hook on the key shows the new value at once.

```jsx
setCount(5) // usePersistedState: has written the value when it returns
setCount(count => count + 1)

await setAsyncCount(5) // useAsyncPersistedState: resolves once the write has succeeded
setAsyncCount(count => count + 1).catch(console.error)
```

The synchronous setter returns nothing. The asynchronous setter returns a promise. Await that promise, or
give it a `catch`.

- **The setter stays the same function** while the storage, the name and the key stay the same.
- **The value stays the object you set** until storage holds other data for the key. A `Date` stays a `Date`
  until the page reloads, and is a string afterwards. See [values JSON cannot
  carry](storage-format.md#values-json-cannot-carry).
- **Do not change a value in place.** Other hooks hold the same object. Set a new one instead.

### Where an updater starts

An updater starts from the latest value: what storage holds, with your earlier sets of the key applied. So
several updaters in one handler add up:

```jsx
setCount(count => count + 1)
setCount(count => count + 1) // starts from the result of the first
```

This also holds for a hook that has unmounted, and for a change that the storage did not report. When storage
holds nothing for the key, the updater starts from the hook's initial value.

Keep updaters pure. The asynchronous hook can call one more than once: to show its result, and again when the
value it starts from has changed.

## Loading

This section concerns `useAsyncPersistedState`. `isLoading` is `true` until the first read of the entry has
ended:

```jsx
const [theme, setTheme, { isLoading }] = useAsyncPersistedState(settings, 'theme', 'light')

if (isLoading) return <Spinner />
```

A first read that fails also ends the loading, and the hook shows `initialValue`. A later read that fails
changes nothing on the screen. The library logs both errors with `console.error`.

You can set a value while the hook loads:

- **A plain value** shows at once and replaces the stored one.
- **An updater** waits for the stored value. It shows once that value has arrived.

So use an updater when the new value depends on the previous one. Before the load,
`setCount(count + 1)` would compute from the initial value and overwrite the stored one.

Only the first read of a definition counts as loading. When a hook mounts later, it shows the last value that
the page knows, with `isLoading` at `false`. It then reads the entry again and shows what it finds.

## When a set fails

A set fails when the entry cannot be read, parsed or written, when the value cannot be turned into JSON, or
when the updater throws. The synchronous setter then throws, and the asynchronous setter rejects. The hooks
show what storage holds. If the library cannot read it then, they keep the last known value.

```jsx
const handleSave = () => {
  try {
    setDraft(text)
  } catch (error) {
    // For example, a QuotaExceededError
    setMessage('Your draft was not saved')
  }
}
```

An asynchronous set shows its value until the failure is known. Sets that you made after it still run.

A setter also throws what your own listener on `local-storage` or `session-storage` throws. The write has
succeeded then, and the hooks show the new value. See [errors of
listeners](storage-api.md#errors-of-listeners).

## Changes made elsewhere

A hook follows each change that its storage reports through `onChanged`, such as one from another browser tab
or another part of an extension. A removal brings back the initial value.

The browser does not report a direct `localStorage.setItem` in the same page. The hooks show such a change
after the next set, the next report, or when another hook mounts. The change is not lost: the next set starts
from it.

Two pages can write one entry at the same moment. The later write then replaces the whole entry, because web
storage and extension storage have no lock. While a hook of the definition is mounted, an asynchronous set
reads the entry again when a change is reported during its read, at most five times in all. A change that is
reported after the last read can still be lost.

## Changing the key or the definition

When `key` changes, the hook shows the value of the new key in the same render. The same holds when the
definition changes, but an asynchronous hook first loads a definition that the page has not read yet. The
initial value is the one given with the new key.

A setter belongs to the key it was returned for. If you keep it while the hook moves to another key, it still
writes the old key:

```jsx
function Note({ id }) {
  const [text, setText] = usePersistedState(notes, id, '')
  const handleImport = async () => {
    // Writes the note that was open at the click, even if `id` has changed since.
    setText(await fetchNote(id))
  }

  return <button onClick={handleImport}>Import ({text.length})</button>
}
```

## Clearing

`clearPersistedState(definition)` removes the whole entry, so every key of the definition is gone. Its hooks
show their initial values.

```js
clearPersistedState(definition) // synchronous storage: returns nothing
await clearPersistedState(asyncDefinition) // asynchronous storage: returns a promise
```

On an asynchronous storage, the removal waits for the sets made before it. When the removal fails, the call
throws or rejects, and the hooks keep their values.

## Rendering on a server

A server renders the initial value. The browser hydrates the page with the initial value too, and then
shows the stored value. React reports no mismatch, as long as `initialValue` is the same on both sides.
`isLoading` is `true` on the server and while the page hydrates.

You need no wrapper that waits for hydration, and no `next/dynamic`. The HTML from the server still shows the
initial value until your JavaScript runs. If a flash of the wrong value matters, as with a dark theme, set the
theme in an inline script before the page renders.

## Transitions, renders and Activity

**Transitions.** The hooks keep their state outside React, and React [does not hold back an update of
such state](https://react.dev/reference/react/useSyncExternalStore#caveats). A set inside `startTransition` shows
at once. If the next screen suspends, React shows the Suspense fallback instead of the previous screen. Keep
a value in `useState` when a transition has to hold it back.

**A set while rendering.** A component can correct its own value while it renders. React can first commit the
old value, and it warns in development when a mounted component does this. Correct the value in the handler
that sets it, or in an effect.

**Activity.** A hook that `<Activity>` hides stops listening to storage. When it is shown again, it shows the
latest value.

## Create the storage once

Create the storage object once, outside your components. Hooks share their value through that object. With a
new storage object on every render, an asynchronous hook never stops loading.

Two definitions with the same storage object and name share one state, so you can create a definition
anywhere. Still create it only once, because `definePersistedState` calls the storage's `get` each time, unless
`get` is declared `async`.

On a server, do not make a name for each user. The library keeps the state of every name as long as its
storage object lives, so such names would use more and more memory.

## Types

Pass the type of the state when `initialValue` does not show it all:

```tsx
const [user, setUser] = usePersistedState<User | null>(session, 'user', null)
```

These types are exported from `@plq/use-persisted-state`:

| Type | What it describes |
| --- | --- |
| `Storage`, `AsyncStorage` | the two kinds of storage |
| `StorageChange`, `StorageChangeListener`, `StorageChangeEvent` | the `onChanged` event of a storage |
| `PersistedStateDefinition`, `AsyncPersistedStateDefinition` | what `definePersistedState` returns |
| `UsePersistedState<T>`, `UseAsyncPersistedState<T>` | what the hooks return |
