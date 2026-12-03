import { useCallback, useMemo, useReducer, useRef } from 'react'

import useIsomorphicLayoutEffect from './use-isomorphic-layout-effect'
import { findSetterTarget, type KeyRecord, reduceHeldValue, type SetterTarget, toHeldValue } from './key-record'
import type { ValueSource } from './get-persisted-value'

export interface KeyRecordState<T, R extends KeyRecord<T>> {
  /** The record of the key passed in, whose value the hook shows; `shownRecord.key` is always that key. */
  shownRecord: R
  value: T
  /** What a setter returned for `setterRecord` acts on now; see `findSetterTarget`. */
  routeSetter: (setterRecord: R) => SetterTarget<R>
  /** Sets a record's latest value and source and dispatches the value, which lands only on its key. */
  applyValue: (target: R, newValue: T, source: ValueSource) => void
}

/**
 * Follows `key` with one record per visit and commits a key change as an ordinary update, so a render React
 * discards changes nothing the hook shows. `createRecord` runs once per key visit, with the arguments of
 * the render that starts it.
 */
export default function useKeyRecordState<T, R extends KeyRecord<T>>(
  key: string,
  createRecord: () => R,
): KeyRecordState<T, R> {
  // Created once per key visit: the hook renders on every update of its consumer, and record creation,
  // a storage read for a synchronous backend, stays out of that path. If React drops the cache, the
  // factory runs again, but once the state has caught up with the key the hook shows the state's record,
  // so the new one renews neither the setter, the subscription nor `latestValue`; no test reaches that
  // case. A render React discards takes its record with it, unless a setter escapes it (#992).
  // biome-ignore lint/correctness/useExhaustiveDependencies: the initial value is taken with its key only; consumers pass inline objects that are new on every render.
  const keyRecord = useMemo(createRecord, [key])
  const [state, dispatch] = useReducer(reduceHeldValue<T, R>, keyRecord, toHeldValue<T, R>)

  // Until the key change commits, the state still holds the previous key, and the render shows the new
  // key's record with the value last applied to it: the record's starting value, or one a setter called
  // during this very render applied, as React's pattern of adjusting state while rendering does. Once
  // caught up, the record comes from `state`, not the memo.
  const isStateBehindKey = state.record.key !== key
  const { record: shownRecord, value } = isStateBehindKey ? toHeldValue<T, R>(keyRecord) : state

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

  const applyValue = useCallback((target: R, newValue: T, source: ValueSource): void => {
    target.latestValue = newValue
    target.valueSource.current = source

    dispatch({ kind: 'value', record: target, value: newValue })
  }, [])

  const routeSetter = useCallback(
    (setterRecord: R): SetterTarget<R> => findSetterTarget(setterRecord, committedRecord.current),
    [],
  )

  return { shownRecord, value, applyValue, routeSetter }
}
