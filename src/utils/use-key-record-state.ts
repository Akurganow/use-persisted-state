import type React from 'react'
import { useCallback, useMemo, useReducer, useRef } from 'react'

import useIsomorphicLayoutEffect from './use-isomorphic-layout-effect'
import getNewValue from './get-new-value'
import parsePersistedEntry from './parse-persisted-entry'
import { CALLER_SOURCE, readPersistedValue, type ValueSource } from './get-persisted-value'

/**
 * What a hook knows about one visit to a key. A record is created by each render whose memoized factory
 * runs: at mount, on a key change, and when React drops the memo cache.
 *
 * `latestValue` and `valueSource` change only in `applyValue`: for setters that act on the record, and for
 * what the hook's subscription, or an asynchronous hook's load, applies to it. Before its key commits, a
 * pending record is reached only by setters of its own render and of its commit, though a transition
 * started from that commit can still move its value (#995).
 *
 * `initialValue` is the one given with this key: a write for a key the hook has not committed falls back to
 * it when storage holds nothing for that key, and a later render may pass another along with another key.
 */
export interface KeyRecord<T> {
  readonly key: string
  // Orders records by creation, so a setter can tell the visit being committed from an earlier one.
  readonly seq: number
  readonly initialValue: T | (() => T)
  // Updater functions must resolve against the last value set or reported, not the render closure's.
  readonly latestValue: T
  // Boxed because `useStorageHandler` reads it as a ref.
  readonly valueSource: { readonly current: ValueSource }
}

type ValueOf<R extends KeyRecord<unknown>> = R['latestValue']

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

  // Dropped for any key but the one the state holds. Setters of a key the commit effect has moved off go to
  // storage (`findSetterTarget`). What does get here:
  // 1. a late report from the previous key's subscription;
  // 2. a setter that escaped a render React discarded, taken for a pending visit (#992);
  // 3. a value for a key the hook is moving to, which the key action then carries.
  if (action.record.key !== current.record.key) return current

  // Returning the same state is what lets React skip rendering children and running effects.
  if (Object.is(current.value, action.value)) return current

  return { record: current.record, value: action.value }
}

/**
 * What a setter returned for `setterRecord` acts on; every record named here has `setterRecord.key`.
 * - `pending`: a record newer than the committed one, taken for the visit being committed, between its
 *   render and its commit effect, as when a child's layout effect calls the setter in the commit that
 *   changes the key. The rule is approximate: a setter from a render React discarded that escapes through
 *   a ref is newer as well (#992).
 * - `committed`: the committed record, for a setter of the committed key, kept from any visit of it.
 * - `uncommitted`: a key other than the one the hook has committed (one it has left, or is returning to). A
 *   setter kept from an earlier visit and called before the hook's commit effect runs, in the render or
 *   commit that returns to its key, lands here too, as the hook still records the previous key (#991).
 */
function findSetterTarget<R extends KeyRecord<unknown>>(setterRecord: R, committed: R): R | undefined {
  if (setterRecord.seq > committed.seq) return setterRecord

  if (committed.key === setterRecord.key) return committed

  return undefined
}

/**
 * The value a setter sets for a key the hook has not committed. No record the hook holds is used for that
 * key, so an updater starts from what `entry` holds for it, or from the initial value given with it.
 */
export function resolveUncommittedValue<T>(
  record: KeyRecord<T>,
  newState: React.SetStateAction<T>,
  entry: string | undefined,
): T {
  // Parsed first: `readPersistedValue` treats an entry it cannot read as empty, as a mount must, logs it,
  // and the updater would then run on the fallback before the write fails.
  parsePersistedEntry(entry)

  return getNewValue<T>(newState, readPersistedValue<T>(record.key, record.initialValue, entry).value)
}

export interface KeyRecordState<R extends KeyRecord<unknown>> {
  /** The record of the key passed in, whose value the hook shows; `shownRecord.key` is always that key. */
  shownRecord: R
  /** What the hook shows. It can lag `shownRecord.latestValue` while a transition holds a set back. */
  value: ValueOf<R>
  /** Sets a record's latest value and source and dispatches the value, which lands only on its key. */
  applyValue: (target: R, newValue: ValueOf<R>, source: ValueSource) => void
  /**
   * Applies what a setter returned for `setterRecord` sets, and returns the record it was applied to, whose
   * `latestValue` is then the value to persist. Returns `undefined` for a key the hook has not committed,
   * which the caller writes with `resolveUncommittedValue` and does not show.
   *
   * A setter of the visit being committed, called before its key commits, applies to that visit's record.
   * The reducer drops the value it dispatches, but the dispatch still makes React run again a render that
   * called the setter, which then shows the value from the record, and the key action carries it into the
   * state.
   */
  applySetterValue: (setterRecord: R, newState: React.SetStateAction<ValueOf<R>>) => R | undefined
}

// Records are compared only within one hook, so one count orders them all; a render React discards only
// skips a number.
let lastRecordSeq = 0

/**
 * Follows `key` with one record per visit and commits a key change as an ordinary update, so a render React
 * discards changes nothing the hook shows. `createRecord` runs once per key visit, with the arguments of
 * the render that starts it, and stamps the `seq` it is given. `onApply`, which must keep its identity, sees
 * every record `applyValue` changes, right after the change.
 */
export default function useKeyRecordState<R extends KeyRecord<unknown>>(
  key: string,
  createRecord: (seq: number) => R,
  onApply?: (record: R) => void,
): KeyRecordState<R> {
  // Created once per key visit: the hook renders on every update of its consumer, and `createRecord` may
  // read storage. If React drops the cache, the factory runs again, but once the state has caught up with
  // the key the hook shows the state's record, so the new one renews neither the setter, the subscription
  // nor `latestValue`. A render React discards takes its record with it, unless a setter escapes it (#992).
  // biome-ignore lint/correctness/useExhaustiveDependencies: the initial value is taken with its key only; consumers pass inline objects that are new on every render.
  const keyRecord = useMemo(() => {
    lastRecordSeq += 1

    return createRecord(lastRecordSeq)
  }, [key])
  const [state, dispatch] = useReducer(reduceHeldValue<R>, keyRecord, toHeldValue<R>)

  // Until the key change commits, the state still holds the previous key, and the render shows the new
  // key's record with the value last applied to it: the record's starting value, or one a setter called
  // during this very render applied, as React's pattern of adjusting state while rendering does. Once
  // caught up, the record comes from `state`, not the memo.
  const isStateBehindKey = state.record.key !== key
  const { record: shownRecord, value } = isStateBehindKey ? toHeldValue<R>(keyRecord) : state

  // The record the commit effect last processed, seeded with the mount render's record before any effect
  // runs; setters choose their target from it. It runs ahead of `state` from the commit effect until the
  // render its dispatch causes, and behind the render being committed for layout effects that run before
  // the hook's own in that commit, or for the whole layout phase where the effect is passive (#991).
  const committedRecord = useRef(shownRecord)

  // The key change is committed here, as an ordinary update, rather than set while rendering: React
  // keeps an update made during render only while nothing of lower priority is pending, and replays
  // later updates on a state that predates it. It is dispatched only while the state is behind the key, so
  // a mount or a render that keeps its key commits once. The effect re-runs when the shown record changes,
  // which also catches a key change made before the state caught up; `isStateBehindKey` is listed because
  // the effect reads it. The value is read now, not at render, so one a child's layout effect set for the
  // new key in this commit is carried into the state. Where there is no `window`, this runs as a passive
  // effect instead (#991).
  useIsomorphicLayoutEffect(() => {
    committedRecord.current = shownRecord

    if (isStateBehindKey) dispatch({ kind: 'key', record: shownRecord, value: shownRecord.latestValue })
  }, [shownRecord, isStateBehindKey])

  const applyValue = useCallback(
    (target: R, newValue: ValueOf<R>, source: ValueSource): void => {
      // The one place a record's value changes; the exported type keeps these fields read-only elsewhere.
      const changed: { latestValue: ValueOf<R>; valueSource: { current: ValueSource } } = target

      changed.latestValue = newValue
      changed.valueSource.current = source
      onApply?.(target)

      dispatch({ kind: 'value', record: target, value: newValue })
    },
    [onApply],
  )

  const applySetterValue = useCallback(
    (setterRecord: R, newState: React.SetStateAction<ValueOf<R>>): R | undefined => {
      const target = findSetterTarget(setterRecord, committedRecord.current)

      if (!target) return undefined

      applyValue(target, getNewValue<ValueOf<R>>(newState, target.latestValue), CALLER_SOURCE)

      return target
    },
    [applyValue],
  )

  return { shownRecord, value, applyValue, applySetterValue }
}
