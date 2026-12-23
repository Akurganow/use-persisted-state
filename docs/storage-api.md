# Storage API

A storage backend is a plain object the library talks to. The API is similar to the WebExtensions
[`browser.storage`](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/API/storage) API,
with a few differences.

There are two variants of the contract, defined in
[`src/@types/storage.ts`](../src/@types/storage.ts):

- **`Storage`** — synchronous: methods return plain values.
- **`AsyncStorage`** — asynchronous: the same methods return `Promise`s.

`definePersistedState` accepts either and detects which one it received. A `Storage` gives a
`PersistedStateDefinition` for `usePersistedState`, an `AsyncStorage` an `AsyncPersistedStateDefinition`
for `useAsyncPersistedState`. The deprecated default export detects too. The deprecated named
`createPersistedState` and `createAsyncPersistedState` factories each accept exactly one.

## Methods

Every promise that an `AsyncStorage` returns must settle. A write or removal waits for the
definition's earlier writes and removals, and for the reads that check earlier reports. One that never
settles therefore blocks every later write and removal of that definition.

### `get(keys: string | string[]): { [key: string]: string }`

Retrieves one or more items from the storage. Returns an object with one property per key that
exists in the storage; keys without a stored value are simply absent from the result. For
`AsyncStorage` the same object is returned wrapped in a `Promise`.

### `set(items: { [key: string]: string }): void`

Stores one or more items. Each property of `items` is a key/value pair to write. For
`AsyncStorage` returns `Promise<void>`.

### `remove(keys: string | string[]): void`

Removes one or more items from the storage. For `AsyncStorage` returns `Promise<void>`.

## `onChanged`

An event object the library subscribes to so that hooks react to changes made outside of the
current hook instance — by another component, another tab, or other code writing to the same
backend.

### `addListener(listener)`

Adds a listener to the storage change event.

### `removeListener(listener)`

Stops listening to the storage change event. The `listener` argument is the listener to remove.

Removing a listener that is not registered does nothing and must not throw. A hook removes its
listener when it unmounts or resubscribes and does not call `hasListener` first, so a throw would
surface as an error from the hook's effect cleanup.

### `hasListener(listener)`

Checks whether `listener` is registered for this event. Returns `true` if it is listening,
`false` otherwise. The library does not call it; it is part of the contract because the
WebExtensions `events.Event` has it.

### Listener signature

```ts
type StorageChangeListener = (changes: { [key: string]: StorageChange }) => void

interface StorageChange {
  oldValue?: string | null
  newValue?: string | null
}
```

`changes` maps each changed storage key to its old and new values. An absent or `null` `newValue` is
the removal signal: the library resets every affected hook to its latest initial value without
reading, parsing or comparing `oldValue`. Fire the listener only for operations consumers should
observe, because a removal always resets, whatever `oldValue` holds.

For each hook, the library decodes the hook's own key out of a changed entry and compares its
serialization with the one the hook's current value came from, so a change that rewrote the entry but
left a hook's key as it was does not reach that hook. `oldValue` is not consulted for this either; the
comparison is against what the hook holds, which is the only thing the library can vouch for.

A listener may throw: a synchronous hook's listener throws when its functional initial value throws during a reset.
Call every listener even after one throws, then rethrow, so the other hooks on the entry stay in step. An
adapter that stops at the first throw leaves the hooks after it showing a value storage no longer holds.
The bundled adapters rethrow a single error as it is and several as an `AggregateError` in delivery
order. The hooks of one definition count as one listener. Several hook errors form one
`AggregateError`, which sits inside the outer one when other listeners threw too.

Deliver changes to listeners in the order the writes happened. A write that a listener makes reaches the
other listeners after the change being delivered. An adapter that delivers that write at once makes it
reach the later listeners first. The change being delivered then reaches them last, so a hook among them
shows a value storage no longer holds. A listener that writes must stop once the entry holds what it
wants. The example below queues such a write and caps a delivery, as the bundled web storage adapters do.

The bundled web storage adapters queue a change written during a delivery of the same storage. The call
that started the delivery throws the errors of every change it delivered, in delivery order. For a change
from another document, that call is the browser's `storage` event, so the errors reach the global error
handler. The write made inside the listener throws none of those listener errors. It still throws an
error from the write itself, such as a quota error.

A write or clear made through a definition inside such a listener reaches that definition's listening
hooks at once, because the definition delivers its own writes. The other listeners take it in queue
order. A clear made that way throws what the definition's hooks threw while they reset, which happens
when a functional initial value throws. A write does not make them throw, because the library's hook
listeners never throw on a stored value. The errors of every other listener still go to the call that
started the delivery.

These adapters report every `set`, even one that leaves the value as it was. Without a limit, a listener
that writes on every change would never let a delivery end. Once listeners have written more than 100
changes during one delivery, these adapters drop the rest and throw an error that names the cause.

The bundled adapters deliver each change to the library's own hook listeners first, then to the other
listeners, each group in subscription order. A `usePersistedState` updater passed from another listener
starts from the change being delivered. The library marks its own hook listeners. Only the bundled
notifier reads that mark, and the mark is not public. A custom adapter delivers in an order it chooses.
A `usePersistedState` updater passed from a listener that runs before the hook's listener starts from the
value before the change. A `useAsyncPersistedState` updater starts from what the check of the change
finds, in either order. The adapter must deliver the change to the hook's listener before the updater's
write takes its turn. If the updater comes first, its write's read serves as the check. An adapter that
delivers the hook's listener in a later task can let the write read storage first, and the write then
starts from the value before the change.

The extension adapters fire their listeners only from the browser's own `onChanged` event, never inside
their own `set` or `remove`, so a write inside their listeners does not nest a delivery.

On an `AsyncStorage`, a write or removal the definition makes itself reaches its hooks without a check. The
definition delivers it during that write's turn in its queue, once the backend call has resolved. No newer write of
the definition can have landed by then. A backend report that carries the written entry and arrives while the call
is under way is held until the call settles, because it may be a late report of an earlier write of the same entry.
If the call resolves, the delivery stands for that report. If it rejects, the definition checks the report like any
other.

The definition checks every other report once for all its hooks, except one it drops as the late report of its own
write, as listed below. It calls `get` for the entry, after every write and removal it has queued, and passes the entry
it finds to the hooks. That entry can be newer than the report. Each hook replays its pending sets on the item it
takes. An entry that lacks the hook's key, or that will not parse, leaves the hook as it is.

A reported removal always resets the hooks, which then take any entry `get` found. If `get` found none, any other report
changes nothing.

A check costs one `get`, whichever key changed and however many hooks the definition has. A write queued after the check
waits until the check is done. When a report arrives before or during the `get` of an earlier write, that write passes
on what it finds. For a report that arrives during its `get`, the write calls `get` again, at most once, while a hook
listens. It then starts from the hook's item in the last entry it read. If that entry lacks the item, the write starts
from the initial value after a removal, and otherwise from the value the hook had. A change that is reported during that
second `get` can still be lost under the write.

A load waits for a check only when a write was queued after that check. A load calls `get` again when the definition
learns of a change during that `get`. When the hook has taken a value by then, the load calls `get` again only if the
entry it read does not hold that value.

The check needs no particular order between a write's promise and its report, or between the answers to the `get` calls
of checks and writes. When a load's `get` is answered before the `get` of an older check, the hook can show the older
value, and start an updater from it, until the check of the newer change is done. The check relies on every change by
anyone else that remains in storage being reported eventually. A backend whose `set` or `remove` rejects should leave
the entry as it was, or report the change it made. After a failed write the library reads nothing, so only a report
tells it of such a change.

A `get` that rejects during a check is reported on `console.error`. The change is not applied, because without a check
it might step back past a newer write. The hooks keep their values until the next check or write of the definition
reads the entry. When a functional initial value throws while a checked removal resets a hook, the error goes to
`console.error` too, and that hook keeps its value.

A backend need not report its own writes, on either kind of storage. Changes from anyone else, another
definition included, still reach a hook only through a report. The definitions that a component creates
on every render for its synchronous hook count as one definition here, until the hook moves to a
definition that another hook used first.

A definition delivers the writes and removals it makes to its own hooks:

- It delivers each one after the backend call returns or resolves.
- It delivers nothing when the call throws or rejects, or when no hook listens. On a synchronous storage
  it also delivers nothing when a backend report of the same value reached the hooks during the call.
- It drops the backend's next report of the entry when that report carries the value it delivered. It
  keeps only the last value it delivered, which the hooks show. It forgets that value when a check passes
  on another, or when its next asynchronous write or removal starts. A late report during that write is
  therefore checked.
- It does not drop that report when another report arrived during an asynchronous write or removal, or
  when the first hook began to listen during it, because another writer may have stored that value again.
- A `clearPersistedState` reads the entry before the removal, unless the last change the definition
  passed to its hooks was a value. It reads when the definition has passed nothing since its hooks
  subscribed. It also reads after a removal, because a hook that mounts later may read a value
  from a write the backend did not report.
- After the removal lands, the clear delivers the removal if the last change passed to the hooks is a
  value by then. It also delivers the removal if the read found a value. Otherwise it delivers nothing,
  as a backend that reports its own writes reports no removal of an absent entry. The clear still
  issues the removal.
- On a storage that keeps nothing, such as an inert bundled web storage adapter, a set still reaches the
  hooks, and a later clear resets them. So does a later load of an asynchronous hook.
- A hook's listener that throws while the removal is delivered makes `clearPersistedState` throw, or
  reject for an asynchronous definition, after the removal has landed. A clear made while the hooks
  receive a change throws none of their errors: the call that started that delivery throws them.
- A hook whose reset threw keeps the value it showed. The definition has already passed the removal, so
  a later clear reads the absent entry and delivers nothing. The next value that reaches the hook
  replaces it.

Two own writes that land before the backend reports the first one make the hooks show the first value
again, then the second. This happens on a synchronous backend that reports after `set` returns. It also
happens on the bundled web storage adapters when a listener calls a setter twice during one delivery,
because those adapters hold back the reports of both writes until the delivery ends. When both reports
arrive in one task, React renders the hooks once, with the second value. On an `AsyncStorage`, the
check of that late report finds the second value.

A synchronous `Storage` is read once more as the library subscribes, immediately before
`addListener`, because the first read happens during render and anything changed before the
subscription existed reached no listener. A `get` that throws there fails the mount without leaving a
listener registered. If this read finds no entry, a hook that shows a stored or a set value
resets to its initial value. If the entry lacks the hook's key, the hook resets only when storage held
the value it shows.

## Contract notes

- **Values are strings.** The library serializes state with `JSON.stringify` before calling `set`
  and expects `get` to return exactly the strings that were stored. An adapter must not parse or
  transform values. If the underlying backend can hold non-string data (as extension storage can),
  the adapter should narrow rather than widen the contract: the bundled adapters omit foreign
  values from `get`, and report them as `null` in `onChanged`, which the library reads as a
  removal — see
  [`src/utils/extension-storage.ts`](../src/utils/extension-storage.ts) for how the bundled
  adapters do this.
- **One entry per definition.** Each `definePersistedState(name, storage)` definition reads and
  writes a single storage key, `persisted_state_hook:<name>`, containing a JSON object with one
  property per hook key. A write replaces all of it, so on an asynchronous storage the library takes one change
  to that key at a time — writes and `clear` alike: your `set` is never called for an entry merged
  from a snapshot another write has since replaced, and a removal is never undone by a write that
  was already queued behind it. That queue belongs to one definition: a failed operation rejects its
  own caller and the operations queued behind it still run, while separate definitions and writers
  outside the library are not coordinated. An entry the library cannot read — a string that will not
  parse, or one that parses to something other than a JSON object — is left untouched: `set` is not
  called at all, and the setter throws on a synchronous backend or rejects on an asynchronous one.
- **The refusal reaches only as far as `get` reports.** An adapter that narrows a value to absent
  hides it from that check, and the next write replaces it. This is what the bundled extension
  adapters do with the non-string values their backend allows, so a foreign object under a
  `persisted_state_hook:` key in extension storage is overwritten rather than preserved. An adapter
  that wants a foreign value protected has to return it from `get` as the string it is.
- **A late event is checked.** The browser queues another document's `storage` event as a task.
  A newer write can land before the event is delivered. For an event with a `newValue`, the bundled
  web storage adapters therefore report the value the area holds now, with the event's own
  `oldValue`. A listener can get that value twice. A write through the adapter has already
  reported itself, and a write from another document brings its own event. When the key is absent by
  now, they drop the event, because the area holds no value to report.
  - A removal is delivered even when it is late. When the key holds a value again, the adapters then
    report that value, with a `null` `oldValue`. Without the removal, a hook would keep a value that
    the new entry lacks, and its next updater would store that value again. When another document
    wrote the value, its own event reports it once more. A listener that writes on a removal, such as
    one that stores defaults, should read the key first, or it can overwrite that value.
  - A write made directly on `localStorage` or `sessionStorage` in this document fires no event
    here. The next event for that key reports the value if the area still holds it.
  - Before you synthesize an event, make the area hold what it reports: write its `newValue`, or
    remove the key for a removal. Otherwise the adapters treat an event that names its `storageArea`
    as a late one, and drop an event that names none.
  - A synchronous adapter of your own needs the same check when its reports can be late. A
    `usePersistedState` hook takes each reported value as it is, so a late report can take it back to an
    older value.
- **A clear names no key.** The browser reports `Storage.clear()` in another document as a
  [`storage` event](https://html.spec.whatwg.org/multipage/webstorage.html#dom-storage-clear) whose
  `key`, `oldValue` and `newValue` are all `null`, so it says nothing about what was removed. The
  bundled web storage adapters remember each key they saw holding a value, from their own calls and
  from keyed events. When a clear arrives, they report every remembered key as a removal with a
  `null` `oldValue`. They forget a key once they remove it or report its removal. Every hook reads its
  entry through the adapter when it mounts, before it subscribes, so an entry that held a value then
  is always known. That knowledge is kept while nobody listens: React StrictMode and a changed hook
  key both unsubscribe the last listener for a moment, and dropping it then would lose the entry of a
  hook that is still mounted.
  - A clear is honoured only for the area its `storageArea` names, as a real one always does. An
    unaddressed event with a `null` key, such as `new StorageEvent('storage')` with no init, cannot
    say which area was emptied and is ignored; set `storageArea` on one you synthesize. Keyed events
    without an area still reach every adapter whose area holds the event's `newValue`, or lacks the key
    for a removal. An event with no string key at all, such as a plain `new Event('storage')`, is
    ignored.
  - When a key was written again before the event arrived, the adapters report its removal, then the
    value the area holds.
  - A read that finds a remembered key absent does not make the adapters forget it. The read can fall
    between a clear and its event, while a hook still shows the value the clear removed.
  - The adapters learn only from what they observe. A key this document removes or clears directly
    on `localStorage` or `sessionStorage`, bypassing the adapter, fires no event here. An adapter
    without listeners does not learn of a key that another document removes. The next clear from
    another document still reports such a key as removed, though it removed nothing there. A hook that
    still shows the removed value then resets. A hook that mounted after the removal resets too, which
    calls a functional initial value again.
  - An adapter of your own over Web Storage has to translate a `null` key the same way; passing it
    through as a key named `"null"` leaves every hook showing values that are gone.
- **Detection never calls `set` or `remove`.** `definePersistedState` tells `Storage` and `AsyncStorage`
  apart once, when it is called, and the hooks never detect. It looks at the shape of your methods
  first: a `get` declared `async` settles it without any call. Any storage whose `get` is not
  declared `async` gets one call to `get('')`, as a method of your storage, and the result is
  checked for a `Promise`. All three members must be functions. A promise stored in place of one
  is not a method and is rejected. A `get` that has side effects runs them during that one call.
  A test mock such as `vi.fn(async …)` is not itself declared `async`, so its call count includes
  that call.
  The probe's result is discarded. A rejection from the probe is handled rather than left to
  terminate the consuming process on Node. A `get` that
  throws outright is reported as not asynchronous instead of taking the import down. The
  deprecated default export detects the same way. The deprecated named `createPersistedState` and
  `createAsyncPersistedState` skip detection. Given a storage whose `get` returns a promise, the
  hook of the named `createPersistedState` throws a `TypeError` at its first read, before anything
  is written.

## Example

The backend below reports every change with the key it touched. One that can report a change without
naming a key, as Web Storage does for `clear()`, has to resolve the keys itself first; see
[A clear names no key](#contract-notes).

```js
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
```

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

The longer `@plq/use-persisted-state/lib/@types/storage` path that earlier versions documented
continues to work and resolves to the same types. Prefer the entry point: `lib/` is kept open for
compatibility only, and `check:attw` verifies neither `./lib` nor the paths under it.
