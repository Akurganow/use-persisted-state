import React from 'react'
import { clearPersistedState, definePersistedState, useAsyncPersistedState } from '@plq/use-persisted-state'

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

      if (Array.isArray(keys)) {
        for (const key of keys) {
          const item = localStorage.getItem(key)

          if (item) result[key] = item
        }
      } else {
        const item = localStorage.getItem(keys)

        if (item) result[keys] = item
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

      if (Array.isArray(keys)) {
        for (const key of keys) {
          const oldValue = localStorage.getItem(key)

          localStorage.removeItem(key)

          changes[key] = {
            oldValue,
            newValue: null,
          }
        }
      } else {
        const oldValue = localStorage.getItem(keys)

        localStorage.removeItem(keys)

        changes[keys] = {
          oldValue,
          newValue: null,
        }
      }

      fireStorageEvent(changes)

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

const asyncExample = definePersistedState('async_example', storage)
const initialValue = 0

function Actions() {
  const [, setCount] = useAsyncPersistedState(asyncExample, 'count', initialValue)

  return (
    <div>
      <button
        type="button"
        onClick={() => {
          setCount(prevCount => prevCount - 1).catch(console.error)
        }}
      >
        -
      </button>
      <button
        type="button"
        onClick={() => {
          clearPersistedState(asyncExample).catch(console.error)
        }}
      >
        Clear
      </button>
      <button
        type="button"
        onClick={() => {
          setCount(initialValue).catch(console.error)
        }}
      >
        Initial
      </button>
      <button
        type="button"
        onClick={() => {
          setCount(prevCount => prevCount + 1).catch(console.error)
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
