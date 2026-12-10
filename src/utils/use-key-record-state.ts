import type React from 'react'
import { useCallback, useInsertionEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react'
import isPromise from '@plq/is/is-promise'

import type { VisitScope } from './definition'
import getNewValue from './get-new-value'
import { CALLER_SOURCE, isSameStoredSource, type PersistedValue, type ValueSource } from './get-persisted-value'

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
  /** The `takenCount` at which the record took its current value, 0 for the value it was created with. */
  readonly valueTakenAt: number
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

/** What a record held, and the `takenCount` at which it took that. */
interface PriorValue<V> extends PersistedValue<V> {
  takenAt: number
}

interface FailedSet<V> {
  previous: PriorValue<V>
  /** Read right after the set took its value, so a later take shows that a newer value overtook the set. */
  takenCountAfterSet: number
}

/** The two ways a failed set settles. Both do nothing once a newer value has reached the record. */
export interface Rollback<V> {
  /** Puts back what the record held before the set, as if the set never took a value. */
  undo: () => void
  /** Shows what storage holds, or undoes the set when that is the item the record held before it. */
  showStored: (stored: PersistedValue<V>) => void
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

/**
 * The return type of `afterFailedWrite`: `never` on a synchronous backend and `Promise<never>` on an asynchronous one,
 * so a definition that can return normally fails typecheck.
 */
type Rejection<P> = P extends PromiseLike<unknown> ? Promise<never> : never

/** How a hook writes what its setters set. It must keep its identity, because the setter's depends on it. */
export interface SetterPersistence<R extends KeyRecord<unknown>, P> {
  persist: (target: R, value: ValueOf<R>) => P
  /** Writes for a visit the hook has not committed, without showing it; an updater starts from storage. */
  persistUncommitted: (record: R, newState: React.SetStateAction<ValueOf<R>>) => P
  /**
   * Resolves a set against what storage holds now. The hook calls it for a set on an uncommitted record made after
   * that render's run. React may have discarded that render. A definition without it lets the set start from the
   * record's `latestValue`.
   */
  resolveFromStorage?: (target: R, newState: React.SetStateAction<ValueOf<R>>) => ValueOf<R>
  waitingUpdates?: WaitingUpdates<R, P>
  /**
   * Runs when a write fails, and settles what the hook shows through the rollback. It never settles normally:
   * it throws `writeError` on a synchronous backend and returns a promise that rejects on an asynchronous
   * backend. A synchronous backend
   * needs no read, because its record already holds what storage held when the hook last read it or received a
   * storage report.
   */
  afterFailedWrite: (target: R, writeError: unknown, rollback: Rollback<ValueOf<R>>) => Rejection<P>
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

/** The value fields `takeValue` and `undoTake` write, which the record's readers see as read-only. */
interface ValueFields<V> {
  latestValue: V
  valueSource: { current: ValueSource }
  takenCount: number
  valueTakenAt: number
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
  // The value fields change only here and in `undoTake`, so `valueTakenAt` always names the take of the current value.
  const changed: ValueFields<ValueOf<R>> = target

  changed.latestValue = newValue
  changed.valueSource.current = source
  changed.takenCount += 1
  changed.valueTakenAt = changed.takenCount
}

// Leaves `takenCount` alone: the earlier value is not a new one, so a load that began before the set still applies.
function undoTake<R extends KeyRecord<unknown>>(target: R, previous: PriorValue<ValueOf<R>>): void {
  const changed: ValueFields<ValueOf<R>> = target

  changed.latestValue = previous.value
  changed.valueSource.current = previous.source
  changed.valueTakenAt = previous.takenAt
}

/** The mark a piece of work keeps when it starts, to ask later whether a value was taken since. */
export function markOf(record: KeyRecord<unknown>): number {
  return record.takenCount
}

/** Whether the record's current value was taken after `mark`. An undone set leaves no such value. */
export function holdsValueTakenSince(record: KeyRecord<unknown>, mark: number): boolean {
  return record.valueTakenAt > mark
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

// Records whose failed write the rollback could not show, because no render had committed them or the hook had left
// them. A render that commits one shows it then. A record the hook left, or one from a render React discarded, never
// commits, so it never dispatches.
const unshownRollbacks = new WeakSet<KeyRecord<unknown>>()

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

/** Takes the set's value, showing it only when `isShown`, and keeps what a failed write needs to settle it. */
function takeSet<R extends KeyRecord<unknown>>(
  target: R,
  newValue: ValueOf<R>,
  isShown: boolean,
  applyValue: (target: R, newValue: ValueOf<R>, source: ValueSource) => void,
): FailedSet<ValueOf<R>> {
  const previous = { value: target.latestValue, source: target.valueSource.current, takenAt: target.valueTakenAt }

  if (isShown) applyValue(target, newValue, CALLER_SOURCE)
  else takeValue(target, newValue, CALLER_SOURCE)

  return { previous, takenCountAfterSet: target.takenCount }
}

function createRollback<R extends KeyRecord<unknown>>(
  target: R,
  failed: FailedSet<ValueOf<R>>,
  dispatch: React.Dispatch<HeldAction<R>>,
  actingRecord: () => R | undefined,
): Rollback<ValueOf<R>> {
  // A newer value that reached the record after the set took its own is the one to keep.
  const isOvertaken = (): boolean => target.takenCount !== failed.takenCountAfterSet

  // The rollback shows its value even for a set the hook took while hidden, because the next updater starts from what
  // the record holds. A hidden hook keeps its committed record, so a rollback still reaches it. A revisit of the key
  // commits a new record with the same visit identity, which the reducer cannot tell apart. A late rollback must not
  // reach that record.
  // A record that a render has not committed yet shows its rolled-back value when that render commits. A mount in its
  // render's run acts as committed, because its reducer took the set.
  const show = (value: ValueOf<R>): void => {
    if (actingRecord() === target) dispatch({ kind: 'value', record: target, value })
    else unshownRollbacks.add(target)
  }

  // shortcut: on an asynchronous backend with an earlier set in flight, `previous` is that set's value. Storage
  // may never hold that value, and its source is the caller's. `showStored` never undoes to a caller source. Only a
  // rollback whose read failed or did not parse puts it back, and then nothing can show what storage holds.
  const undo = (): void => {
    if (isOvertaken()) return

    undoTake(target, failed.previous)
    show(failed.previous.value)
  }

  return {
    undo,
    showStored: ({ value, source }) => {
      // A removal report resets a hook to the `initialValue` passed now, and the record's may be older.
      const { source: previousSource } = failed.previous
      const isSameItem =
        isSameStoredSource(previousSource, source) || (previousSource.from === 'initial' && source.from === 'initial')

      if (isSameItem) return undo()

      if (isOvertaken()) return

      takeValue(target, value, source)
      show(value)
    },
  }
}

/** A synchronous backend's write throws and an asynchronous backend's rejects. Both end in `onFailed`. */
function writeOrSettleFailure<P>(write: () => P, onFailed: (writeError: unknown) => Rejection<P>): P {
  let written: P

  try {
    written = write()
  } catch (writeError) {
    return onFailed(writeError) as P
  }

  return isPromise(written) ? (written.then(undefined, onFailed) as P) : written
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
    // A rollback found no committed record for this one, so its value shows at this commit. A visit dispatch already
    // carries it.
    const hasUnshownRollback = unshownRollbacks.delete(visitRecord)

    if (isStateBehindVisit) dispatch({ kind: 'visit', record: visitRecord, value: visitRecord.latestValue })
    else if (hasUnshownRollback) dispatch({ kind: 'value', record: visitRecord, value: visitRecord.latestValue })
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
      const { persist, persistUncommitted, resolveFromStorage, waitingUpdates, afterFailedWrite } = persistence
      const actingRecord = (): R | undefined => actingRecordOf(committedRecord, visitRecord)
      const acting = actingRecord()
      const target = acting && findSetterTarget(visitRecord, acting)

      if (!target) return persistUncommitted(visitRecord, newState)

      const settleFailedWrite = (failedSet: FailedSet<ValueOf<R>>, writeError: unknown): Rejection<P> =>
        afterFailedWrite(target, writeError, createRollback(target, failedSet, dispatch, actingRecord))

      if (waitingUpdates?.shouldWait(target, newState)) {
        let failed: FailedSet<ValueOf<R>> | undefined

        return writeOrSettleFailure(
          () =>
            waitingUpdates.persistWaiting(target, newState, (resolved, shouldShow) => {
              failed = takeSet(target, resolved, shouldShow, applyValue)
            }),
          writeError => {
            // A failure before the set took a value, such as a failed read, leaves nothing to roll back.
            if (!failed) throw writeError

            return settleFailedWrite(failed, writeError)
          },
        )
      }

      // A set on an uncommitted visit, made after that render's run, may come from a render React discarded. Storage
      // may have moved past what that render read.
      const isPastRenderRun = target !== acting && !renderingThisRun.has(target)
      // Applied before it is written so that the screen answers the set at once. A failed write rolls it back.
      const newValue =
        isPastRenderRun && resolveFromStorage
          ? resolveFromStorage(target, newState)
          : getNewValue<ValueOf<R>>(newState, target.latestValue)
      const failed = takeSet(target, newValue, true, applyValue)

      return writeOrSettleFailure(
        () => persist(target, newValue),
        writeError => settleFailedWrite(failed, writeError),
      )
    },
    [visitRecord, applyValue, persistence],
  )

  return { visitRecord, value, applyVisitValue, setValue }
}
