import React from 'react'
import { clearPersistedState, definePersistedState, useAsyncPersistedState } from '@plq/use-persisted-state'
import { logFailure, logStorage } from '../storage-log'

// This is a minimal custom adapter over localStorage. It leaves out two things that docs/storage-api.md describes:
// - It does not queue a write that a listener makes while the adapter delivers a change. The example at
//   docs/storage-api.md#example does that, with a cap of 100 changes.
// - It does not check a keyed event for lateness, which "A late event is dropped" under "Contract notes" describes.
// A comment in the `storage` listener below names one more difference from that document.

let listeners = []

// This set holds the keys that this storage saw holding a value and has not reported as removed. A clear in another
// tab names no key, so these keys are the only record of what the clear removed.
const presentKeys = new Set()

function notePresence(key, value) {
  if (value === null) {
    presentKeys.delete(key)
  } else {
    presentKeys.add(key)
  }
}

// A listener can throw, as a hook's does when its initial value throws during a reset. The others still have to run.
function deliverChanges(changes) {
  const errors = []

  for (const listener of listeners) {
    try {
      listener(changes)
    } catch (error) {
      errors.push(error)
    }
  }

  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, 'Storage change listeners threw')
}

globalThis.addEventListener('storage', event => {
  // This check also drops a keyed event that carries no `storageArea`. "A clear names no key" under "Contract notes" in
  // docs/storage-api.md says how the bundled adapters deliver such an event.
  if (event.storageArea !== localStorage) return

  if (event.key === null) {
    const changes = {}

    for (const key of presentKeys) {
      if (localStorage.getItem(key) !== null) continue

      notePresence(key, null)

      // The browser does not report the value that the clear removed.
      changes[key] = { oldValue: null, newValue: null }
    }

    if (Object.keys(changes).length > 0) deliverChanges(changes)

    return
  }

  notePresence(event.key, event.newValue)

  deliverChanges({
    [event.key]: {
      newValue: event.newValue,
      oldValue: event.oldValue,
    },
  })
})

const storage = {
  get: keys =>
    new Promise(resolve => {
      const result = {}

      for (const key of [keys].flat()) {
        const item = localStorage.getItem(key)

        // Only `null` means that nothing is stored. An empty string is a stored value. A read that finds nothing does
        // not forget the key. Another tab may have cleared the storage area already, and the event of that clear has
        // still to report the key.
        if (item === null) continue

        presentKeys.add(key)
        result[key] = item
      }

      resolve(result)
    }),
  set: items =>
    new Promise(resolve => {
      const changes = {}

      for (const [key, value] of Object.entries(items)) {
        const oldValue = localStorage.getItem(key)

        localStorage.setItem(key, value)
        notePresence(key, value)

        changes[key] = {
          oldValue,
          newValue: value,
        }
      }

      deliverChanges(changes)

      resolve()
    }),
  remove: keys =>
    new Promise(resolve => {
      const changes = {}

      for (const key of [keys].flat()) {
        const oldValue = localStorage.getItem(key)

        // A reported removal resets every hook on the key, so a key that held nothing is not reported. The storage
        // does not forget the key either, for the reason that `get` gives.
        if (oldValue === null) continue

        localStorage.removeItem(key)
        notePresence(key, null)

        changes[key] = {
          oldValue,
          newValue: null,
        }
      }

      if (Object.keys(changes).length > 0) deliverChanges(changes)

      resolve()
    }),
  onChanged: {
    addListener(listener) {
      listeners.push(listener)
    },
    removeListener(listener) {
      listeners = listeners.filter(l => l !== listener)
    },
    hasListener(listener) {
      return listeners.includes(listener)
    },
  },
}

// Demo only: shows each call to this storage in the log below.
const loggedStorage = logStorage('custom async storage', storage)
const asyncExample = definePersistedState('async_example', loggedStorage)
const initialValue = 0

function Actions() {
  const [, setCount] = useAsyncPersistedState(asyncExample, 'count', initialValue)

  return (
    <div>
      <button
        type="button"
        onClick={() => {
          setCount(prevCount => prevCount - 1).catch(logFailure)
        }}
      >
        -
      </button>
      <button
        type="button"
        onClick={() => {
          clearPersistedState(asyncExample).catch(logFailure)
        }}
      >
        Clear
      </button>
      <button
        type="button"
        onClick={() => {
          setCount(initialValue).catch(logFailure)
        }}
      >
        Initial
      </button>
      <button
        type="button"
        onClick={() => {
          setCount(prevCount => prevCount + 1).catch(logFailure)
        }}
      >
        +
      </button>
    </div>
  )
}

function Count() {
  const [count] = useAsyncPersistedState(asyncExample, 'count', initialValue)

  return <div>{count}</div>
}

function AsyncStorageExample() {
  return (
    <div>
      <h3>Async Storage Example</h3>
      <p>This example demonstrates async storage with custom event handling.</p>
      <Count />
      <Actions />
    </div>
  )
}

export default AsyncStorageExample
