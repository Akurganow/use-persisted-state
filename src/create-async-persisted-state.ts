import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'

import useStorageHandler from './utils/use-storage-handler'
import getNewValue from './utils/get-new-value'
import getNewItem from './utils/get-new-item'
import { CALLER_SOURCE, INITIAL_SOURCE, readPersistedValue, type ValueSource } from './utils/get-persisted-value'

import type { AsyncStorage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

export default function createAsyncPersistedState<S extends AsyncStorage>(
  storageKey: string,
  storage: S,
): [PersistedState, () => Promise<void>] {
  const safeStorageKey = `persisted_state_hook:${storageKey}`

  // Storing is read-merge-write on one shared entry, so overlapping writers would drop each other's keys.
  let entryWrites: Promise<unknown> = Promise.resolve()

  const clear = (): Promise<void> => {
    // In the same chain as writes, or a queued write lands after the removal and restores what was cleared.
    const removal = entryWrites.then(() => storage.remove(safeStorageKey))

    entryWrites = removal.catch(() => undefined)

    return removal
  }

  const commitEntry = <T>(key: string, newValue: T): Promise<void> => {
    const write = entryWrites.then(async () => {
      const persistedItem = await storage.get(safeStorageKey)
      const newItem = getNewItem<T>(key, persistedItem[safeStorageKey], newValue)

      await storage.set({ [safeStorageKey]: newItem })
    })

    // The chain must outlive a failed write; the rejection still reaches the caller through `write`.
    entryWrites = write.catch(() => undefined)

    return write
  }

  const usePersistedState = <T>(key: string, initialValue: T | (() => T)): UsePersistedState<T> => {
    const [state, setState] = useState<T>(initialValue)

    // Updater functions must resolve against the last applied value, not the render closure's.
    const latestValue = useRef(state)
    const valueSource = useRef<ValueSource>(INITIAL_SOURCE)

    // A load that settles after the caller set a value must not revert it.
    const hasAppliedValue = useRef(false)

    const applyValue = useCallback((value: T, source: ValueSource): void => {
      latestValue.current = value
      valueSource.current = source
      hasAppliedValue.current = true

      setState(value)
    }, [])

    const setPersistedState = useCallback(
      async (newState: React.SetStateAction<T>): Promise<void> => {
        const newValue = getNewValue<T>(newState, latestValue.current)

        applyValue(newValue, CALLER_SOURCE)

        await commitEntry<T>(key, newValue)
      },
      [key, applyValue],
    )

    // State binds the fallback to a committed key; same-key rerenders retain useState semantics.
    const [keyInitialValue, setKeyInitialValue] = useState({ key, value: initialValue })

    if (keyInitialValue.key !== key) {
      setKeyInitialValue({ key, value: initialValue })
    }

    // Subscribed before the load: effects run in declaration order, and reading first would lose writes in between.
    useStorageHandler<T>(key, safeStorageKey, applyValue, storage, initialValue, valueSource)

    useEffect(() => {
      // Separate from `hasAppliedValue`: only this closure knows whether its own load is still current.
      let isCancelled = false

      hasAppliedValue.current = false

      const loadPersistedValue = async (): Promise<void> => {
        try {
          const persist = await storage.get(safeStorageKey)

          if (isCancelled || hasAppliedValue.current) return

          const persisted = readPersistedValue<T>(key, keyInitialValue.value, persist[safeStorageKey])

          applyValue(persisted.value, persisted.source)
        } catch (err) {
          // Nothing awaits this load, so an unclaimed rejection would surface as an uncaught error.
          console.error("use-persisted-state: Can't read value from storage", err)
        }
      }

      loadPersistedValue()

      return () => {
        isCancelled = true
      }
    }, [key, keyInitialValue, applyValue])

    return [state, setPersistedState]
  }

  return [usePersistedState, clear]
}
