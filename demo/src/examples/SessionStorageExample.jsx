import React from 'react'
import { clearPersistedState, definePersistedState, usePersistedState } from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/session-storage'
import { logStorage } from '../storage-log'

// Demo only: shows each call to this storage in the log below.
const loggedStorage = logStorage('sessionStorage', storage)
const sessionExample = definePersistedState('session_example', loggedStorage)
const initialValue = 0

function Actions() {
  const [, setCount] = usePersistedState(sessionExample, 'count', initialValue)

  return (
    <div>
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
          clearPersistedState(sessionExample)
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
  const [count] = usePersistedState(sessionExample, 'count', initialValue)

  return <div>{count}</div>
}

function SessionStorageExample() {
  return (
    <div>
      <h3>Session Storage Example</h3>
      <Count />
      <Actions />
    </div>
  )
}

export default SessionStorageExample
