import React from 'react'
import { createRoot } from 'react-dom/client'
import { definePersistedState, useAsyncPersistedState } from '@plq/use-persisted-state'
import { local } from '@plq/use-persisted-state/storages/chrome-storage'
import { CounterView } from '../counter-view'

const localCount = definePersistedState('count', local)

function Counter() {
  const [count, setCount] = useAsyncPersistedState(localCount, 'count', 0)

  return <CounterView count={count} setCount={setCount} />
}

createRoot(document.getElementById('root') as HTMLElement).render(<Counter />)
