import type React from 'react'
import { useCallback, useMemo, useReducer, useRef } from 'react'
import { isFunction } from '@plq/is'

import type { Storage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

import useStorageHandler from './utils/use-storage-handler'
import useIsomorphicLayoutEffect from './utils/use-isomorphic-layout-effect'
import getNewValue from './utils/get-new-value'
import getNewItem, { mergeIntoEntry } from './utils/get-new-item'
import parsePersistedEntry, { hasOwnPersistedKey, type PersistedEntry } from './utils/parse-persisted-entry'
import { CALLER_SOURCE, readPersistedValue, type ValueSource } from './utils/get-persisted-value'

/**
 * What a hook knows about one visit to a key: each key change creates a new record, read from storage
 * once. Its fields change only outside render.
 */
interface KeyRecord<T> {
  key: string
  // Orders records by creation, so a setter can tell the visit being committed from an earlier one.
  seq: number
  // The prop given with this key; a later render may pass another one along with another key.
  initialValue: T
  // Updater functions must resolve against the last applied value, not the render closure's.
  latestValue: T
  // Boxed because `useStorageHandler` reads it as a ref.
  valueSource: { current: ValueSource }
}

interface ShownValue<T> {
  record: KeyRecord<T>
  value: T
}

type ShownAction<T> = { kind: 'key'; shown: ShownValue<T> } | { kind: 'value'; record: KeyRecord<T>; value: T }

/**
 * A key action brings the read of the render that committed it. A value lands only on the key the state
 * holds, whichever visit's setter sent it; one for any other key, such as a late report from the previous
 * key's subscription, is dropped. Neither depends on an update made during render, so React may rebase
 * both over a pending lower-priority update.
 */
function reduceShown<T>(current: ShownValue<T>, action: ShownAction<T>): ShownValue<T> {
  if (action.kind === 'key') return action.shown

  // A setter returned for a key this hook has moved away from must not reach what the new key shows.
  if (action.record.key !== current.record.key || Object.is(current.value, action.value)) return current

  return { record: current.record, value: action.value }
}

/**
 * The record a setter returned for `record` acts on, or `undefined` for a key the hook has not committed.
 * A record newer than the committed one is the visit being committed: between a render and its layout
 * effect, as when a child's layout effect calls the setter in the commit that changed the key. A setter
 * kept from an earlier visit of the committed key acts for that key, through the committed record.
 */
function findSetterTarget<T>(record: KeyRecord<T>, committed: KeyRecord<T>): KeyRecord<T> | undefined {
  if (record.seq > committed.seq) return record

  return committed.key === record.key ? committed : undefined
}

/** What an updater for `record.key` starts from when the hook has not committed that key. */
function readUncommittedValue<T>(persist: PersistedEntry, record: KeyRecord<T>): T {
  if (hasOwnPersistedKey(persist, record.key)) return persist[record.key] as T

  // The initial value given with this key, not the current prop, which belongs to the committed key.
  return isFunction(record.initialValue) ? record.initialValue() : record.initialValue
}

let lastRecordSeq = 0

export default function createPersistedState(storageKey: string, storage: Storage): [PersistedState, () => void] {
  const safeStorageKey = `persisted_state_hook:${storageKey}`
  const clear = (): void => {
    storage.remove(safeStorageKey)
  }

  // Per factory, so its identity stays fixed and the subscription that receives it is not renewed.
  const readEntry = (): string | undefined => storage.get(safeStorageKey)[safeStorageKey]

  const readKeyRecord = <T>(key: string, initialValue: T): ShownValue<T> => {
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

  const usePersistedState = <T>(key: string, initialValue: T): UsePersistedState<T> => {
    // The read for this key, made once per key: the hook renders on every update of its consumer, and
    // storage stays out of that path. A render React discards takes its read with it.
    // biome-ignore lint/correctness/useExhaustiveDependencies: the initial value is taken with its key only; consumers pass inline objects that are new on every render.
    const keyRead = useMemo(() => readKeyRecord(key, initialValue), [key])
    const [state, dispatchShown] = useReducer(reduceShown<T>, keyRead)

    // Three handles describe this hook: `keyRead` and `shown` belong to this render, which React may
    // still discard; the reducer `state` is what renders so far have dispatched; `committedRecord` is the
    // record of the last render React committed. Until the key change below commits, this render shows
    // the new key's read, so `record.key` is always the `key` passed in even while the state still holds
    // the previous key.
    const shown = state.record.key === key ? state : keyRead
    const { record, value } = shown

    const committedRecord = useRef(record)
    const isKeyChangePending = state.record !== record

    // The key change is committed here, as an ordinary update, rather than set while rendering: React
    // keeps an update made during render only while nothing of lower priority is pending, and replays
    // later updates on a state that predates it.
    useIsomorphicLayoutEffect(() => {
      committedRecord.current = record

      if (isKeyChangePending) dispatchShown({ kind: 'key', shown })
    }, [record, shown, isKeyChangePending])

    const applyValue = useCallback((target: KeyRecord<T>, newValue: T, source: ValueSource): void => {
      target.latestValue = newValue
      target.valueSource.current = source

      dispatchShown({ kind: 'value', record: target, value: newValue })
    }, [])

    const applyReportedValue = useCallback(
      (newValue: T, source: ValueSource): void => applyValue(record, newValue, source),
      [record, applyValue],
    )

    const setPersistedState = useCallback(
      (newState: React.SetStateAction<T>): void => {
        const target = findSetterTarget(record, committedRecord.current)

        if (target) {
          const newValue = getNewValue<T>(newState, target.latestValue)

          applyValue(target, newValue, CALLER_SOURCE)

          storage.set({ [safeStorageKey]: getNewItem<T>(record.key, readEntry(), newValue) })

          return
        }

        // A key the hook has not committed has nothing in memory that follows it, so storage is what it
        // holds, and nothing it sets reaches what the hook shows.
        const persist = parsePersistedEntry(readEntry())
        const newValue = getNewValue<T>(newState, readUncommittedValue(persist, record))

        storage.set({ [safeStorageKey]: mergeIntoEntry(persist, record.key, newValue) })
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
