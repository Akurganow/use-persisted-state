import type React from 'react'
import { useCallback, useState } from 'react'

import type { Storage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

import useStorageHandler from './utils/use-storage-handler'
import getNewValue from './utils/get-new-value'
import getNewItem from './utils/get-new-item'
import { CALLER_SOURCE, readPersistedValue, type ValueSource } from './utils/get-persisted-value'

/**
 * What a hook knows about one key. A key change replaces the record instead of resetting it, so a setter
 * or a storage report still at work for the previous key updates a record nothing reads any more. It is
 * held in state, like the instance React's `useSyncExternalStore` shim keeps, and its fields change only
 * outside render: a render React discards then leaves nothing behind that describes its key.
 */
interface KeyRecord<T> {
  key: string
  // Updater functions must resolve against the last applied value, not the render closure's.
  latestValue: T
  valueSource: { current: ValueSource }
}

interface ShownValue<T> {
  record: KeyRecord<T>
  value: T
}

export default function createPersistedState(storageKey: string, storage: Storage): [PersistedState, () => void] {
  const safeStorageKey = `persisted_state_hook:${storageKey}`
  const clear = (): void => {
    storage.remove(safeStorageKey)
  }

  // Per factory, so its identity stays fixed and the subscription that receives it is not renewed.
  const readEntry = (): string | undefined => storage.get(safeStorageKey)[safeStorageKey]

  // Reads storage, so it runs only for a hook's first key and for each key it changes to; the hook
  // renders on every update of its consumer, and storage stays out of that path.
  const readShownValue = <T>(key: string, initialValue: T): ShownValue<T> => {
    const persisted = readPersistedValue<T>(key, initialValue, readEntry())
    const record: KeyRecord<T> = { key, latestValue: persisted.value, valueSource: { current: persisted.source } }

    return { record, value: persisted.value }
  }

  const usePersistedState = <T>(key: string, initialValue: T): UsePersistedState<T> => {
    // The source lives in the record, not in the shown value, so setting an unchanged value still bails out.
    const [shown, setShown] = useState<ShownValue<T>>(() => readShownValue(key, initialValue))

    // Adjusted during render, as React recommends for state that follows a prop: an Effect would first
    // commit the previous key's value under the new key, and a setter called then would store it there.
    // The change is detected against state and recorded nowhere else, so a render React throws away, as
    // React 18 StrictMode and a suspended transition do, takes the update with it and the next render
    // detects the change again.
    if (shown.record.key !== key) {
      setShown(readShownValue(key, initialValue))
    }

    const { record, value } = shown

    const applyValue = useCallback(
      (newValue: T, source: ValueSource): void => {
        record.latestValue = newValue
        record.valueSource.current = source

        setShown(current => {
          // A setter returned for a key this hook has moved away from must not reach what the new key shows.
          // A copy rather than `current`: React may run this updater early, against the state a discarded
          // render left behind, and skip the render if it returns that state. A copy counts as a change,
          // so the updater runs again during render against the committed state; where the record is
          // truly stale, that costs one render showing the same value.
          if (current.record !== record) return { ...current }

          if (Object.is(current.value, newValue)) return current

          return { record, value: newValue }
        })
      },
      [record],
    )

    const setPersistedState = useCallback(
      (newState: React.SetStateAction<T>): void => {
        const newValue = getNewValue<T>(newState, record.latestValue)

        applyValue(newValue, CALLER_SOURCE)

        const newItem = getNewItem<T>(record.key, readEntry(), newValue)

        storage.set({ [safeStorageKey]: newItem })
      },
      [record, applyValue],
    )

    useStorageHandler<T>(record.key, safeStorageKey, applyValue, storage, initialValue, record.valueSource, readEntry)

    return [value, setPersistedState]
  }

  return [usePersistedState, clear]
}
