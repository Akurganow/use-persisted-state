import React from 'react'
import { clearPersistedState, definePersistedState, usePersistedState } from '@plq/use-persisted-state'
import storage from '@plq/use-persisted-state/storages/session-storage'
import { CounterButtons } from '../counter-buttons'
import { logStorage } from '../storage-log'

// Demo only: shows each call to this storage in the log below.
const loggedStorage = logStorage('sessionStorage', storage)
const sessionExample = definePersistedState('session_example', loggedStorage)
const initialValue = 0

function Actions() {
  const [, setCount] = usePersistedState(sessionExample, 'count', initialValue)

  return (
    <div>
      <CounterButtons
        setCount={setCount}
        initialValue={initialValue}
        clear={() => clearPersistedState(sessionExample)}
      />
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
