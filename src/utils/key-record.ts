import type { ValueSource } from './get-persisted-value'

/**
 * What a hook knows about one visit to a key. A record is created by each render whose memoized factory
 * runs: at mount, on a key change, and when React drops the memo cache.
 *
 * `latestValue` and `valueSource` change only through `applyValue`: by setters `findSetterTarget` sends
 * here as `pending` or `committed`, and by the record's subscription. Before its key commits, a pending
 * record is reached only by setters of its own render and of its commit, though a transition started from
 * that commit can still move its value (#995).
 *
 * `initialValue` is the one given with this key, so that a write for a key the hook has not committed
 * falls back to it when storage holds nothing for that key; a later render may pass another along with
 * another key. A removal reported by the subscription resets to the `initialValue` passed now instead, as
 * the hook's consumer gives it at that time.
 */
export interface KeyRecord<T> {
  key: string
  // Orders records by creation, so a setter can tell the visit being committed from an earlier one.
  seq: number
  initialValue: T | (() => T)
  // Updater functions must resolve against the last value set or reported, not the render closure's.
  latestValue: T
  // Boxed because `useStorageHandler` reads it as a ref.
  valueSource: { current: ValueSource }
}

/**
 * What the reducer holds: a record of the key it was last committed for, and that key's value. `value` is
 * what React renders at this priority; `record.latestValue` runs ahead of it while a transition holds a set
 * back.
 */
export interface HeldValue<T, R extends KeyRecord<T>> {
  record: R
  value: T
}

export type HeldAction<T, R extends KeyRecord<T>> = { kind: 'key' | 'value'; record: R; value: T }

export function toHeldValue<T, R extends KeyRecord<T>>(record: R): HeldValue<T, R> {
  return { record, value: record.latestValue }
}

/**
 * A key action replaces the state with the record it brings, the very object the render showed, since that
 * identity keys the hook's setter and its subscription. It carries its value beside the record because React
 * replays the reducer on rebase, and by then `latestValue` can hold a value a held-back transition set. A
 * value action lands only on the key the state holds, whichever visit's setter sent it.
 */
export function reduceHeldValue<T, R extends KeyRecord<T>>(
  current: HeldValue<T, R>,
  action: HeldAction<T, R>,
): HeldValue<T, R> {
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

export type SetterTarget<R> = { kind: 'pending' | 'committed' | 'uncommitted'; record: R }

/**
 * What a setter returned for `setterRecord` acts on; every record named here has `setterRecord.key`.
 * - `pending`: a record newer than the committed one, taken for the visit being committed, between its
 *   render and its commit effect, as when a child's layout effect calls the setter in the commit that
 *   changes the key. The rule is approximate: a setter from a render React discarded that escapes through
 *   a ref is newer as well (#992).
 * - `committed`: the committed record, for a setter of the committed key, kept from any visit of it.
 * - `uncommitted`: the setter's own record, for a key other than the one the hook has committed (one it has
 *   left, or is returning to). A setter kept from an earlier visit and called before the hook's commit
 *   effect runs, in the render or commit that returns to its key, lands here too, as the hook still records
 *   the previous key (#991).
 */
export function findSetterTarget<R extends KeyRecord<unknown>>(setterRecord: R, committed: R): SetterTarget<R> {
  if (setterRecord.seq > committed.seq) return { kind: 'pending', record: setterRecord }

  if (committed.key === setterRecord.key) return { kind: 'committed', record: committed }

  return { kind: 'uncommitted', record: setterRecord }
}
