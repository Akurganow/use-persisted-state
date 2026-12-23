// A consumer's code. `check:smoke` type-checks it against the packed package, as an ES module and as CommonJS.
import createDefaultPersistedState, {
  definePersistedState,
  useAsyncPersistedState,
  usePersistedState,
} from '@plq/use-persisted-state'
import { local } from '@plq/use-persisted-state/storages/chrome-storage'
import storage from '@plq/use-persisted-state/storages/local-storage'
import sessionStorage from '@plq/use-persisted-state/storages/session-storage'

// The README quick start without its JSX, which would need React's types and uses none of this package's.
const example = definePersistedState('example', storage)

export function useExample(): [number, () => void] {
  const [count, setCount] = usePersistedState(example, 'count', 0)
  const handleIncrement = () => setCount(prevCount => prevCount + 1)

  return [count, handleIncrement]
}

const asyncExample = definePersistedState('example', local)

export function useAsyncExample(): [number, () => Promise<void>] {
  const [count, setCount] = useAsyncPersistedState(asyncExample, 'count', 0)
  const handleIncrement = () => setCount(prevCount => prevCount + 1)

  return [count, handleIncrement]
}

export function useWrongKind(): void {
  // @ts-expect-error an asynchronous definition needs `useAsyncPersistedState`
  usePersistedState(asyncExample, 'count', 0)
}

// The default export takes a storage of either kind.
createDefaultPersistedState('example', sessionStorage)
createDefaultPersistedState('example', local)
