import type React from 'react'
import { useCallback, useMemo, useReducer, useRef } from 'react'

import type { Storage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

import useStorageHandler from './utils/use-storage-handler'
import useIsomorphicLayoutEffect from './utils/use-isomorphic-layout-effect'
import getNewValue from './utils/get-new-value'
import getNewItem from './utils/get-new-item'
import parsePersistedEntry from './utils/parse-persisted-entry'
import { CALLER_SOURCE, readPersistedValue, type ValueSource } from './utils/get-persisted-value'

/**
 * What a hook knows about one visit to a key: each key change creates a new record, read from storage
 * once. Its fields change only outside render.
 */
interface KeyRecord<T> {
  key: string
  // Orders records by creation, so a setter can tell the visit being committed from an earlier one.
  seq: number
  // The initial value given with this key; a later render may pass another one along with another key.
  initialValue: T | (() => T)
  // Updater functions must resolve against the last value set or reported, not the render closure's.
  latestValue: T
  // Boxed because `useStorageHandler` reads it as a ref.
  valueSource: { current: ValueSource }
}

interface KeyedValue<T> {
  record: KeyRecord<T>
  value: T
}

type KeyedAction<T> = { kind: 'key'; keyed: KeyedValue<T> } | { kind: 'value'; record: KeyRecord<T>; value: T }

/**
 * A key action brings the record of the render that committed it with the value last set or reported for
 * it. A value lands only on the key the state holds, whichever visit's setter sent it. Neither depends on
 * an update made during render, so React may rebase both over a pending lower-priority update.
 */
function reduceKeyedValue<T>(current: KeyedValue<T>, action: KeyedAction<T>): KeyedValue<T> {
  if (action.kind === 'key') return action.keyed

  // A setter returned for a key this hook has moved away from, or a late report from that key's
  // subscription, must not reach what the new key shows.
  if (action.record.key !== current.record.key) return current

  // Returning the same state is what lets React skip rendering children and running effects.
  if (Object.is(current.value, action.value)) return current

  return { record: current.record, value: action.value }
}

/**
 * The record a setter returned for `record` acts on, which always has `record.key`, or `undefined` for a
 * key the hook has not committed. A record newer than the committed one is taken for the visit being
 * committed: between a render and its layout effect, as when a child's layout effect calls the setter in
 * the commit that changed the key. A setter kept from an earlier visit of the committed key acts for that
 * key, through the committed record.
 */
function findSetterTarget<T>(record: KeyRecord<T>, committed: KeyRecord<T>): KeyRecord<T> | undefined {
  if (record.seq > committed.seq) return record

  return committed.key === record.key ? committed : undefined
}

// Module-wide, so records of one hook compare by creation; a render React discards only skips a number.
let lastRecordSeq = 0

export default function createPersistedState(storageKey: string, storage: Storage): [PersistedState, () => void] {
  const safeStorageKey = `persisted_state_hook:${storageKey}`
  const clear = (): void => {
    storage.remove(safeStorageKey)
  }

  // Per factory, so its identity stays fixed and the subscription that receives it is not renewed.
  const readEntry = (): string | undefined => storage.get(safeStorageKey)[safeStorageKey]

  const readKeyedValue = <T>(key: string, initialValue: T | (() => T)): KeyedValue<T> => {
    const persisted = readPersistedValue<T>(key, initialValue, readEntry())

    lastRecordSeq += 1

    const record: KeyRecord<T> = {
      key,
      seq: lastRecordSeq,
      initialValue,
      latestValue: persisted.value,
      valueSource: { current: persisted.source },
    }

    return { record, value: persisted.value }
  }

  /**
   * Writes a key the hook has not committed. Nothing in memory follows that key, so an updater starts
   * from what storage holds for it, or from the initial value given with it, and nothing set here reaches
   * what the hook shows.
   */
  const writeUncommittedKey = <T>(record: KeyRecord<T>, newState: React.SetStateAction<T>): void => {
    const entry = readEntry()

    // Parsed first so that an entry the library cannot read throws here, once, as a write does.
    parsePersistedEntry(entry)

    const currentValue = readPersistedValue<T>(record.key, record.initialValue, entry).value

    storage.set({ [safeStorageKey]: getNewItem<T>(record.key, entry, getNewValue<T>(newState, currentValue)) })
  }

  const usePersistedState = <T>(key: string, initialValue: T): UsePersistedState<T> => {
    // The read for this key, made once per key: the hook renders on every update of its consumer, and
    // storage stays out of that path. A render React discards takes its read with it.
    // biome-ignore lint/correctness/useExhaustiveDependencies: the initial value is taken with its key only; consumers pass inline objects that are new on every render.
    const keyRead = useMemo(() => readKeyedValue(key, initialValue), [key])
    const [state, dispatch] = useReducer(reduceKeyedValue<T>, keyRead)

    // Until the key change commits, the state still holds the previous key and the render shows the new
    // key's read; `record.key` is always the `key` passed in.
    const isKeyChangePending = state.record.key !== key
    const shown = isKeyChangePending ? keyRead : state
    const { record, value } = shown

    // The record of the last render React committed, which a setter called later acts through.
    const committedRecord = useRef(record)

    // The key change is committed here, as an ordinary update, rather than set while rendering: React
    // keeps an update made during render only while nothing of lower priority is pending, and replays
    // later updates on a state that predates it. The value is read now, not at render, so one a child's
    // layout effect set for the new key in this commit is carried into the state.
    useIsomorphicLayoutEffect(() => {
      committedRecord.current = record

      if (isKeyChangePending) dispatch({ kind: 'key', keyed: { record, value: record.latestValue } })
    }, [record, isKeyChangePending])

    const applyValue = useCallback((target: KeyRecord<T>, newValue: T, source: ValueSource): void => {
      target.latestValue = newValue
      target.valueSource.current = source

      dispatch({ kind: 'value', record: target, value: newValue })
    }, [])

    const applyReportedValue = useCallback(
      (newValue: T, source: ValueSource): void => applyValue(record, newValue, source),
      [record, applyValue],
    )

    const setPersistedState = useCallback(
      (newState: React.SetStateAction<T>): void => {
        const target = findSetterTarget(record, committedRecord.current)

        if (!target) {
          writeUncommittedKey(record, newState)

          return
        }

        const newValue = getNewValue<T>(newState, target.latestValue)

        applyValue(target, newValue, CALLER_SOURCE)

        storage.set({ [safeStorageKey]: getNewItem<T>(record.key, readEntry(), newValue) })
      },
      [record, applyValue],
    )

    // The current prop rather than the record's: a removal resets the hook to what its consumer passes now.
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
