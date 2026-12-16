import React from 'react'
import { clearPersistedState, definePersistedState, usePersistedState } from '@plq/use-persisted-state'
import webStorage from '@plq/use-persisted-state/storages/session-storage'
import { logStorage, runAction } from '../storage-log'

const storageName = 'sessionStorage'
const sessionExample = definePersistedState('session_example', logStorage(storageName, webStorage))
const initialValue = 0

function Actions() {
  const [, setCount] = usePersistedState(sessionExample, 'count', initialValue)

  return (
    <div>
      <button type="button" onClick={() => runAction(storageName, () => setCount(prevCount => prevCount - 1))}>
        -
      </button>
      <button type="button" onClick={() => runAction(storageName, () => clearPersistedState(sessionExample))}>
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
