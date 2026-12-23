# Storage API

A storage is the object that the library reads and writes. You write one, also called an adapter, to keep hook
state in your own backend. The API is similar to the WebExtensions
[`browser.storage`](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/API/storage) API, with a
few differences.

A storage has `get`, `set`, `remove` and an `onChanged` event. There are two kinds, defined in
[`src/@types/storage.ts`](../src/@types/storage.ts):

- **`Storage`** is synchronous: its methods return plain values. It gives a `PersistedStateDefinition` for
  `usePersistedState`.
- **`AsyncStorage`** is asynchronous: the same methods return `Promise`s. It gives an
  `AsyncPersistedStateDefinition` for `useAsyncPersistedState`.

A definition is what `definePersistedState(name, storage)` returns. It accepts either kind and detects which one
it got. It keeps all its hook keys in one string, the entry, under the storage key
`persisted_state_hook:<name>`.

This synchronous adapter over a `Map` is complete:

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

// For every other writer. A `null` newValue removes the key.
export function changeFromOutside(key, newValue) {
  const oldValue = data.get(key)

  if (newValue === null) data.delete(key)
  else data.set(key, newValue)

  const errors = []

  for (const listener of listeners) {
    try {
      listener({ [key]: { oldValue, newValue } })
    } catch (error) {
      errors.push(error)
    }
  }

  if (errors.length > 0) throw new AggregateError(errors, 'Storage change listeners threw')
}
```

`set` and `remove` call no listener, because a definition passes its own writes to its hooks. Keep one
definition per name, because a second one would not hear of these writes.

Another writer changes the data through `changeFromOutside`:

```js
// Each mounted `usePersistedState(settings, 'theme', 'light')` now shows 'dark'.
changeFromOutside('persisted_state_hook:settings', '{"theme":"dark"}')
```

This adapter queues nothing. If a listener calls `changeFromOutside` during a delivery, later listeners get the
newer change first and the older one last. The [example](#example) with a queue prevents that.

An asynchronous storage has the same members, but `get`, `set` and `remove` return promises. This one wraps the
adapter above. In yours, each method awaits your server or database instead:

```js
const asyncMemoryStorage = {
  get: async keys => memoryStorage.get(keys),
  set: async items => memoryStorage.set(items),
  remove: async keys => memoryStorage.remove(keys),
  onChanged: memoryStorage.onChanged,
}
```

Use it with `useAsyncPersistedState`. Declare `get` with `async`, so the library can tell the kind without
calling it.

## Methods

`get`, `set` and `remove` must be functions. On an `AsyncStorage`, every promise they return must settle.

A write or removal waits for the definition's earlier writes and removals, and for the reads that check earlier
reports. A report is a call of your listeners. A promise that never settles can therefore block every later
write and removal of that definition.

A `set` or `remove` that throws or rejects should leave the entry as it was, or report the change it made. The
library reads nothing after a failed write, so only a report tells it of such a change.

### `get(keys: string | string[]): { [key: string]: string }`

Returns an object with one property per key that exists in the storage. Keys without a stored value are absent
from the result. An `AsyncStorage` returns the object in a `Promise`.

Return each string exactly as `set` received it. A `get` that is not declared `async` also gets one call with
`''`, so let it answer for a key that holds nothing.

### `set(items: { [key: string]: string }): void`

Stores one or more items. Each property of `items` is a key and the value to write. An `AsyncStorage` returns
`Promise<void>`.

### `remove(keys: string | string[]): void`

Removes one or more items from the storage. An `AsyncStorage` returns `Promise<void>`.

## `onChanged`

An event object that the library subscribes to. Through it, hooks react to changes that others make: another
definition, another tab, or other code that writes to the same backend.

### `addListener(listener)`

Adds a listener to the storage change event. The library adds one listener for all the hooks of a definition.

### `removeListener(listener)`

Removes `listener` from the event, so it receives no more changes.

Removing a listener that is not registered does nothing and must not throw. The library removes its listener in
the effect cleanup of the last hook that stops listening. It does not call `hasListener` first, so a throw would
surface from that cleanup.

### `hasListener(listener)`

Returns `true` if `listener` is registered for this event, and `false` otherwise. The library does not call it.
It is part of the contract because the WebExtensions `events.Event` has it.

### Listener signature

```ts
type StorageChangeListener = (changes: { [key: string]: StorageChange }) => void

interface StorageChange {
  oldValue?: string | null
  newValue?: string | null
}
```

`changes` maps each changed storage key to its old and new values. `newValue` is the string that the change
stored.

An absent or `null` `newValue` reports a removal. The library then resets every affected hook to its latest
initial value, and never looks at `oldValue`. So report a removal only when the hooks should reset.

A report may arrive late, when the storage already holds another value. The hooks then take the value that the
storage holds. After a late report of a removal they reset first.

#### Report every change that others make

A definition passes its own writes and removals to its hooks, so you need not report them. No order is required
between a write and its report, if you do report it.

Report every other change that remains in storage, at any time once `get` reflects it. A write by another
definition is such a change, even when it goes through your `set`.

#### Call every listener

A listener may throw. A synchronous hook's listener throws when its functional initial value throws during a
reset.

Call every listener even after one throws, then rethrow. An adapter that stops at the first throw leaves the
hooks after it showing a value that storage no longer holds.

#### Deliver changes in write order

Deliver changes to listeners in the order the writes happened. A write that a listener makes must reach the
other listeners after the change being delivered.

An adapter that delivers that write at once makes it reach the later listeners first. The older change reaches
them last, so a listener that uses `newValue` ends on a value that storage no longer holds.

A listener that writes must stop once the entry holds what it wants. The [example](#example) queues such a write
and caps a delivery, as the bundled web storage adapters do.

On an `AsyncStorage`, also call all listeners of a change in the same task. Otherwise an updater, a function
passed to a setter, can start from the value before the change.

## Example

This adapter is for a backend that reports every change, its own writes included, with the key it touched. A
`Map` stands in for the backend. It queues a write that a listener makes during a delivery.

A backend can report a change without naming a key, as Web Storage does for `clear()`. Its adapter has to work
out the keys itself. [A clear names no key](#a-clear-names-no-key) says how.

```js
import { definePersistedState } from '@plq/use-persisted-state'

// The stand-in for your backend. Replace these four functions with its calls.
const data = new Map()
let report

const onChangeSomeStorage = callback => {
  report = callback
}

const getItemsFromSomeStorage = keys =>
  Object.fromEntries([...data].filter(([key]) => [keys].flat().includes(key)))

export const setItemsToSomeStorage = items => {
  for (const [key, value] of Object.entries(items)) {
    const oldValue = data.get(key)

    data.set(key, value)
    report(key, oldValue, value)
  }
}

const removeItemsFromSomeStorage = keys => {
  for (const key of [keys].flat()) {
    const oldValue = data.get(key)

    if (data.delete(key)) report(key, oldValue, null)
  }
}

// The adapter.
const storageListeners = new Set()
const pendingChanges = []
let isDelivering = false

onChangeSomeStorage((key, oldValue, newValue) => {
  pendingChanges.push({
    [key]: { oldValue, newValue },
  })

  // A listener's write calls this callback again during the delivery. The nested change waits until the current
  // one has reached every listener.
  if (isDelivering) return

  isDelivering = true

  const errors = []
  let deliveredCount = 0

  while (pendingChanges.length > 0) {
    // A listener that writes on every change would otherwise keep this loop running forever. The count includes
    // the change that started the delivery, so that change and 100 changes written during the delivery are
    // delivered.
    if (deliveredCount > 100) {
      pendingChanges.length = 0
      errors.push(new Error('Storage change listeners wrote more than 100 changes during one delivery'))
      break
    }

    const changes = pendingChanges.shift()

    for (const listener of storageListeners) {
      try {
        listener(changes)
      } catch (error) {
        errors.push(error)
      }
    }

    deliveredCount += 1
  }

  isDelivering = false

  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, 'Storage change listeners threw')
})

export const myStorage = {
  get: keys => getItemsFromSomeStorage(keys),
  set: items => setItemsToSomeStorage(items),
  remove: keys => removeItemsFromSomeStorage(keys),
  onChanged: {
    addListener: listener => storageListeners.add(listener),
    removeListener: listener => storageListeners.delete(listener),
    hasListener: listener => storageListeners.has(listener),
  },
}

export const settings = definePersistedState('settings', myStorage)
```

When other code calls `setItemsToSomeStorage`, the backend reports the change and the hooks show it.

TypeScript users can import the contract types from the entry point:

```ts
import type {
  AsyncStorage,
  Storage,
  StorageChange,
  StorageChangeEvent,
  StorageChangeListener,
} from '@plq/use-persisted-state'
```

The longer `@plq/use-persisted-state/lib/@types/storage` path, which earlier versions documented, resolves to the
same types. Prefer the entry point, because `lib/` stays open for compatibility only.

## Contract notes

### Values and entries

- **Values are strings.** The library serializes state with `JSON.stringify` before it calls `set`. It expects
  `get` to return exactly the stored strings, so an adapter must not parse or transform values.
  - If the backend can hold other data, as extension storage can, narrow the contract instead of widening it.
  - The bundled extension adapters omit foreign values from `get`, and report them as `null` in `onChanged`. The
    library reads that as a removal. See
    [`src/utils/extension-storage.ts`](../src/utils/extension-storage.ts).

- **One entry per definition.** Each definition reads and writes one storage key, which holds a JSON object with
  one property per hook key. [How values are stored](storage-format.md#one-entry-per-definition) shows it.
  - A write replaces the whole entry. So on an `AsyncStorage` the library takes one change to that key at a
    time, writes and clears alike.
  - The library never passes `set` an entry built from data that another write of the definition has replaced. A
    removal is never undone by a write already queued behind it.
  - That queue belongs to one definition. A failed operation rejects its own caller, and the operations queued
    behind it still run.
  - Separate definitions, and writers outside the library, are not coordinated.

- **An entry the library cannot read is left untouched.** Such a string will not parse, or parses to something
  other than a JSON object. `set` is not called.
  - The setter throws on a synchronous storage and rejects on an asynchronous one. See
    [an entry the library cannot read](storage-format.md#an-entry-the-library-cannot-read).
  - This protection covers only what `get` returns. An adapter that narrows a value to absent hides it,
    and the next write replaces it.
  - The bundled extension adapters do that with non-string values. So a foreign object under a
    `persisted_state_hook:` key in extension storage is overwritten.
  - To protect a foreign value, have `get` return a string for it that does not parse to a JSON object.

### Web Storage events

#### A late event is checked

The browser queues another document's `storage` event as a task, so a newer write can succeed before the event
arrives.

For an event with a `newValue`, the bundled web storage adapters report the value the area holds now, with the
event's own `oldValue`. When the key is absent by now, they drop the event, because the area holds no value to
report.

A listener can get that value twice. A write through the adapter has already reported itself, and a write from
another document brings its own event.

A removal is delivered even when it is late. When the key holds a value again, the adapters then report that
value, with a `null` `oldValue`. Without the removal, a hook would keep a value that the new entry lacks, and
its next updater would store that value again. When another document wrote the value, its own event reports it
once more.

A listener that writes on a removal, such as one that stores defaults, should read the key first. Otherwise it
can overwrite that newer value.

A write made directly on `localStorage` or `sessionStorage` in this document fires no event here. The next
event for that key reports the value if the area still holds it.

Before you synthesize an event, make the area hold what it reports: write its `newValue`, or remove the key
for a removal. Otherwise the adapters treat an event that names its `storageArea` as late, and drop an event
that names none.

#### A clear names no key

The browser reports `Storage.clear()` in another document as a [`storage`
event](https://html.spec.whatwg.org/multipage/webstorage.html#dom-storage-clear) whose `key`, `oldValue` and
`newValue` are all `null`.

The bundled web storage adapters remember each key they saw holding a value, from their own calls and from
keyed events. When a clear arrives, they report every remembered key as a removal with a `null` `oldValue`.
They forget a key once they remove it or report its removal.

Every hook on these adapters reads its entry when it mounts, before it starts to listen. An entry that held a
value then is therefore known. The adapters keep that knowledge while nobody listens. React StrictMode and a
changed hook key both unsubscribe the last listener for a moment, while the hook stays mounted.

A clear counts only for the area that its `storageArea` names, as a real one always does. An event with a
`null` key and no area, such as `new StorageEvent('storage')` with no init, is ignored. Set `storageArea` on a
clear that you synthesize.

Keyed events without an area still reach every adapter whose area holds the event's `newValue`, or lacks the
key for a removal. An event whose key is neither a string nor `null`, such as a plain `new Event('storage')`,
is ignored.

When a key was written again before the event arrived, the adapters report its removal, then the value the
area holds.

A read that finds a remembered key absent does not make the adapters forget it. The read can fall between a
clear and its event, while a hook still shows the value.

The adapters learn only from what they observe. A key that this document removes or clears directly on
`localStorage` or `sessionStorage` fires no event here. An adapter without listeners does not learn of a key
that another document removes.

The next clear from another document still reports such a key as removed, though it removed nothing there. A
hook that still shows the removed value then resets. A hook that mounted after the removal resets too, which
calls a functional initial value again.

An adapter of your own over Web Storage has to translate a `null` key the same way. Passed on as a key named
`"null"`, it leaves every hook showing values that are gone.

## How the library uses your storage

You can write an adapter without this section. A setter is the function that a hook
returns to set its value. An updater is a function that you pass to a setter.

### How does it tell the two kinds apart?

`definePersistedState` detects the kind once, when you call it, and the hooks never detect. Detection never calls
`set` or `remove`.

1. A storage counts as asynchronous only if `get`, `set` and `remove` are all functions. A promise stored in
   place of one is not a method.
2. A `get` declared `async` settles it without any call.
3. Any other `get` gets one call to `get('')`, as a method of your storage. The result is checked for a
   `Promise`.

A `get` that has side effects runs them during that call. A test mock such as `vi.fn(async …)` is not itself
declared `async`, so its call count includes the call.

The library discards the result of the call. It handles a rejection, which would otherwise terminate a Node
process. A `get` that throws during the call makes the storage count as synchronous, so the import does not fail.

The deprecated default export detects the same way. The named `createPersistedState` and
`createAsyncPersistedState` each accept one kind and skip detection. All three are
[deprecated factories](migrating-to-v3.md#deprecated-factories).

The hook of the named `createPersistedState` throws a `TypeError` when `get` returns a promise. It does so at its
first read, before anything is written.

### What does a hook take from a changed entry?

The library decodes the hook's own key out of the changed entry. It compares that value's serialization with the
one that the hook's current value came from.

So a change that rewrote the entry but left a hook's key as it was does not reach that hook. The library ignores
`oldValue` here, because it can vouch only for what the hook holds.

### Which writes reach the hooks without a report?

A definition delivers its own writes and removals to its hooks. It does so after the backend call returns or
resolves.

It delivers nothing when the call throws or rejects, or when no hook listens. On a synchronous storage, it also
delivers nothing when a report of the same value reached the hooks during the call.

Some storages keep nothing, such as a bundled web storage adapter [where web storage is not
available](storage-adapters.md#when-web-storage-is-not-available). A set still reaches the hooks there, and a
later clear resets them. An asynchronous hook that loads later shows its initial value.

A component can create a definition on every render for its synchronous hook. Those definitions count as one
here, until the hook moves to a definition that another hook used first.

### What happens to a report of the definition's own write?

The definition drops the backend's next report of the entry when it carries the value that the definition
delivered. It keeps only the last value it delivered, which the hooks show.

It forgets that value when a check passes on another, or when the last hook stops listening. It also forgets it
when its next asynchronous write or removal starts, so a late report during that write is checked.

The definition does not drop that report in two cases, because another writer may have stored the value again:

- another report arrived during an asynchronous write or removal;
- the first hook began to listen during it.

Two own writes can succeed before the backend reports the first. That report does not match the second value, so the
definition reads the entry. It finds the second value, and the hooks keep it. This happens in three cases:

- A synchronous backend reports after `set` returns.
- A listener on a bundled web storage adapter calls a setter twice during one delivery. The adapter holds both
  reports until the delivery ends.
- An `AsyncStorage` reports the first write late.

### How is a report checked on an `AsyncStorage`?

The definition's own writes need no check. It delivers each one during that write's turn in its queue, so no
newer write of the definition can have succeeded.

A report that carries the written entry and arrives during the call is held, because it may be a late report of
an earlier write. If the call resolves, the delivery stands for it. If it rejects, the definition checks it.

The definition checks every other report once for all its hooks:

1. It calls `get` for the entry, after every write and removal it has queued.
2. It passes the entry it finds to the hooks, even when that entry is newer than the report.
3. Each hook applies its pending sets, those whose writes have not ended, to the value it takes.

An entry that lacks the hook's key, or that will not parse, leaves the hook as it is. A reported removal always
resets the hooks, which then take any entry `get` found. If `get` found none, any other report changes nothing.

A check costs one `get`, whichever key changed and however many hooks the definition has. It reads twice if a
write from a definition created during render succeeds during the first read.

A write queued after the check waits until the check is done. A report can also arrive before or during the `get`
of an earlier write. That write then passes on what it finds.

For a report that arrives during its `get`, the write calls `get` again, at most once, while a hook listens. It
then starts from the hook's stored value in the last entry it read.

If that entry lacks the key, the write starts from the initial value after a removal. Otherwise it starts from
the value the hook had. A change reported during the second `get` can still be lost under the write.

The check needs no particular order between a write's promise and its report. It needs none between the answers
to the `get` calls of checks and writes either.

The `get` of a load, a hook's read of the stored value, can be answered before the `get` of an older check. The
hook can then show the older value, and start an updater from it, until the newer change is checked.

A `get` that rejects during a check is reported on `console.error`, and the change is not applied. Without a
check, it might step back past a newer write. The hooks keep their values until the next check or write.

A functional initial value can throw while a checked removal resets a hook. The error goes to `console.error`
too, and that hook keeps its value.

### When does the library read again?

The entry is read for each report of it, except a report of a write still under way and one that the definition
drops as its own.

A synchronous storage is also read just before a hook starts to listen. The first read happens during render,
so a change made between the two reached no listener.

- A `get` that throws there fails the mount, without leaving a listener registered.
- If this read finds no entry, a hook that shows a stored or a set value resets to its initial value.
- If the entry lacks the hook's key, the hook resets only when storage held the value it shows.

On an `AsyncStorage`, a load waits for a check only when a write was queued after that check. A load calls `get`
again when the definition learns of a change during that `get`.

A hook can take a value while the load reads. The load then calls `get` again only if the entry it read does not
hold that value.

### What does `clearPersistedState` do with the storage?

It calls `remove` even when the entry is absent. Before that, it reads the entry, unless the last change the
definition passed to its hooks was a value.

So it reads when the definition has passed nothing since its hooks started to listen. It also reads after a removal,
because a hook that mounts later may read a value from a write that was not reported.

After the removal succeeds, the clear delivers it to the hooks in these cases:

- the last change passed to the hooks is a value by then;
- the read found a value;
- on an `AsyncStorage`, the backend reported the removal during the call.

Otherwise it delivers nothing, as a backend that reports its own writes reports no removal of an absent entry.

A hook's listener can throw while the removal is delivered. `clearPersistedState` then throws, or rejects for an
asynchronous definition, after the removal has succeeded.

A clear made while the hooks receive a change throws none of their errors. The call that started that delivery
throws them.

A hook whose reset threw keeps the value it showed. A later clear reads the absent entry and delivers nothing.
The next value that reaches the hook replaces it.

### In what order do listeners get a change?

The bundled adapters call the library's own hook listeners first, then the other listeners, each group in
subscription order. The mark on the library's listeners is not public, and only the bundled adapters read it. A
custom adapter chooses its own order.

The order also decides where an updater passed from your listener starts: see the rules for [synchronous
updaters](hooks.md#from-a-change-listener) and [asynchronous
updaters](hooks.md#when-another-writer-changes-the-entry).

The bundled web storage adapters queue a change written during a delivery of the same storage. A write or clear
through a definition still reaches that definition's listening hooks at once. The other listeners get it in
queue order.

The extension adapters call their listeners only from the browser's own `onChanged` event, never inside their own
`set` or `remove`. So a write inside their listeners does not nest a delivery.

### Which errors reach the caller?

The bundled adapters rethrow a single listener error as it is, and several as an `AggregateError` in delivery
order. The hooks of one definition count as one listener. Their several errors form one `AggregateError`, inside
the outer one when other listeners threw too.

On the bundled web storage adapters, the call that started a delivery throws the errors of every change it
delivered. For another document's change, that call is the browser's `storage` event, so the global error handler
gets them.

A write made inside a listener there throws none of those listener errors. It still throws an error from the
write itself, such as a quota error.

A clear through a definition inside such a listener throws what that definition's hooks threw while they reset. A
write does not make them throw, because the library's hook listeners never throw on a stored value.

[When a write fails](hooks.md#when-a-write-fails) covers what the hooks show.

### What stops a listener that writes on every change?

The bundled web storage adapters report every `set`, even one that leaves the value as it was. So such a listener
would never let a delivery end.

Once listeners have written more than 100 changes during one delivery, these adapters drop the rest. They then
throw an error that names the cause.
