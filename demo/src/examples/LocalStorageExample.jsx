import React, { useState } from 'react'
import { clearPersistedState, definePersistedState, usePersistedState } from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/local-storage'
import { logStorage } from '../storage-log'

// Demo only: shows each call to this storage in the log below.
const loggedStorage = logStorage('localStorage', storage)
const localExample = definePersistedState('local_example', loggedStorage)
const initialValue = 0

function Actions() {
  const [key, setKey] = useState('count')
  const [, setCount] = usePersistedState(localExample, key, initialValue)

  const handleChange = event => {
    const { value } = event.target

    setKey(value)
  }

  return (
    <div>
      <div>
        <select onChange={handleChange} defaultValue="count">
          <option value="count">Count</option>
          <option value="number">Number</option>
        </select>
      </div>
      <button
        type="button"
        onClick={() => {
          setCount(prevCount => prevCount - 1)
        }}
      >
        -
      </button>
      <button
        type="button"
        onClick={() => {
          clearPersistedState(localExample)
        }}
      >
        Clear
      </button>
      <button
        type="button"
        onClick={() => {
          setCount(initialValue)
        }}
      >
        Initial
      </button>
      <button
        type="button"
        onClick={() => {
          setCount(prevCount => prevCount + 1)
        }}
      >
        +
      </button>
    </div>
  )
}

function Count() {
  const [count] = usePersistedState(localExample, 'count', initialValue)
  const [number] = usePersistedState(localExample, 'number', initialValue)

  return (
    <div>
      Count:{count} Number:{number}
    </div>
  )
}

function LocalStorageExample() {
  return (
    <div>
      <h3>Local Storage Example</h3>
      <Count />
      <hr />
      <Actions />
    </div>
  )
}

export default LocalStorageExample
