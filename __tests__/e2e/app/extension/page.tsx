import React from 'react'
import { createRoot } from 'react-dom/client'
import { definePersistedState, useAsyncPersistedState } from '@plq/use-persisted-state'
import { local } from '@plq/use-persisted-state/storages/chrome-storage'

const localCount = definePersistedState('count', local)

function Counter() {
  const [count, setCount] = useAsyncPersistedState(localCount, 'count', 0)

  return (
    <>
      <output>{count}</output>
      <button type="button" onClick={() => setCount(previous => previous + 1)}>
        Increment
      </button>
    </>
  )
}

createRoot(document.getElementById('root') as HTMLElement).render(<Counter />)
