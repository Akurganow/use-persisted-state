import React from 'react'
import { createRoot } from 'react-dom/client'
import { clearPersistedState, definePersistedState, usePersistedState } from '@plq/use-persisted-state'
import localStorageAdapter from '@plq/use-persisted-state/storages/local-storage'
import sessionStorageAdapter from '@plq/use-persisted-state/storages/session-storage'
import { CounterView } from './counter-view'

const localCount = definePersistedState('count', localStorageAdapter)
const sessionCount = definePersistedState('count', sessionStorageAdapter)

// The definition is chosen once per page load, so the hook below always receives the same one.
const definition =
  new URLSearchParams(globalThis.location.search).get('storage') === 'session' ? sessionCount : localCount

function Counter() {
  const [count, setCount] = usePersistedState(definition, 'count', 0)

  return (
    <>
      <CounterView count={count} setCount={setCount} />
      <button type="button" onClick={() => clearPersistedState(definition)}>
        Clear
      </button>
    </>
  )
}

createRoot(document.getElementById('root') as HTMLElement).render(<Counter />)
