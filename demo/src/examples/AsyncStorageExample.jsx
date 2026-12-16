import React from 'react'
import { clearPersistedState, definePersistedState, useAsyncPersistedState } from '@plq/use-persisted-state'
import { logFailure, logStorage } from '../storage-log'

// This is a minimal custom adapter over localStorage. It does not queue a write that a listener makes during a
// delivery, and it does not check for late events. The example in docs/storage-api.md#example is complete.

let listeners = []

// The keys this storage last saw holding a value. A clear in another tab names no key, so these are the only record of
// what it removed.
const presentKeys = new Set()

function notePresence(key, value) {
  if (value === null) {
    presentKeys.delete(key)
  } else {
    presentKeys.add(key)
  }
}

// A listener can throw, as a hook's does when its initial value throws during a reset. The others still have to run.
function fireStorageEvent(changes) {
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
  if (event.storageArea !== localStorage) return

  if (event.key === null) {
    const changes = {}

    for (const key of presentKeys) {
      if (localStorage.getItem(key) !== null) continue

      presentKeys.delete(key)

      // The browser does not report the value that the clear removed.
      changes[key] = { oldValue: null, newValue: null }
    }

    if (Object.keys(changes).length > 0) fireStorageEvent(changes)

    return
  }

  notePresence(event.key, event.newValue)

  fireStorageEvent({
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

        notePresence(key, item)

        // Only `null` means that nothing is stored. An empty string is a stored value.
        if (item !== null) result[key] = item
      }

      resolve(result)
    }),
  set: items =>
    new Promise(resolve => {
      const changes = {}

      for (const [key, value] of Object.entries(items)) {
        const oldValue = localStorage.getItem(key)

        localStorage.setItem(key, value)
        presentKeys.add(key)

        changes[key] = {
          oldValue,
          newValue: value,
        }
      }

      fireStorageEvent(changes)

      resolve()
    }),
  remove: keys =>
    new Promise(resolve => {
      const changes = {}

      for (const key of [keys].flat()) {
        const oldValue = localStorage.getItem(key)

        notePresence(key, null)

        // A reported removal resets every hook on the key, so a key that held nothing is not reported.
        if (oldValue === null) continue

        localStorage.removeItem(key)

        changes[key] = {
          oldValue,
          newValue: null,
        }
      }

      if (Object.keys(changes).length > 0) fireStorageEvent(changes)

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

const storageName = 'custom async storage'
// Demo only: shows each call to this storage in the log below.
const loggedStorage = logStorage(storageName, storage)
const asyncExample = definePersistedState('async_example', loggedStorage)
const initialValue = 0

function Actions() {
  const [, setCount] = useAsyncPersistedState(asyncExample, 'count', initialValue)

  return (
    <div>
      <button
        type="button"
        onClick={() => {
          setCount(prevCount => prevCount - 1).catch(logFailure(storageName))
        }}
      >
        -
      </button>
      <button
        type="button"
        onClick={() => {
          clearPersistedState(asyncExample).catch(logFailure(storageName))
        }}
      >
        Clear
      </button>
      <button
        type="button"
        onClick={() => {
          setCount(initialValue).catch(logFailure(storageName))
        }}
      >
        Initial
      </button>
      <button
        type="button"
        onClick={() => {
          setCount(prevCount => prevCount + 1).catch(logFailure(storageName))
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
