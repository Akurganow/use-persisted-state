import type React from 'react'
import { useCallback, useMemo, useSyncExternalStore } from 'react'

import type { Store } from './store'

export default function useStoredValue<T, Done>(
  store: Store<Done>,
  key: string,
  initialValue: T | (() => T),
): [T, (action: React.SetStateAction<T>) => Done] {
  // biome-ignore lint/correctness/useExhaustiveDependencies: taken again only when the store or the key changes, as `useState` ignores a later initial value.
  const initial = useMemo(
    () => (typeof initialValue === 'function' ? (initialValue as () => T)() : initialValue),
    [store, key],
  )
  const getValue = (): T => {
    const item = store.getItem(key)

    return item ? (item.value as T) : initial
  }
  // The server render and the hydration show the initial value, so the page hydrates without a mismatch.
  const value = useSyncExternalStore(store.subscribe, getValue, () => initial)
  const setValue = useCallback(
    (action: React.SetStateAction<T>) => store.set({ key, action, initialValue: initial }),
    [store, key, initial],
  )

  return [value, setValue]
}
