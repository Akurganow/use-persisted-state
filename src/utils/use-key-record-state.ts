import type React from 'react'
import { useCallback, useInsertionEffect, useMemo, useReducer, useRef } from 'react'

import useIsomorphicLayoutEffect from './use-isomorphic-layout-effect'
import getNewValue from './get-new-value'
import { CALLER_SOURCE, type ValueSource } from './get-persisted-value'

/** What a hook knows about one visit to a key. Only `useKeyRecordState` changes its value fields. */
export interface KeyRecord<T> {
  readonly key: string
  readonly initialValue: T | (() => T)
  /** What updaters start from: it runs ahead of the screen while a transition holds a set back. */
  readonly latestValue: T
  /** Bumped by every value the record takes, so work in flight can tell that a newer value overtook it. */
  readonly takenCount: number
  /** Boxed because `useStorageHandler` reads it as a ref. */
  readonly valueSource: { readonly current: ValueSource }
}

type ValueOf<R extends KeyRecord<unknown>> = R['latestValue']

/** For a backend where some sets wait for storage instead of applying at once. */
export interface WaitingUpdates<R extends KeyRecord<unknown>, P> {
  shouldWait: (target: R, newState: React.SetStateAction<ValueOf<R>>) => boolean
  /** Queues the write; `onResolved` makes the record take the result, showing it only when `shouldShow`. */
  persistWaiting: (
    target: R,
    newState: React.SetStateAction<ValueOf<R>>,
    onResolved: (value: ValueOf<R>, shouldShow: boolean) => void,
  ) => P
}

/** How a hook writes what its setters set. It must keep its identity, because the setter's depends on it. */
export interface SetterPersistence<R extends KeyRecord<unknown>, P> {
  persist: (target: R, value: ValueOf<R>) => P
  /** Writes for a key the hook has not committed, without showing it; an updater starts from storage. */
  persistUncommitted: (record: R, newState: React.SetStateAction<ValueOf<R>>) => P
  waitingUpdates?: WaitingUpdates<R, P>
}

export interface KeyRecordState<R extends KeyRecord<unknown>, P> {
  visitRecord: R
  value: ValueOf<R>
  applyVisitValue: (newValue: ValueOf<R>, source: ValueSource) => void
  setValue: (newState: React.SetStateAction<ValueOf<R>>) => P
}

interface HeldValue<R extends KeyRecord<unknown>> {
  record: R
  value: ValueOf<R>
}

type HeldAction<R extends KeyRecord<unknown>> = { kind: 'key' | 'value'; record: R; value: ValueOf<R> }

function toHeldValue<R extends KeyRecord<unknown>>(record: R): HeldValue<R> {
  return { record, value: record.latestValue }
}

function reduceHeldValue<R extends KeyRecord<unknown>>(current: HeldValue<R>, action: HeldAction<R>): HeldValue<R> {
  // The value travels with the action: on rebase React replays it after `latestValue` may have moved on.
  if (action.kind === 'key') return { record: action.record, value: action.value }

  // A late report or a stale setter for a key the state no longer holds.
  if (action.record.key !== current.record.key) return current

  // Returning the same state is what lets React skip rendering children and running effects.
  if (Object.is(current.value, action.value)) return current

  return { record: current.record, value: action.value }
}

function takeValue<R extends KeyRecord<unknown>>(target: R, newValue: ValueOf<R>, source: ValueSource): void {
  // The only writer of the read-only value fields.
  const changed: { latestValue: ValueOf<R>; valueSource: { current: ValueSource }; takenCount: number } = target

  changed.latestValue = newValue
  changed.valueSource.current = source
  changed.takenCount += 1
}

// Records of one hook never share a number, so one module-wide counter orders them all.
const recordOrder = new WeakMap<KeyRecord<unknown>, number>()
let lastRecordOrder = 0

// A record newer than the committed one is from a render not yet published: one React discards, or, before
// React 18, the render being committed while its children's layout effects run.
// shortcut: a setter that escapes a discarded render may not show its set (#992); fix if users report it.
function findSetterTarget<R extends KeyRecord<unknown>>(setterRecord: R, committed: R): R | undefined {
  if ((recordOrder.get(setterRecord) ?? 0) > (recordOrder.get(committed) ?? 0)) return setterRecord

  if (committed.key === setterRecord.key) return committed

  return undefined
}

// Insertion effects all run before any layout effect, so a setter called from a layout effect acts for the key
// that effect's commit shows, even from a child's or an earlier sibling's.
// shortcut: React before 18 has no insertion effect, so there those setters act for the previous key (#991).
const usePublishEffect = typeof useInsertionEffect === 'function' ? useInsertionEffect : useIsomorphicLayoutEffect

/**
 * Keeps one record per visit to `key` and commits a key change as an ordinary update, so a render React
 * discards changes nothing the hook shows.
 */
export default function useKeyRecordState<R extends KeyRecord<unknown>, P>(
  key: string,
  createRecord: () => R,
  persistence: SetterPersistence<R, P>,
): KeyRecordState<R, P> {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the initial value is taken with its key only; consumers pass inline objects that are new on every render.
  const keyRecord = useMemo(() => {
    const record = createRecord()

    lastRecordOrder += 1
    recordOrder.set(record, lastRecordOrder)

    return record
  }, [key])
  const [state, dispatch] = useReducer(reduceHeldValue<R>, keyRecord, toHeldValue<R>)

  const isStateBehindKey = state.record.key !== key
  const { record: visitRecord, value } = isStateBehindKey ? toHeldValue<R>(keyRecord) : state

  const committedRecord = useRef(visitRecord)

  usePublishEffect(() => {
    committedRecord.current = visitRecord
  }, [visitRecord])

  // Not dispatched during render: React drops a render-phase update while lower-priority work is pending.
  useIsomorphicLayoutEffect(() => {
    if (isStateBehindKey) dispatch({ kind: 'key', record: visitRecord, value: visitRecord.latestValue })
  }, [visitRecord, isStateBehindKey])

  const applyValue = useCallback((target: R, newValue: ValueOf<R>, source: ValueSource): void => {
    takeValue(target, newValue, source)

    dispatch({ kind: 'value', record: target, value: newValue })
  }, [])

  const applyVisitValue = useCallback(
    (newValue: ValueOf<R>, source: ValueSource): void => applyValue(visitRecord, newValue, source),
    [visitRecord, applyValue],
  )

  const setValue = useCallback(
    (newState: React.SetStateAction<ValueOf<R>>): P => {
      const { persist, persistUncommitted, waitingUpdates } = persistence
      const target = findSetterTarget(visitRecord, committedRecord.current)

      if (!target) return persistUncommitted(visitRecord, newState)

      if (waitingUpdates?.shouldWait(target, newState)) {
        return waitingUpdates.persistWaiting(target, newState, (resolved, shouldShow) => {
          if (shouldShow) applyValue(target, resolved, CALLER_SOURCE)
          else takeValue(target, resolved, CALLER_SOURCE)
        })
      }

      // Applied before it is written, so a failing write keeps the optimistic value, as the README promises.
      const newValue = getNewValue<ValueOf<R>>(newState, target.latestValue)

      applyValue(target, newValue, CALLER_SOURCE)

      return persist(target, newValue)
    },
    [visitRecord, applyValue, persistence],
  )

  return { visitRecord, value, applyVisitValue, setValue }
}
