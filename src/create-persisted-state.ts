import type React from 'react'
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react'
import { isFunction } from '@plq/is'

import type { Storage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

import useStorageHandler from './utils/use-storage-handler'
import useIsomorphicLayoutEffect from './utils/use-isomorphic-layout-effect'
import getNewValue from './utils/get-new-value'
import getNewItem from './utils/get-new-item'
import parsePersistedEntry, { hasOwnPersistedKey, type PersistedEntry } from './utils/parse-persisted-entry'
import { readPersistedValue, type ValueSource } from './utils/get-persisted-value'

/**
 * What a hook knows about one visit to a key. A record is created, and its key read from storage, by each
 * render whose memoized read runs: at mount, on a key change, and when React drops the memo cache.
 *
 * `latestValue` and `valueSource` change only through `applyValue`: by setters `findSetterTarget` sends
 * here as `pending` or `committed`, and by the record's subscription. After its write, such a setter also notes
 * the stored item in the source it applied. Before its key commits, a pending record is reached only by setters
 * of its own render and of its commit, though a transition started from that commit can still move its value
 * (#995).
 *
 * `initialValue` is the one given with this key, kept as given, a function included, so that
 * `writeUncommittedKey` and `readMissedChange` resolve it afresh for this key when storage holds nothing for
 * it, as the read did; a later render may pass another along with another key. A removal reported by the
 * subscription resets to the `initialValue` passed now instead, as the hook's consumer gives it at that time.
 */
interface KeyRecord<T> {
  key: string
  // Orders records by creation, so a setter can tell the visit being committed from an earlier one.
  seq: number
  initialValue: T | (() => T)
  // Updater functions must resolve against the last value set or reported, not the render closure's.
  latestValue: T
  // Boxed because `useStorageHandler` reads it as a ref.
  valueSource: { current: ValueSource }
}

/** Takes the parsed entry, not the value set: serialized alone, a value with a `toJSON(key)` is given another key. */
const serializeItem = (entry: PersistedEntry, key: string): string | undefined =>
  hasOwnPersistedKey(entry, key) ? JSON.stringify(entry[key]) : undefined

/**
 * What the reducer holds: a record of the key it was last committed for, and that key's value. `value` is
 * what React renders at this priority; `record.latestValue` runs ahead of it while a transition holds a set
 * back.
 */
interface HeldValue<T> {
  record: KeyRecord<T>
  value: T
}

type HeldAction<T> = { kind: 'key' | 'value'; record: KeyRecord<T>; value: T }

/**
 * A key action replaces the state with the record it brings, the very object the render showed, since that
 * identity keys the hook's setter and its subscription. It carries its value beside the record because React
 * replays the reducer on rebase, and by then `latestValue` can hold a value a held-back transition set. A
 * value action lands only on the key the state holds, whichever visit's setter sent it.
 */
function reduceHeldValue<T>(current: HeldValue<T>, action: HeldAction<T>): HeldValue<T> {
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

type SetterTarget<T> = { kind: 'pending' | 'committed' | 'uncommitted'; record: KeyRecord<T> }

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
function findSetterTarget<T>(setterRecord: KeyRecord<T>, committed: KeyRecord<T>): SetterTarget<T> {
  if (setterRecord.seq > committed.seq) return { kind: 'pending', record: setterRecord }

  if (committed.key === setterRecord.key) return { kind: 'committed', record: committed }

  return { kind: 'uncommitted', record: setterRecord }
}

export default function createPersistedState(storageKey: string, storage: Storage): [PersistedState, () => void] {
  const safeStorageKey = `persisted_state_hook:${storageKey}`
  const clear = (): void => {
    storage.remove(safeStorageKey)
  }

  // Per factory, so its identity stays fixed and the subscription that receives it is not renewed.
  const readEntry = (): string | undefined => storage.get(safeStorageKey)[safeStorageKey]

  // Records are compared only within one hook, so a factory-wide count orders them; a render React
  // discards only skips a number.
  let lastRecordSeq = 0

  const createKeyRecord = <T>(key: string, initialValue: T | (() => T)): KeyRecord<T> => {
    const persisted = readPersistedValue<T>(key, initialValue, readEntry())

    lastRecordSeq += 1

    return {
      key,
      seq: lastRecordSeq,
      initialValue,
      latestValue: persisted.value,
      valueSource: { current: persisted.source },
    }
  }

  /**
   * The value to start from when another writer has changed the record's key since this hook last read it, wrote
   * it or was told of it: the stored one, or the initial one when the item is gone. `undefined` when the item is
   * unchanged. The record's own value then stays, because storage cannot give back a `Date`, or a value whose
   * write failed. Throws on an entry it cannot read.
   */
  const readMissedChange = <T>({ key, initialValue, valueSource }: KeyRecord<T>): { value: T } | undefined => {
    const entry = parsePersistedEntry(readEntry())

    if (serializeItem(entry, key) === valueSource.current.serialized) return undefined

    if (hasOwnPersistedKey(entry, key)) return { value: entry[key] as T }

    return { value: isFunction(initialValue) ? initialValue() : initialValue }
  }

  /** Writes the value under the record's key, and keeps in `source`, which came with it, the item last known stored. */
  const writeValue = <T>(
    record: KeyRecord<T>,
    newValue: T,
    source: ValueSource,
    isUnmountedOrHidden: boolean,
  ): void => {
    const entry = readEntry()

    // The write was to replace the item read here. So if it fails, that item is not a change the hook has missed.
    if (isUnmountedOrHidden) source.serialized = serializeItem(parsePersistedEntry(entry), record.key)

    const newEntry = getNewItem<T>(record.key, entry, newValue)

    storage.set({ [safeStorageKey]: newEntry })

    // Skipped when `set` has replaced the source already, by its report or by another set of this hook: nothing
    // reads this one then, and the parse takes the whole entry.
    if (record.valueSource.current === source) {
      source.serialized = serializeItem(parsePersistedEntry(newEntry), record.key)
    }
  }

  const toHeldValue = <T>(record: KeyRecord<T>): HeldValue<T> => ({ record, value: record.latestValue })

  /**
   * Writes a key other than the one the hook has committed (one it has left, or is returning to). No record
   * the hook holds is used for that key here, so an updater starts from what storage holds for it, or from
   * the initial value given with it. As on the committed path, its result is merged into the entry read
   * after the updater ran, so a write the updater made to another key survives. Nothing set here is applied
   * to what the hook shows; a kept setter that lands here in the render or commit that returns to its key is
   * shown only once the hook reads the entry again as it subscribes (#991).
   */
  const writeUncommittedKey = <T>(record: KeyRecord<T>, newState: React.SetStateAction<T>): void => {
    const entry = readEntry()

    // Parsed first: `readPersistedValue` treats an entry it cannot read as empty, as a mount must, logs it,
    // and the updater would then run on the fallback before the write throws.
    parsePersistedEntry(entry)

    const currentValue = readPersistedValue<T>(record.key, record.initialValue, entry).value
    const newValue = getNewValue<T>(newState, currentValue)

    storage.set({ [safeStorageKey]: getNewItem<T>(record.key, readEntry(), newValue) })
  }

  const usePersistedState = <T>(key: string, initialValue: T): UsePersistedState<T> => {
    // Read once per key visit: the hook renders on every update of its consumer, and storage stays out of
    // that path. If React drops the cache, the read repeats, but once the state has caught up with the key
    // the hook shows the state's record, so the new one renews neither the setter, the subscription nor
    // `latestValue`; no test reaches that case. A render React discards takes its record with it, unless a
    // setter escapes it (#992).
    // biome-ignore lint/correctness/useExhaustiveDependencies: the initial value is taken with its key only; consumers pass inline objects that are new on every render.
    const keyRecord = useMemo(() => createKeyRecord(key, initialValue), [key])
    const [state, dispatch] = useReducer(reduceHeldValue<T>, keyRecord, toHeldValue)

    // Until the key change commits, the state still holds the previous key, and the render shows the new
    // key's record with the value last applied to it: the read, or one a setter called during this very
    // render applied, as React's pattern of adjusting state while rendering does. Once caught up, the record
    // comes from `state`, not the memo. `shownRecord.key` is always the `key` passed in.
    const isStateBehindKey = state.record.key !== key
    const { record: shownRecord, value } = isStateBehindKey ? toHeldValue(keyRecord) : state

    // The record the hook's commit effect last processed, seeded with the mount render's record before any
    // effect runs; setters choose their target from it. It runs ahead of `state` from that effect until the
    // render its dispatch causes, and behind the render being committed for layout effects that run before
    // the hook's own in that commit, or for the whole layout phase where the effect is passive (#991).
    const committedRecord = useRef(shownRecord)

    // While true, no change is reported to the record. The effect is passive, as the subscription is: a layout effect
    // would clear this before the hook listens again. It is not the subscription's own effect, because that one also
    // stops for a moment when an open component changes its key. It is false before the effects first run, though
    // nothing is reported then either: an updater given in that time misses what others have stored.
    const isUnmountedOrHidden = useRef(false)

    useEffect(() => {
      isUnmountedOrHidden.current = false

      return () => {
        isUnmountedOrHidden.current = true
      }
    }, [])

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

    const applyValue = useCallback((target: KeyRecord<T>, newValue: T, source: ValueSource): void => {
      target.latestValue = newValue
      target.valueSource.current = source

      dispatch({ kind: 'value', record: target, value: newValue })
    }, [])

    const applyReportedValue = useCallback(
      (newValue: T, source: ValueSource): void => applyValue(shownRecord, newValue, source),
      [shownRecord, applyValue],
    )

    const setPersistedState = useCallback(
      (newState: React.SetStateAction<T>): void => {
        const setterRecord = shownRecord
        const target = findSetterTarget(setterRecord, committedRecord.current)

        if (target.kind === 'uncommitted') {
          writeUncommittedKey(target.record, newState)

          return
        }

        const { record } = target

        // For updaters only: this read throws on an entry it cannot read, and a plain value has to be kept even then.
        const missedChange = isUnmountedOrHidden.current && isFunction(newState) ? readMissedChange(record) : undefined
        const newValue = getNewValue<T>(newState, missedChange ? missedChange.value : record.latestValue)
        // Keeps the item known so far, because the write can fail.
        const source: ValueSource = { from: 'caller', serialized: record.valueSource.current.serialized }

        // `pending` and `committed` act alike: the value is applied to the target record and dispatched. For
        // a pending one the reducer drops the value, but the dispatch still makes React run again a render
        // that called this setter, which then shows the value from the record.
        //
        // Applied before the write reads the entry, so a failing read or write keeps the optimistic value, as the
        // README promises; `writeUncommittedKey` reads first, and says why.
        applyValue(record, newValue, source)

        writeValue(record, newValue, source, isUnmountedOrHidden.current)
      },
      [shownRecord, applyValue],
    )

    // The `initialValue` passed now, not the record's; see `KeyRecord`.
    useStorageHandler<T>(
      shownRecord.key,
      safeStorageKey,
      applyReportedValue,
      storage,
      initialValue,
      shownRecord.valueSource,
      readEntry,
    )

    return [value, setPersistedState]
  }

  return [usePersistedState, clear]
}
