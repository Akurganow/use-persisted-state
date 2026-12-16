import React from 'react'
import { clearPersistedState, definePersistedState, useAsyncPersistedState } from '@plq/use-persisted-state'
import { logStorage, runAction } from '../storage-log'

let listeners = []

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
  if (event.key) {
    const changes = {
      [event.key]: {
        newValue: event.newValue,
        oldValue: event.oldValue,
      },
    }

    fireStorageEvent(changes)
  }
})

const storage = {
  get: keys =>
    new Promise(resolve => {
      const result = {}

      for (const key of [keys].flat()) {
        const item = localStorage.getItem(key)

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
const asyncExample = definePersistedState('async_example', logStorage(storageName, storage))
const initialValue = 0

function Actions() {
  const [, setCount] = useAsyncPersistedState(asyncExample, 'count', initialValue)

  return (
    <div>
      <button type="button" onClick={() => runAction(storageName, () => setCount(prevCount => prevCount - 1))}>
        -
      </button>
      <button type="button" onClick={() => runAction(storageName, () => clearPersistedState(asyncExample))}>
        Clear
      </button>
      <button type="button" onClick={() => runAction(storageName, () => setCount(initialValue))}>
        Initial
      </button>
      <button type="button" onClick={() => runAction(storageName, () => setCount(prevCount => prevCount + 1))}>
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
