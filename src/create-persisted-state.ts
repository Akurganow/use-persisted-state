import type React from 'react'
import { useCallback, useMemo, useReducer, useRef } from 'react'

import type { Storage } from './@types/storage'
import type { PersistedState, UsePersistedState } from './@types/hook'

import useStorageHandler from './utils/use-storage-handler'
import useIsomorphicLayoutEffect from './utils/use-isomorphic-layout-effect'
import getNewValue from './utils/get-new-value'
import getNewItem from './utils/get-new-item'
import parsePersistedEntry from './utils/parse-persisted-entry'
import { CALLER_SOURCE, readPersistedValue, type ValueSource } from './utils/get-persisted-value'

/**
 * What a hook knows about one visit to a key: each key change creates a new record, read from storage
 * once. Its fields change only outside render. `initialValue` is kept as given, a function included, so
 * that a fallback for this key resolves it afresh, as the read did, instead of reusing that one result.
 */
interface KeyRecord<T> {
  key: string
  // Orders records by creation, so a setter can tell the visit being committed from an earlier one.
  seq: number
  // Belongs to this key: a later render may pass another one along with another key.
  initialValue: T | (() => T)
  // Updater functions must resolve against the last value set or reported, not the render closure's.
  latestValue: T
  // Boxed because `useStorageHandler` reads it as a ref.
  valueSource: { current: ValueSource }
}

/** What the reducer holds: a record of the key it was last committed for, and that key's value. */
interface HeldValue<T> {
  record: KeyRecord<T>
  value: T
}

type HeldAction<T> = { kind: 'key' | 'value'; record: KeyRecord<T>; value: T }

/**
 * A key action brings the record of the render that committed it with the value last set or reported for
 * it. A value lands only on the key the state holds, whichever visit's setter sent it. Neither depends on
 * an update made during render, so React may rebase both over a pending lower-priority update.
 */
function reduceHeldValue<T>(current: HeldValue<T>, action: HeldAction<T>): HeldValue<T> {
  if (action.kind === 'key') return { record: action.record, value: action.value }

  // Dropped for any key but the one the state holds:
  // 1. a setter returned for a key this hook has moved away from must not reach what the new key shows;
  // 2. nor may a late report from that key's subscription;
  // 3. a value for a key the hook is moving to, set before the key commit, is shown from its record while
  //    the change is pending and travels with the key action the hook's layout effect dispatches.
  if (action.record.key !== current.record.key) return current

  // Returning the same state is what lets React skip rendering children and running effects.
  if (Object.is(current.value, action.value)) return current

  return { record: current.record, value: action.value }
}

type SetterTarget<T> = { kind: 'pending' | 'committed' | 'uncommitted'; record: KeyRecord<T> }

/**
 * What a setter returned for `setterRecord` acts on; every record named here has `setterRecord.key`.
 * - `pending`: a record newer than the committed one, taken for the visit being committed, between its
 *   render and its layout effect, as when a child's layout effect calls the setter in the commit that
 *   changes the key. The rule is approximate: a setter from a render React discarded that escapes through
 *   a ref is newer as well (#992).
 * - `committed`: the committed record, for a setter of the committed key, kept from any visit of it.
 * - `uncommitted`: the setter's own record, for a key the hook has not committed. A setter kept from an
 *   earlier visit and called from a child's layout effect in the commit that returns to its key lands here
 *   too, as the hook still records the previous key (#991).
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

  // Reads the key from storage and starts a record of this visit to it.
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

  const holdRecord = <T>(record: KeyRecord<T>): HeldValue<T> => ({ record, value: record.latestValue })

  /**
   * Writes a key the hook has not committed. Nothing in memory follows that key, so an updater starts
   * from what storage holds for it, or from the initial value given with it, and nothing set here reaches
   * what the hook shows.
   */
  const writeUncommittedKey = <T>(record: KeyRecord<T>, newState: React.SetStateAction<T>): void => {
    const entry = readEntry()

    // Parsed first so that an entry the library cannot read throws here, once, as a write does.
    parsePersistedEntry(entry)

    const currentValue = readPersistedValue<T>(record.key, record.initialValue, entry).value

    storage.set({ [safeStorageKey]: getNewItem<T>(record.key, entry, getNewValue<T>(newState, currentValue)) })
  }

  const usePersistedState = <T>(key: string, initialValue: T): UsePersistedState<T> => {
    // Read once per key visit: the hook renders on every update of its consumer, and storage stays out of
    // that path. If React drops the cache, only that render's read repeats; a render React discards takes
    // its record with it.
    // biome-ignore lint/correctness/useExhaustiveDependencies: the initial value is taken with its key only; consumers pass inline objects that are new on every render.
    const keyRecord = useMemo(() => createKeyRecord(key, initialValue), [key])
    const [state, dispatch] = useReducer(reduceHeldValue<T>, keyRecord, holdRecord)

    // Until the key change commits, the state still holds the previous key, and the render shows the new
    // key's record with the value last applied to it: the read, or one a setter called during this very
    // render applied, as React's pattern of adjusting state while rendering does. Only setters of this
    // render and of its commit reach that record before the key commits. `shownRecord.key` is always the
    // `key` passed in.
    const isKeyChangePending = state.record.key !== key
    const { record: shownRecord, value } = isKeyChangePending ? holdRecord(keyRecord) : state

    // The record of the last render React committed, which a setter called later acts through.
    const committedRecord = useRef(shownRecord)

    // The key change is committed here, as an ordinary update, rather than set while rendering: React
    // keeps an update made during render only while nothing of lower priority is pending, and replays
    // later updates on a state that predates it. The value is read now, not at render, so one a child's
    // layout effect set for the new key in this commit is carried into the state. Where there is no
    // `window`, this runs as a passive effect instead (#991).
    useIsomorphicLayoutEffect(() => {
      committedRecord.current = shownRecord

      if (isKeyChangePending) dispatch({ kind: 'key', record: shownRecord, value: shownRecord.latestValue })
    }, [shownRecord, isKeyChangePending])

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
        // `shownRecord` is the setter's record: the one of the render that returned it.
        const target = findSetterTarget(shownRecord, committedRecord.current)

        if (target.kind === 'uncommitted') {
          writeUncommittedKey(target.record, newState)

          return
        }

        // `pending` and `committed` act alike: the value is applied to the target record. For a pending one
        // the reducer drops it; the render shows it from the record until the key action carries it into
        // the state.
        const newValue = getNewValue<T>(newState, target.record.latestValue)

        applyValue(target.record, newValue, CALLER_SOURCE)

        storage.set({ [safeStorageKey]: getNewItem<T>(target.record.key, readEntry(), newValue) })
      },
      [shownRecord, applyValue],
    )

    // The hook's `initialValue` argument as passed now, not the record's: a removal resets the hook to what
    // its consumer passes at that time.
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
