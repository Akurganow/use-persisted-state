# How the hooks behave

This page is the detailed reference for `usePersistedState`, `useAsyncPersistedState` and
`clearPersistedState`, for readers who need more than the README. To install the package and write a first
component, start with the [README](../README.md).

## Words used on this page

- **Storage**: the object that reads and writes the data. An **adapter** is a storage that connects the
  library to a backend such as `localStorage`.
- **Definition**: what `definePersistedState(name, storage)` returns. It ties a name to a storage, and you
  pass it to the hooks.
- **Key**: the string that names one value of a definition.
- **Entry**: the one string in storage that holds all keys of a definition. Its name is
  `persisted_state_hook:<name>`.
- **Setter**: the function a hook returns to change its value. One call of it is a **set**.
- **Updater**: a function `prev => next` that you pass to a setter in place of a plain value.
- **Listens**: a hook listens while it receives the changes made to its key elsewhere.
- **Report**: the message a storage sends through its `onChanged` event when an entry has changed.
- **Load**: the first read of an asynchronous hook. The hook also loads each time it starts to listen again.
- **Check**: the read that an asynchronous definition makes after a report from another writer. Its hooks take
  what that read finds.
- **Pending set**: a set of an asynchronous hook whose write has not yet succeeded or failed.
- **Confirmed value**: the last value that an asynchronous hook knows storage to hold.

## Two hooks for two kinds of storage

```ts
const [state, setState] = usePersistedState(definition, key, initialValue)
const [asyncState, setAsyncState] = useAsyncPersistedState(asyncDefinition, key, initialValue)
```

Use `usePersistedState` with a synchronous storage, such as the bundled `local-storage` and `session-storage`
adapters. Use `useAsyncPersistedState` with an asynchronous one, such as `browser-storage` and
`chrome-storage`. This page calls them the synchronous hook and the asynchronous hook.

A hook given a definition of the other kind throws a `TypeError` that names the right hook. TypeScript rejects
the call too.

Both work like `useState`: they return the current state and a setter. In addition, they write every set to
storage. A change made to the stored value elsewhere updates the state when the storage reports it.

## Initial value

`initialValue` is a value or a function that returns it. A hook shows it when storage holds nothing for the
key.

- The synchronous hook shows the stored value from the first render, or `initialValue` when nothing is stored.
- The asynchronous hook always shows `initialValue` first. See [loading](#useasyncpersistedstate-loading).

An `initialValue` function runs when the hook starts on a key, and again when a removal resets the key. The
hooks differ when an updater needs the initial value:

- The synchronous hook calls the function again when an updater finds nothing stored.
- The asynchronous hook calls nothing again. Its load and its updaters reuse the value from the start.

## Setting a value

A setter accepts a plain value or an updater. The hook shows the new value at once and writes it to storage.

```jsx
setCount(5) // usePersistedState: writes before it returns
setCount(count => count + 1)

await setAsyncCount(5) // useAsyncPersistedState: resolves once the write has succeeded
setAsyncCount(count => count + 1).catch(console.error)
```

The synchronous setter returns `void`. The asynchronous setter returns a `Promise<void>`. **Await that
promise, or give it a `catch`**: a rejected promise that nobody handles ends the process on Node.

One set is not shown at once: an updater given to an asynchronous hook that [has no value
yet](#an-updater-given-before-the-hook-has-a-value).

What can be stored follows `JSON.stringify`. It may omit or transform the parts of a value that it does not
support. A value that makes it throw is not stored. See [values JSON cannot
carry](storage-format.md#values-json-cannot-carry).

After the write, the hook shows a copy decoded from storage, not the object you passed. A value that JSON
omits, such as `undefined`, stays as you set it. See [objects read from
storage](storage-format.md#objects-read-from-storage).

## When a write fails

When a write fails, the synchronous setter throws and the asynchronous setter rejects. The hook stops showing
the value that was not stored.

```jsx
const handleSave = () => {
  try {
    setDraft(text)
  } catch (error) {
    // For example, QuotaExceededError. `draft` is back to its value before the set.
    setMessage('Your draft was not saved')
  }
}
```

A set fails when the library cannot read, parse, serialize or write the entry. A parsing or serialization
failure leaves the stored entry unchanged.

**The synchronous hook** goes back to the value it held before the set. If a newer value has reached the hook
since the set, the hook keeps the newer value.

**The asynchronous hook** drops the failed set. It shows its confirmed value with the other pending sets
applied to it, and the setter rejects with the write error:

- The hook does not read storage again. A change that storage did not report stays unseen until the next load
  or report.
- A load that has already started still applies when it ends.

After a failed set, a later updater starts where the rules for [synchronous
updaters](#usepersistedstate-updaters) and [asynchronous updaters](#useasyncpersistedstate-updaters) say. If
the asynchronous hook still has no value for its key, the updater waits for one.

### Errors from change listeners

This part concerns you only if you add your own listeners to a bundled web storage adapter. A setter then also
throws what a listener throws, after every listener has run. The write itself has succeeded. A hook that
listens keeps the new value.

- Several listener errors arrive as one `AggregateError`.
- A setter called inside a listener of the same storage throws none of the listener errors. The call that
  started the delivery throws them, such as the outer setter or another document's `storage` event.

The storage API page describes [the order of changes](storage-api.md#deliver-changes-in-write-order) and
[the limit of 100](storage-api.md#what-stops-a-listener-that-writes-on-every-change) on writes made inside a
listener.

## When a hook listens for changes

A mounted, visible hook listens to its key. It then shows what other hooks of the definition set, and what
storage reports from other writers, such as another tab.

A hook starts to listen after React commits it, once its effects (`useEffect`, not `useLayoutEffect`) have run
for the key. It stops in these cases:

- it unmounts;
- `<Activity>` hides it. A hook that is hidden, or mounted hidden, listens once `<Activity>` shows it;
- it moves to another key, or gets a definition of another storage or name. It then listens to the new key;
- for a moment, when the subscription of a synchronous hook moves. This happens mostly with [definitions
  created during render](#a-definition-created-by-a-parent-during-render).

A hook that does not listen misses the values that other hooks and other writers store. It catches up when it
starts to listen: the synchronous hook reads the entry again, and the asynchronous hook loads again. An
updater given in between follows the rule for [synchronous updaters](#usepersistedstate-updaters) or
[asynchronous updaters](#where-the-write-starts).

### How the synchronous hook catches up

The synchronous hook reads its value during the first render. After the commit it reads the entry a second time
and starts to listen. The second read finds any change made in between, such as a write from a sibling
component's mount effect.

The second read also covers a value that the hook's own setter set in between, such as in a mount effect:

- If the write succeeded, the hook shows a copy decoded from storage, not the object passed to the setter.
- If the write failed, the hook shows the value it held before the set.

The hook reads the entry in the same way each time it starts to listen again. When the stored value is missing
by then, the result depends on what is missing:

- The entry is gone: a hook that shows a stored value or a set value resets to its initial value.
- The entry exists but lacks the key: the hook resets only if storage held the value it shows. A set
  `undefined` therefore stays, because JSON never stored it.

## Changing the key or the definition

When `key` changes, the hook moves to the new key in the same render:

- The synchronous hook shows the new key's stored value, or `initialValue` when nothing is stored.
- The asynchronous hook shows the new `initialValue` until the new key's value has loaded.

A definition of another storage or another name has the same effect as a new key.

A setter belongs to the key it was returned for. If you keep it while the hook moves to another key, it still
writes the old key. The hook does not show that value.

```jsx
function Note({ id }) {
  const [text, setText] = usePersistedState(notes, id, '')
  const handleImport = async () => {
    const imported = await fetchNote(id)
    // Writes the note that was open at the click, even if `id` has changed since.
    setText(imported)
  }

  return <button onClick={handleImport}>Import ({text.length})</button>
}
```

An updater passed to such a setter starts from what storage holds for the old key. When storage holds nothing,
it starts from the `initialValue` given with the old key. On an asynchronous storage, it first waits until the
definition's earlier writes have ended.

## `usePersistedState` updaters

While the hook listens, an updater starts from the newest value of the key. That is the last value set through
any hook of the definition, or reported to this hook by storage. Several updaters in one handler therefore add
up:

```jsx
const handleAddTwo = () => {
  setCount(count => count + 1)
  setCount(count => count + 1) // starts from the result of the first
}
```

The newest value can run ahead of the screen while a transition holds an update back.

An updater given to a hook that does not listen starts from what storage holds. When storage holds nothing, it
starts from the `initialValue` given with that key. The next section gives the one exception.

### During a render or a layout effect

This concerns you only if you pass an updater to a setter while rendering, in `useLayoutEffect` or in an
effect of a child component. The hook has rendered the key but does not listen to it yet.

From such a render until the first microtask after it, an updater starts from the value the hook holds. That
is the value read in that render, or a value set through this hook since. The updater misses a value that
anything else has stored since that render.

- An updater given while rendering always starts this way.
- An updater given in one of these effects starts this way when React runs the effect in the same task as the
  render. When React runs it in a later task, as it can in a transition, the updater starts from what storage
  holds.

One of these events can come after that render. An updater given in an effect then also starts from what
storage holds, unless this hook has made a successful set since the event:

- Another hook of the same definition set the key.
- `clearPersistedState` was called for the definition.
- The storage threw while it stored an earlier set of the key.

### From a change listener

This concerns you only if you pass an updater from a listener that you added to the storage or to `window`.

- On a bundled adapter, the hooks receive a change before your listeners do. The updater starts from that
  change or a newer one.
- A listener on a custom adapter, or a `storage` handler on `window`, can run before the hook receives the
  change. The updater then starts from the value before the change, so pass the new value itself.

## `useAsyncPersistedState` loading

The hook has no loading flag. It shows `initialValue` until the stored value arrives, and what it returns does
not tell you whether the value has arrived. A component therefore cannot tell "still loading" from "nothing
stored". A set made in the meantime is safe only as an updater:

- **A plain value wins over the stored value**, which is lost.
- **An updater waits for the stored value** and starts from it.

```jsx
function Counter() {
  // Storage holds 7. Until it arrives, `count` is 0.
  const [count, setCount] = useAsyncPersistedState(example, 'count', 0)

  return (
    <>
      <output>{count}</output>
      {/* A click before the 7 arrives stores 1. The 7 is lost. */}
      <button onClick={() => setCount(1).catch(console.error)}>Set to 1</button>
      {/* A click before the 7 arrives stores 8. */}
      <button onClick={() => setCount(count => count + 1).catch(console.error)}>Add 1</button>
    </>
  )
}
```

For the same reason, never compute the next value from the state on the screen: before the load,
`setCount(count + 1)` also stores 1.

The load waits for the writes that the definition has already started. A value set before the load, even in
the same commit, is therefore part of what the load reads.

The hook loads again each time it starts to listen, such as when `<Activity>` shows it.

## `useAsyncPersistedState` updaters

Most components need three rules:

- An updater shows its result at once, on top of the value the hook shows.
- Before the first load ends, an updater waits for a value and then shows.
- An updater must be pure, because the hook can call it more than once.

The rest of this section gives the exact behaviour.

### What the hook shows

The hook shows its confirmed value with the pending sets applied to it in call order. A set is pending from
the call until its write succeeds or fails. When the hook confirms a new value, it applies the pending sets to
that value. A set made while a load or a check is under way is therefore kept.

These events confirm a value:

- The load ends. It also finds the writes that succeeded while the hook did not listen.
- A write through this hook succeeds. The hook shows it even if it does not listen yet or `<Activity>` hides
  it.
- A write through another hook of the definition succeeds while this hook listens.
- The check of a report ends.

A change in storage that nobody reported is confirmed only when a load or the check of another report finds
it.

### An updater given before the hook has a value

The hook has no value for its key at mount, after a key change, and after it gets a definition of another
storage or name. An updater given then is not shown until the hook has a value.

- The hook gets a value from the load, from a plain value set through it, or from a write that succeeds.
- Sets made while an updater waits apply in call order.
- A failed set that was made before the hook had a value leaves the hook without one.

If the write of a waiting updater fails, its promise rejects. An updater that was already shown, for example
because the load ended first, leaves the screen. An updater whose write fails before the hook has a value, for
example because storage cannot be read, is never shown.

### Where the write starts

A definition of an asynchronous storage runs its writes one at a time, in the order of the calls. When the
turn of an updater's write comes, the write starts from the confirmed value if all three conditions hold at
that turn:

- The hook listens.
- The hook has confirmed a value since it last started to listen.
- The hook has not moved to another key, or to a definition of another storage or name, since the updater was
  given.

Otherwise the confirmed value may be older than storage. The write then starts from what storage holds, or
from `initialValue` when storage holds nothing. This includes a write whose turn comes before the hook has a
value.

Sets made earlier through this hook that are still pending are applied to the confirmed value first.

Until the load ends, the second condition is stricter for a value confirmed before the load began to read.
Such a value counts only if storage still holds it. A value that JSON omits, such as `undefined`, counts only
if storage still lacks the key.

A set made during a render or in a layout effect can take its turn before the hook listens. This applies to a
mount, a key change and a hook that `<Activity>` shows again. An updater's write then starts from what storage
holds. A plain value gives the hook a value at once, but confirms none until its write succeeds.

### When another writer changes the entry

A write queued after a report waits until the definition has checked that report. The updater therefore starts
from what the check found.

The rest concerns you only if you pass an updater from a listener that you added to the storage:

- On a bundled adapter, the hooks receive a change before your listeners do. The updater starts from what the
  check found.
- On a custom adapter, your listener can run first. The updater still starts from what storage holds if the
  adapter delivers the change to the hook before the updater's write takes its turn.
- In that second case, the hook may first show the updater on the value before the change, then on the value
  found. The read made by the write serves as the check, and the hook confirms the value it finds.
- A custom adapter can deliver the change to the hook in a later task, after the write has run. The write then
  starts from the value before the change.

### How often an updater runs

Updaters must be pure, as React asks of `useState` updaters. The hook calls an updater at these times:

- when it first shows the updater;
- each time it applies the pending sets again before the write takes its turn, if it has a value to apply them
  to. It does so when it confirms a value and when a set fails, and calls each updater at most once each time;
- once when the write takes its turn, unless reading storage fails first.

The calls add up when you give many updaters at once. For example, 100 updaters given together to a hook that
has loaded take 5,150 calls in all.

## Clearing

`clearPersistedState(definition)` removes the whole entry, so every key of the definition is gone. Hooks that
use the definition go back to their initial values.

```js
clearPersistedState(definition) // synchronous storage: returns nothing
await clearPersistedState(asyncDefinition) // asynchronous storage: returns a promise
```

On an asynchronous storage, the removal waits for the writes queued before it.

The hooks reset even on a storage that does not report its own removals. On an adapter that [cannot use web
storage](storage-adapters.md#when-web-storage-is-not-available), the hooks that a set reached reset too.

When there is no entry, nothing resets, unless a value reaches the hooks before the removal succeeds. A
storage that reports its own removals reports none for an absent entry either.

### When clearing fails

The synchronous call throws and the asynchronous promise rejects when the removal fails. The same holds for
the read before it: the call reads the entry first, unless the last change the definition passed to its hooks
was a value. If that read fails, nothing is removed.

A synchronous definition can wrap a storage that turns out to be asynchronous. The call then throws a
`TypeError`:

- when `get` returns a promise, before anything is removed;
- when `remove` returns a promise, after the removal has been issued.

### When an `initialValue` function throws during the reset

The removal has already succeeded by then. The hook keeps the value it showed, until the next value reaches
it. Another `clearPersistedState` call does not reset it while the entry is absent, because the definition has
already passed the removal to its hooks.

The call throws the error, or its promise rejects with it, in two cases: the definition delivers the removal
itself, or the storage rethrows its listeners' errors. The bundled web storage adapters rethrow them.

[Which errors reach the caller](storage-api.md#which-errors-reach-the-caller) says how several errors are
combined.

## Keep definitions and storages stable

Create each definition once, at module scope, and create the storage object once too. `definePersistedState`
is a plain function, not a hook.

```jsx
const settings = definePersistedState('settings', storage)

export function ThemePicker() {
  const [theme, setTheme] = usePersistedState(settings, 'theme', 'light')

  return <button onClick={() => setTheme('dark')}>{theme}</button>
}
```

A **storage object** created on every render makes either hook throw "Maximum update depth exceeded" on its
next render, or at mount under StrictMode. The hook of a [deprecated
factory](migrating-to-v3.md#deprecated-factories) throws the same error when the factory gets such a storage
during render.

A **definition** created on every render has these effects:

- On an asynchronous storage, each render starts its own queue of writes. Writes from different renders can
  overlap and drop each other's keys. The setter also changes on every render.
- On a storage that does not report its own writes, components that each create the definition miss each
  other's writes and clears.
- On such a storage, asynchronous hooks that mount in different renders miss each other's writes and clears
  even when they share the definition. They also miss a clear through the definition of a later render.
- `definePersistedState` calls the storage's `get` on every render, unless `get` is declared `async`.

### Two definitions with the same name

On an asynchronous storage, two definitions with the same name are not coordinated. Each has its own queue of
writes, so their writes can overlap and drop each other's keys.

On a synchronous storage, two such definitions work only if the storage reports its own writes, as the bundled
web storage adapters do. Otherwise the hooks of one definition miss the writes of the other and can overwrite
them. Create one definition per name and import it where you need it.

### A definition created by a parent during render

A synchronous hook keeps its subscription and its setter when its own component creates the definition on
every render with the same storage and name.

When a parent creates the definition and passes it to several components, that can fail. A component's
subscription and setter can both change when another component that renders earlier mounts or unmounts. On a
storage that does not report its own writes, this has two effects:

- A set or a clear does not reach every hook if it goes through a setter or a definition from before that
  change.
- An updater given in a layout effect of that change can miss another hook's write.

### How the kind of storage is detected

`definePersistedState` detects once, when you call it, whether the storage is asynchronous. The storage API page
says [how it tells the two kinds apart](storage-api.md#how-does-it-tell-the-two-kinds-apart).

## Transitions, discarded renders and Activity

React can render a component and then discard the result, for example when a transition suspends. That matters
here only if you call a setter while rendering, or keep a setter from such a render.

A set made during a discarded render writes storage, but the hook may not show it. In the synchronous hook:

- A discarded render by itself changes nothing that the hook shows.
- A set made during that render writes storage at once, and the write stays.

### A setter kept from a discarded render

Such a setter still writes storage. What else it does depends on when you call it.

**Before the first microtask after that render**, the setter acts as it does during the render:

- An updater of the synchronous hook starts from what that render read. After a discarded mount, React also
  warns in development that the component has not mounted.
- An updater of the asynchronous hook starts from what storage holds when its write runs. That is so even if
  the render has set a plain value through the setter.

**After that microtask**, the set shows nothing, so React does not warn.

### Hooks hidden by Activity

A hook that `<Activity>` hides keeps its value and stops listening. It catches up when `<Activity>` shows it,
as [When a hook listens for changes](#when-a-hook-listens-for-changes) describes.

## Types

The package ships its own type definitions. Pass the type of the state when `initialValue` does not show it
all:

```tsx
const [user, setUser] = usePersistedState<User | null>(session, 'user', null)
```

These types are exported from the entry point `@plq/use-persisted-state`:

| Type | What it describes |
| --- | --- |
| `Storage`, `AsyncStorage` | the two contracts for a storage |
| `StorageChange`, `StorageChangeListener`, `StorageChangeEvent` | the `onChanged` event that an adapter provides |
| `PersistedStateDefinition` | what `definePersistedState` returns for a `Storage` |
| `AsyncPersistedStateDefinition` | what `definePersistedState` returns for an `AsyncStorage` |
| `UsePersistedState<T>` | what `usePersistedState` returns; the setter returns `void` |
| `UseAsyncPersistedState<T>` | what `useAsyncPersistedState` returns; the setter returns `Promise<void>` |
| `PersistedState` | deprecated: the hook that a synchronous factory returns |

```ts
import type { AsyncStorage, Storage, UsePersistedState } from '@plq/use-persisted-state'
```

The longer path `@plq/use-persisted-state/lib/@types/storage` from earlier versions still resolves to the same
types. Prefer the entry point, because `lib/` stays open for compatibility only.

## Known limits

Both limits concern the synchronous hook and are open issues.

**A set held back in a transition can show too early**
([#995](https://github.com/Akurganow/use-persisted-state/issues/995)). It happens when all of these are true:

- a key change is pending, which is the case during the commit that changes the key and while `<Activity>`
  hides the hook;
- a setter for the new key is called inside a transition;
- that transition stays held back.

A later urgent render then shows the set value. `useState` would show the value from before the transition.

**A setter called while rendering can make React warn**
([#997](https://github.com/Akurganow/use-persisted-state/issues/997)). The setter writes storage at once, and
the bundled web storage adapters notify every other hook on the entry before it returns. If another mounted
component uses the same key, React warns in development that one component updated another while rendering.

React's `useSyncExternalStore` warns in the same way. Set the value from an effect or an event handler
instead.
