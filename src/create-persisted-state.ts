import type React from 'react'
import { useCallback, useRef, useState } from 'react'

import type { Storage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

import useStorageHandler from './utils/use-storage-handler'
import getNewValue from './utils/get-new-value'
import getNewItem from './utils/get-new-item'
import { CALLER_SOURCE, readPersistedValue, type PersistedValue, type ValueSource } from './utils/get-persisted-value'

export default function createPersistedState(storageKey: string, storage: Storage): [PersistedState, () => void] {
  const safeStorageKey = `persisted_state_hook:${storageKey}`
  const clear = (): void => {
    storage.remove(safeStorageKey)
  }

  // Per factory, so its identity stays fixed and the subscription that receives it is not renewed.
  const readEntry = (): string | undefined => storage.get(safeStorageKey)[safeStorageKey]

  const readPersisted = <T>(key: string, initialValue: T): PersistedValue<T> =>
    readPersistedValue<T>(key, initialValue, readEntry())

  const usePersistedState = <T>(key: string, initialValue: T): UsePersistedState<T> => {
    // Read through the initializer: the hook runs on every render, so storage stays out of the render path.
    // The source stays out of the value state, so setting an unchanged value still bails out of a render.
    const [mounted] = useState(() => readPersisted(key, initialValue))
    const [state, setState] = useState<T>(mounted.value)

    // Updater functions must resolve against the last applied value, not the render closure's.
    const latestValue = useRef(state)
    const valueSource = useRef<ValueSource>(mounted.source)

    const applyValue = useCallback((value: T, source: ValueSource): void => {
      latestValue.current = value
      valueSource.current = source

      setState(value)
    }, [])

    // A new key must be read before anything is written, or the next update stores the old key's value under it.
    const renderedKey = useRef(key)

    if (renderedKey.current !== key) {
      renderedKey.current = key

      const persisted = readPersisted(key, initialValue)

      // The source is recorded during render as well, like `renderedKey` and `latestValue`: a discarded
      // key-change render leaves all three describing a key that never committed.
      applyValue(persisted.value, persisted.source)
    }

    const setPersistedState = useCallback(
      (newState: React.SetStateAction<T>): void => {
        const newValue = getNewValue<T>(newState, latestValue.current)

        applyValue(newValue, CALLER_SOURCE)

        const persistedItem = storage.get(safeStorageKey)[safeStorageKey]
        const newItem = getNewItem<T>(key, persistedItem, newValue)

        storage.set({ [safeStorageKey]: newItem })
      },
      [key, applyValue],
    )

    useStorageHandler<T>(key, safeStorageKey, applyValue, storage, initialValue, valueSource, readEntry)

    return [state, setPersistedState]
  }

  return [usePersistedState, clear]
}
