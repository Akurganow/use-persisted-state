import type React from 'react'
import { useCallback, useInsertionEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react'

import type { VisitScope } from './definition'
import getNewValue from './get-new-value'
import { CALLER_SOURCE, type ValueSource } from './get-persisted-value'

/**
 * What a hook knows about one visit to a key. Only `useKeyRecordState` changes its value fields. A visit differs
 * by `key` or by the visit scope, which a deprecated factory leaves empty (`KEY_ONLY_VISIT_SCOPE`).
 */
export interface KeyRecord<T> extends VisitScope {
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

/** The fields that tell one visit from another. */
type VisitIdentity = Pick<KeyRecord<unknown>, 'key' | keyof VisitScope>

/** A record as its definition builds it: `useKeyRecordState` adds the key and the visit scope. */
export type UnscopedKeyRecord<R extends KeyRecord<unknown>> = Omit<R, keyof VisitIdentity>

function isSameVisit(a: VisitIdentity, b: VisitIdentity): boolean {
  return a.key === b.key && a.visitStorage === b.visitStorage && a.visitEntry === b.visitEntry
}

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
  /** Writes for a visit the hook has not committed, without showing it; an updater starts from storage. */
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

type HeldAction<R extends KeyRecord<unknown>> = { kind: 'visit' | 'value'; record: R; value: ValueOf<R> }

function toHeldValue<R extends KeyRecord<unknown>>(record: R): HeldValue<R> {
  return { record, value: record.latestValue }
}

function reduceHeldValue<R extends KeyRecord<unknown>>(current: HeldValue<R>, action: HeldAction<R>): HeldValue<R> {
  // The value travels with the action: on rebase React replays it after `latestValue` may have moved on.
  if (action.kind === 'visit') return { record: action.record, value: action.value }

  // A late report or a stale setter for a visit the state no longer holds.
  if (!isSameVisit(action.record, current.record)) return current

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

// A record newer than the committed one is from a render not yet published: one React discards.
// shortcut: a setter that escapes a discarded render may not show its set (#992); fix if users report it.
function findSetterTarget<R extends KeyRecord<unknown>>(setterRecord: R, committed: R): R | undefined {
  if ((recordOrder.get(setterRecord) ?? 0) > (recordOrder.get(committed) ?? 0)) return setterRecord

  if (isSameVisit(committed, setterRecord)) return committed

  return undefined
}

/**
 * Keeps one record per visit, and commits a new visit as an ordinary update, so a render React discards changes
 * nothing the hook shows. A visit differs from another by `key` or by `visitScope`.
 */
export default function useKeyRecordState<R extends KeyRecord<unknown>, P>(
  key: string,
  visitScope: VisitScope,
  createRecord: () => UnscopedKeyRecord<R>,
  persistence: SetterPersistence<R, P>,
): KeyRecordState<R, P> {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the initial value is taken with the visit only; consumers pass inline objects that are new on every render.
  const keyRecord = useMemo(() => {
    // The one place that writes the key and the visit scope, so no definition can leave a record out of step with
    // its hook's arguments.
    const record = Object.assign(createRecord(), {
      key,
      visitStorage: visitScope.visitStorage,
      visitEntry: visitScope.visitEntry,
    }) as R

    lastRecordOrder += 1
    recordOrder.set(record, lastRecordOrder)

    return record
  }, [key, visitScope.visitStorage, visitScope.visitEntry])
  const [state, dispatch] = useReducer(reduceHeldValue<R>, keyRecord, toHeldValue<R>)

  const isStateBehindVisit = !isSameVisit(state.record, keyRecord)
  const { record: visitRecord, value } = isStateBehindVisit ? toHeldValue<R>(keyRecord) : state

  const committedRecord = useRef(visitRecord)

  // Insertion effects all run before any layout effect, so a setter called from a layout effect acts for the visit
  // that effect's commit shows, even from a child's or an earlier sibling's.
  useInsertionEffect(() => {
    committedRecord.current = visitRecord
  }, [visitRecord])

  // Not dispatched during render: React drops a render-phase update while lower-priority work is pending.
  useLayoutEffect(() => {
    if (isStateBehindVisit) dispatch({ kind: 'visit', record: visitRecord, value: visitRecord.latestValue })
  }, [visitRecord, isStateBehindVisit])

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
