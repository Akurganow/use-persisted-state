import type React from 'react'
import { useCallback, useMemo, useReducer, useRef } from 'react'

import useIsomorphicLayoutEffect from './use-isomorphic-layout-effect'
import getNewValue from './get-new-value'
import { CALLER_SOURCE, type ValueSource } from './get-persisted-value'

/**
 * What a hook knows about one visit to a key. A record is created by each render whose memoized factory
 * runs: at mount, on a key change, and when React drops the memo cache.
 *
 * `latestValue` and `valueSource` change only when the record takes a value, shown or not: one a setter sets,
 * or one the hook loads or receives in a report for its visit. Before its key commits, a pending record is
 * reached only by setters of its own render and of its commit, though a transition started from that commit
 * can still move its value (#995).
 */
export interface KeyRecord<T> {
  readonly key: string
  /**
   * The one given with this key: a write for a key the hook has not committed falls back to it when storage
   * holds nothing for that key, and a later render may pass another along with another key. A function
   * runs again each time the record falls back to it; a record type that narrows this field to `T` has
   * resolved it once.
   */
  readonly initialValue: T | (() => T)
  /** The last value the record took; updater functions resolve against it, not the render closure's. */
  readonly latestValue: T
  /** Boxed because `useStorageHandler` reads it as a ref. */
  readonly valueSource: { readonly current: ValueSource }
}

type ValueOf<R extends KeyRecord<unknown>> = R['latestValue']

/** For a backend where a set can have to wait for storage instead of applying at once. */
export interface WaitingUpdates<R extends KeyRecord<unknown>, P> {
  /** Whether `newState` for `target` waits for storage. */
  shouldWait: (target: R, newState: React.SetStateAction<ValueOf<R>>) => boolean
  /**
   * Writes `newState` for `target` behind every write queued before it, an updater resolved against what
   * storage holds when its turn comes. Before writing, when `target` is to take the result, it passes the
   * result to `take`, which makes it the latest value of `target` and shows it only when `shouldShow` is true.
   * The write is made either way.
   */
  persistWaiting: (
    target: R,
    newState: React.SetStateAction<ValueOf<R>>,
    take: (value: ValueOf<R>, shouldShow: boolean) => void,
  ) => P
}

/**
 * How a hook writes what its setters set. Each method returns what the setter returns. The object must keep
 * its identity for as long as the hook is mounted; both hooks create one per factory.
 */
export interface SetterPersistence<R extends KeyRecord<unknown>, P> {
  /** Writes `value`, which `target` has already taken. */
  persist: (target: R, value: ValueOf<R>) => P
  /**
   * Writes an update for the key of `record`, which the hook has not committed, without showing it. An
   * updater resolves against what storage holds for that key, or against the `initialValue` of `record`
   * when nothing is stored.
   */
  persistUncommitted: (record: R, newState: React.SetStateAction<ValueOf<R>>) => P
  waitingUpdates?: WaitingUpdates<R, P>
  /** Called with each record right after it takes a value. */
  onTake?: (record: R) => void
}

export interface KeyRecordState<R extends KeyRecord<unknown>, P> {
  /** The record of this visit to the key passed in; `visitRecord.key` is always that key. */
  visitRecord: R
  /** What the hook shows. It can lag `visitRecord.latestValue` while a transition holds a set back. */
  value: ValueOf<R>
  /** Makes this visit's record take a value, and shows it. */
  applyVisitValue: (newValue: ValueOf<R>, source: ValueSource) => void
  /** The setter for this visit: it writes its own key whenever it is called, and never shows another key. */
  setValue: (newState: React.SetStateAction<ValueOf<R>>) => P
}

/**
 * What the reducer holds: a record of the key it was last committed for, and that key's value. `value` is
 * what React renders at this priority; `record.latestValue` runs ahead of it while a transition holds a set
 * back.
 */
interface HeldValue<R extends KeyRecord<unknown>> {
  record: R
  value: ValueOf<R>
}

type HeldAction<R extends KeyRecord<unknown>> = { kind: 'key' | 'value'; record: R; value: ValueOf<R> }

function toHeldValue<R extends KeyRecord<unknown>>(record: R): HeldValue<R> {
  return { record, value: record.latestValue }
}

/**
 * A key action replaces the state with the record it brings, the very object the render showed, since that
 * identity keys the hook's setter and its subscription. It carries its value beside the record because React
 * replays the reducer on rebase, and by then `latestValue` can hold a value a held-back transition set. A
 * value action lands only on the key the state holds, whichever visit's setter sent it.
 */
function reduceHeldValue<R extends KeyRecord<unknown>>(current: HeldValue<R>, action: HeldAction<R>): HeldValue<R> {
  if (action.kind === 'key') return { record: action.record, value: action.value }

  // Dropped for any key but the one the state holds. What gets here:
  // 1. a late report from the previous key's subscription;
  // 2. a setter that escaped a render React discarded, taken for a pending visit (#992);
  // 3. a value for a key the hook is moving to, which the key action then carries (see `findSetterTarget`).
  if (action.record.key !== current.record.key) return current

  // Returning the same state is what lets React skip rendering children and running effects.
  if (Object.is(current.value, action.value)) return current

  return { record: current.record, value: action.value }
}

// The order records were created in, kept off the record itself. Records are compared only within one
// hook, so one count orders them all; a render React discards only skips a number.
const recordOrder = new WeakMap<KeyRecord<unknown>, number>()
let lastRecordOrder = 0

/**
 * The record a setter returned for `setterRecord` acts on, or `undefined` for a key other than the one the
 * hook has committed (one it has left, or is returning to), which it writes without showing (see
 * `persistUncommitted`).
 *
 * A record created after the committed one is the visit being committed, between its render and its commit
 * effect, as when a child's layout effect calls the setter in the commit that changes the key: the setter
 * acts on its own record. The reducer drops the value it dispatches while the state holds the previous key,
 * but the dispatch still makes React run again a render that called the setter, which then shows the value
 * from the record, and the key action carries it into the state. The rule is approximate: a setter from a
 * render React discarded that escapes through a ref is newer as well (#992).
 *
 * Such a setter acts on its discarded record while that record is newer than the committed one. A setter
 * that escaped a discarded mount is not newer: its committed record is its own, seeded in that render and
 * never moved, so the key check below returns it, and the setter acts on it for good. Without
 * `waitingUpdates` the record takes every value the setter sets, so its next updater starts from the last of
 * them; with it, `shouldWait` and `persistWaiting` decide which.
 *
 * A setter of the committed key, kept from any visit of it, acts on the committed record. One kept from an
 * earlier visit and called before the hook's commit effect runs, in the render or commit that returns to its
 * key, still finds the previous key committed (#991).
 */
function findSetterTarget<R extends KeyRecord<unknown>>(setterRecord: R, committed: R): R | undefined {
  if ((recordOrder.get(setterRecord) ?? 0) > (recordOrder.get(committed) ?? 0)) return setterRecord

  if (committed.key === setterRecord.key) return committed

  return undefined
}

/**
 * Follows `key` with one record per visit and commits a key change as an ordinary update, so a render React
 * discards changes nothing the hook shows. `createRecord` runs once per key visit, with the arguments of
 * the render that starts it. `persistence` must keep its identity.
 */
export default function useKeyRecordState<R extends KeyRecord<unknown>, P>(
  key: string,
  createRecord: () => R,
  persistence: SetterPersistence<R, P>,
): KeyRecordState<R, P> {
  // Created once per key visit: the hook renders on every update of its consumer, and `createRecord` may
  // read storage. If React drops the cache, the factory runs again, but once the state has caught up with
  // the key the hook shows the state's record, so the new one renews neither the setter, the subscription
  // nor `latestValue`. A render React discards takes its record with it, unless a setter escapes it (#992).
  // biome-ignore lint/correctness/useExhaustiveDependencies: the initial value is taken with its key only; consumers pass inline objects that are new on every render.
  const keyRecord = useMemo(() => {
    const record = createRecord()

    lastRecordOrder += 1
    recordOrder.set(record, lastRecordOrder)

    return record
  }, [key])
  const [state, dispatch] = useReducer(reduceHeldValue<R>, keyRecord, toHeldValue<R>)

  // Until the key change commits, the state still holds the previous key, and the render shows the new
  // key's record with the value it last took: the record's starting value, or one a setter called during
  // this very render set, as React's pattern of adjusting state while rendering does. Once caught up, the
  // record comes from `state`, not the memo.
  const isStateBehindKey = state.record.key !== key
  const { record: visitRecord, value } = isStateBehindKey ? toHeldValue<R>(keyRecord) : state

  // The record the commit effect last processed, seeded with the mount render's record before any effect
  // runs; setters choose their target from it. It runs ahead of `state` from the commit effect until the
  // render its dispatch causes, and behind the render being committed for layout effects that run before
  // the hook's own in that commit, or for the whole layout phase where the effect is passive (#991).
  const committedRecord = useRef(visitRecord)

  // The key change is committed here, as an ordinary update, rather than set while rendering: React
  // keeps an update made during render only while nothing of lower priority is pending, and replays
  // later updates on a state that predates it. It is dispatched only while the state is behind the key, so
  // a mount or a render that keeps its key commits once. The effect re-runs when the visit record changes,
  // which also catches a key change made before the state caught up; `isStateBehindKey` is listed because
  // the effect reads it. The value is read now, not at render, so one a child's layout effect set for the
  // new key in this commit is carried into the state. Where there is no `window`, this runs as a passive
  // effect instead (#991).
  useIsomorphicLayoutEffect(() => {
    committedRecord.current = visitRecord

    if (isStateBehindKey) dispatch({ kind: 'key', record: visitRecord, value: visitRecord.latestValue })
  }, [visitRecord, isStateBehindKey])

  // Makes `newValue` what later updaters of `target` start from, without showing it.
  const takeValue = useCallback(
    (target: R, newValue: ValueOf<R>, source: ValueSource): void => {
      // The one place a record's value changes; the exported type keeps these fields read-only elsewhere.
      const changed: { latestValue: ValueOf<R>; valueSource: { current: ValueSource } } = target

      changed.latestValue = newValue
      changed.valueSource.current = source
      persistence.onTake?.(target)
    },
    [persistence],
  )

  const applyValue = useCallback(
    (target: R, newValue: ValueOf<R>, source: ValueSource): void => {
      takeValue(target, newValue, source)

      dispatch({ kind: 'value', record: target, value: newValue })
    },
    [takeValue],
  )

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
    [visitRecord, applyValue, takeValue, persistence],
  )

  return { visitRecord, value, applyVisitValue, setValue }
}
