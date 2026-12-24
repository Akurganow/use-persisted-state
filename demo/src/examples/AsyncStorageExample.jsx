import React from 'react'
import { clearPersistedState, definePersistedState, useAsyncPersistedState } from '@plq/use-persisted-state'
import { CounterButtons } from '../counter-buttons'
import { logFailure, logStorage } from '../storage-log'

const listeners = new Set()

// `localStorage.clear()` in another tab names no key, so the adapter reports every key whose value it has read or
// written.
const seenKeys = new Set()

globalThis.addEventListener('storage', event => {
  if (event.storageArea !== localStorage) return

  const changes = {}

  for (const key of event.key === null ? seenKeys : [event.key]) {
    changes[key] = { oldValue: event.oldValue, newValue: event.newValue }
  }

  for (const listener of [...listeners]) listener(changes)
})

// A custom asynchronous adapter over localStorage. It reports only the changes of other tabs, because the library
// tells its hooks about their own writes.
const storage = {
  get: async keys => {
    const items = {}

    for (const key of [keys].flat()) {
      const value = localStorage.getItem(key)

      if (value === null) continue

      seenKeys.add(key)
      items[key] = value
    }

    return items
  },
  set: async items => {
    for (const [key, value] of Object.entries(items)) {
      localStorage.setItem(key, value)
      seenKeys.add(key)
    }
  },
  remove: async keys => {
    for (const key of [keys].flat()) localStorage.removeItem(key)
  },
  onChanged: {
    addListener: listener => listeners.add(listener),
    removeListener: listener => listeners.delete(listener),
    hasListener: listener => listeners.has(listener),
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
      <CounterButtons
        setCount={update => setCount(update).catch(logFailure)}
        initialValue={initialValue}
        clear={() => clearPersistedState(asyncExample).catch(logFailure)}
      />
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
      <p>This example uses a custom asynchronous storage over localStorage.</p>
      <Count />
      <Actions />
    </div>
  )
}

export default AsyncStorageExample
