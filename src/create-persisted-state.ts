import type React from 'react'
import { useCallback, useReducer, useRef } from 'react'

import type { Storage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

import useStorageHandler from './utils/use-storage-handler'
import useIsomorphicLayoutEffect from './utils/use-isomorphic-layout-effect'
import getNewValue from './utils/get-new-value'
import getNewItem from './utils/get-new-item'
import { CALLER_SOURCE, readPersistedValue, type ValueSource } from './utils/get-persisted-value'

/**
 * What a hook knows about one key. A key change replaces the record instead of resetting it, so a render
 * React discards leaves nothing behind that describes its key. It is held in state, like the instance
 * React's `useSyncExternalStore` shim keeps, and its fields change only outside render.
 */
interface KeyRecord<T> {
  key: string
  initialValue: T
  // Updater functions must resolve against the last applied value, not the render closure's.
  latestValue: T
  valueSource: { current: ValueSource }
}

interface ShownValue<T> {
  record: KeyRecord<T>
  value: T
}

type ShownAction<T> = { kind: 'key'; shown: ShownValue<T> } | { kind: 'value'; key: string; value: T }

/**
 * Held in a reducer rather than in `useState` because React computes a `useState` update ahead of render
 * against the state the last render left, and commits that result as it is. A render React discards
 * leaves its own state there, so a guard evaluated that early compares against a key that never
 * committed. A reducer runs only during render, against the state that did.
 */
function reduceShown<T>(current: ShownValue<T>, action: ShownAction<T>): ShownValue<T> {
  if (action.kind === 'key') return action.shown

  // A setter returned for a key this hook has moved away from must not reach what the new key shows.
  if (current.record.key !== action.key) return current

  return { record: current.record, value: action.value }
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
    const record: KeyRecord<T> = {
      key,
      initialValue,
      latestValue: persisted.value,
      valueSource: { current: persisted.source },
    }

    return { record, value: persisted.value }
  }

  const usePersistedState = <T>(key: string, initialValue: T): UsePersistedState<T> => {
    // The source lives in the record, not in the shown value, so a storage report that only changes where
    // the value came from changes nothing that renders.
    const [shown, dispatchShown] = useReducer(reduceShown<T>, key, (firstKey: string) =>
      readShownValue(firstKey, initialValue),
    )

    // Adjusted during render, as React recommends for state that follows a prop: an Effect would first
    // commit the previous key's value under the new key, and a setter called then would store it there.
    // The change is detected against state and recorded nowhere else, so a render React throws away, as
    // React 18 StrictMode and a suspended transition do, takes the update with it and the next render
    // detects the change again.
    if (shown.record.key !== key) {
      dispatchShown({ kind: 'key', shown: readShownValue(key, initialValue) })
    }

    const { record, value } = shown

    // The record the hook last committed. A setter kept from a key the hook has left and come back to
    // holds a record nothing updates any more; this is where that key's current state lives instead.
    const committedRecord = useRef(record)

    useIsomorphicLayoutEffect(() => {
      committedRecord.current = record
    }, [record])

    const applyValue = useCallback((target: KeyRecord<T>, newValue: T, source: ValueSource): void => {
      // `latestValue` is the last value dispatched for this record, since a skipped value equals it, so
      // the record already shows this one or will once its queued updates render. Skipping keeps an
      // unchanged value from calling the component, which a reducer, unlike `useState`, would do before
      // finding that nothing changed.
      const isUnchanged = Object.is(target.latestValue, newValue)

      target.latestValue = newValue
      target.valueSource.current = source

      if (!isUnchanged) dispatchShown({ kind: 'value', key: target.key, value: newValue })
    }, [])

    const applyReportedValue = useCallback(
      (newValue: T, source: ValueSource): void => applyValue(record, newValue, source),
      [record, applyValue],
    )

    const setPersistedState = useCallback(
      (newState: React.SetStateAction<T>): void => {
        const committed = committedRecord.current
        const isKeyShown = committed.key === record.key
        const target = isKeyShown ? committed : record
        // A key the hook no longer shows has nothing in memory that follows it, so storage is what it holds.
        const currentValue = isKeyShown
          ? target.latestValue
          : readPersistedValue<T>(record.key, record.initialValue, readEntry()).value
        const newValue = getNewValue<T>(newState, currentValue)

        applyValue(target, newValue, CALLER_SOURCE)

        const newItem = getNewItem<T>(record.key, readEntry(), newValue)

        storage.set({ [safeStorageKey]: newItem })
      },
      [record, applyValue],
    )

    useStorageHandler<T>(
      record.key,
      safeStorageKey,
      applyReportedValue,
      storage,
      initialValue,
      record.valueSource,
      readEntry,
    )

    return [value, setPersistedState]
  }

  return [usePersistedState, clear]
}
