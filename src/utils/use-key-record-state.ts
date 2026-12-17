import type React from 'react'
import { useCallback, useInsertionEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react'

import type { VisitScope } from './definition'
import getNewValue from './get-new-value'
import { CALLER_SOURCE, type PersistedValue, type ValueSource } from './get-persisted-value'

/**
 * What a hook knows about one visit to a key. Only `useKeyRecordState` changes its value fields. A visit differs
 * by `key` or by the visit scope. The scope of a deprecated factory's definition holds no storage
 * (`FACTORY_VISIT_STORAGE`).
 */
export interface KeyRecord<T> extends VisitScope {
  readonly key: string
  readonly initialValue: T | (() => T)
  /**
   * What the hook shows and what a set shows on: it runs ahead of the screen while a transition holds a set back. An
   * asynchronous write starts from its record's confirmed value instead, as `AsyncKeyRecord` explains.
   */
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

/** How a hook writes what its setters set. It must keep its identity, because the setter's identity depends on it. */
export type SetterPersistence<R extends KeyRecord<unknown>> = DirectPersistence<R> | LoggedPersistence<R>

/**
 * For a synchronous backend: the setter shows its value at once, and a write that throws puts back what the record
 * held. That needs no read, because the record holds what storage held at the hook's last read or storage report.
 */
export interface DirectPersistence<R extends KeyRecord<unknown>> {
  persist: (target: R, value: ValueOf<R>) => void
  /** Writes for a visit the hook has not committed, without showing it; an updater starts from storage. */
  persistUncommitted: (record: R, newState: React.SetStateAction<ValueOf<R>>) => void
  /**
   * Resolves a set against what storage holds now. The hook calls it for a set on an uncommitted record made after
   * that render's run. React may have discarded that render.
   */
  resolveFromStorage: (target: R, newState: React.SetStateAction<ValueOf<R>>) => ValueOf<R>
}

/** For a backend whose record keeps a log of its pending sets: the definition decides what to show, and when. */
export interface LoggedPersistence<R extends KeyRecord<unknown>> {
  /** Writes for a visit the hook has not committed, without showing it; an updater starts from storage. */
  persistUncommitted: (record: R, newState: React.SetStateAction<ValueOf<R>>) => Promise<void>
  /** Logs the set and queues its write. `show` makes the record take a value, and shows it where the record acts. */
  enqueue: (
    target: R,
    newState: React.SetStateAction<ValueOf<R>>,
    show: (value: ValueOf<R>, source: ValueSource) => void,
  ) => Promise<void>
}

export interface KeyRecordState<R extends KeyRecord<unknown>> {
  visitRecord: R
  value: ValueOf<R>
  applyVisitValue: (newValue: ValueOf<R>, source: ValueSource) => void
  /** Returns nothing on a synchronous backend, and a promise of the write on an asynchronous one. */
  setValue: (newState: React.SetStateAction<ValueOf<R>>) => void | Promise<void>
}

interface HeldValue<R extends KeyRecord<unknown>> {
  record: R
  value: ValueOf<R>
}

type HeldAction<R extends KeyRecord<unknown>> = { kind: 'visit' | 'value'; record: R; value: ValueOf<R> }

/** The value fields `takeValue` writes, which the record's readers see as read-only. */
interface ValueFields<V> {
  latestValue: V
  valueSource: { current: ValueSource }
  takenCount: number
}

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
  const changed: ValueFields<ValueOf<R>> = target

  changed.latestValue = newValue
  changed.valueSource.current = source
  changed.takenCount += 1
}

// Records of one hook never share a number, so one module-wide counter orders them all.
const recordOrder = new WeakMap<KeyRecord<unknown>, number>()
let lastRecordOrder = 0

// A record newer than the committed one is from a render not yet published, which React may discard.
function findSetterTarget<R extends KeyRecord<unknown>>(setterRecord: R, committed: R): R | undefined {
  if ((recordOrder.get(setterRecord) ?? 0) > (recordOrder.get(committed) ?? 0)) return setterRecord

  if (isSameVisit(committed, setterRecord)) return committed

  return undefined
}

// Records a render showed without committing them, kept for that render's run: the render and what follows it until
// the first microtask after it. A set on one during the run counts as made during the render, even from a render React
// discarded. A set after the render returns, on a discarded mount, makes React warn. A set after the run does not
// count, even while a time-sliced render of the record goes on in a later task.
let renderingThisRun = new WeakSet<KeyRecord<unknown>>()
let isClearQueued = false

function noteRendering(record: KeyRecord<unknown>): void {
  renderingThisRun.add(record)

  if (isClearQueued) return

  isClearQueued = true
  // A promise, not `queueMicrotask`: test runners can fake `queueMicrotask`, and a clear that never ran would leave every
  // record marked for good.
  void Promise.resolve().then(() => {
    renderingThisRun = new WeakSet()
    isClearQueued = false
  })
}

// Records that took a value no render could show, because no render had committed them or the hook had left them. A
// render that commits one shows it then. A record the hook left, or one from a render React discarded, never commits,
// so it never dispatches.
const unshownValues = new WeakSet<KeyRecord<unknown>>()

// Shows a value the record takes after the set that caused it, such as a rolled-back write or a logged set's value. The
// value shows while a hidden hook keeps its committed record, because the next updater starts from what the record
// holds. A revisit of the key commits a new record with the same visit identity, and the reducer cannot tell the two
// apart. So a late value reaches only the record that is acting. A mount in its render's run acts as committed,
// because its reducer took the set.
function showWhereActing<R extends KeyRecord<unknown>>(
  target: R,
  value: ValueOf<R>,
  dispatch: React.Dispatch<HeldAction<R>>,
  actingRecord: () => R | undefined,
): void {
  if (actingRecord() === target) dispatch({ kind: 'value', record: target, value })
  else unshownValues.add(target)
}

/**
 * The record a set from this hook instance acts on as committed: the committed record, or, during that render's run,
 * the visit a mount renders before its first commit.
 */
function actingRecordOf<R extends KeyRecord<unknown>>(
  committedRecord: { readonly current: R | undefined },
  visitRecord: R,
): R | undefined {
  return committedRecord.current ?? (renderingThisRun.has(visitRecord) ? visitRecord : undefined)
}

/**
 * Keeps one record per visit, and commits a new visit as an ordinary update, so a render React discards changes
 * nothing the hook shows. A visit differs from another by `key` or by `visitScope`.
 */
export default function useKeyRecordState<R extends KeyRecord<unknown>>(
  key: string,
  visitScope: VisitScope,
  createRecord: () => UnscopedKeyRecord<R>,
  persistence: SetterPersistence<R>,
): KeyRecordState<R> {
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

  // Empty until this hook instance commits; a mount React discards never fills it.
  const committedRecord = useRef<R | undefined>(undefined)

  if (committedRecord.current !== visitRecord) noteRendering(visitRecord)

  // Insertion effects all run before any layout effect, so a setter called from a layout effect acts for the visit
  // that effect's commit shows, even from a child's or an earlier sibling's.
  useInsertionEffect(() => {
    committedRecord.current = visitRecord
  }, [visitRecord])

  // Not dispatched during render: React drops a render-phase update while lower-priority work is pending.
  useLayoutEffect(() => {
    // The record took a value while no committed record could show it, so it shows at this commit. A visit dispatch
    // already carries it.
    const hasUnshownValue = unshownValues.delete(visitRecord)

    if (isStateBehindVisit) dispatch({ kind: 'visit', record: visitRecord, value: visitRecord.latestValue })
    else if (hasUnshownValue) dispatch({ kind: 'value', record: visitRecord, value: visitRecord.latestValue })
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
    (newState: React.SetStateAction<ValueOf<R>>): void | Promise<void> => {
      const actingRecord = (): R | undefined => actingRecordOf(committedRecord, visitRecord)
      const acting = actingRecord()
      const target = acting && findSetterTarget(visitRecord, acting)

      if (!target) return persistence.persistUncommitted(visitRecord, newState)

      if ('enqueue' in persistence) {
        return persistence.enqueue(target, newState, (shown, source) => {
          takeValue(target, shown, source)
          showWhereActing(target, shown, dispatch, actingRecord)
        })
      }

      // A set on an uncommitted visit, made after that render's run, may come from a render React discarded. Storage
      // may have moved past what that render read.
      const isPastRenderRun = target !== acting && !renderingThisRun.has(target)
      // Applied before it is written so that the screen answers the set at once. A failed write rolls it back.
      const newValue = isPastRenderRun
        ? persistence.resolveFromStorage(target, newState)
        : getNewValue<ValueOf<R>>(newState, target.latestValue)
      const previous: PersistedValue<ValueOf<R>> = { value: target.latestValue, source: target.valueSource.current }

      applyValue(target, newValue, CALLER_SOURCE)

      const takenCountAfterSet = target.takenCount

      try {
        persistence.persist(target, newValue)
      } catch (writeError) {
        // A newer value that reached the record during the write, such as a set from a storage listener, is kept.
        if (target.takenCount === takenCountAfterSet) {
          takeValue(target, previous.value, previous.source)
          showWhereActing(target, previous.value, dispatch, actingRecord)
        }

        throw writeError
      }
    },
    [visitRecord, applyValue, persistence],
  )

  return { visitRecord, value, applyVisitValue, setValue }
}
