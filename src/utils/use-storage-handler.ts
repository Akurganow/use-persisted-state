import type React from 'react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { StorageChange, StorageChangeEvent } from '../@types/storage'
import isFunction from '@plq/is/is-function'
import type { ParseEntry, PersistedEntry } from './parse-persisted-entry'
import { isOmittedFromEntry } from './get-new-item'
import { INITIAL_SOURCE, isSameStoredSource, readStoredItem, type ValueSource } from './get-persisted-value'

// A stored `null` is a value, so absence needs a status of its own rather than a `null` value.
type StoredValue<T> = { status: 'stored'; value: T; source: ValueSource } | { status: 'absent' | 'unparseable' }

type ApplyValue<T> = (value: T, source: ValueSource) => void

function readStoredValue<T>(key: string, entry: string, parseEntry: ParseEntry): StoredValue<T> {
  let parsed: PersistedEntry

  try {
    parsed = parseEntry(entry)
  } catch (err) {
    console.error("use-persisted-state: Can't parse value from storage", err)

    return { status: 'unparseable' }
  }

  const stored = readStoredItem(parsed, key)

  if (stored === undefined) return { status: 'absent' }

  return { status: 'stored', value: stored.value as T, source: stored.source }
}

function applyInitialValue<T>(applyValue: ApplyValue<T>, latestInitialValue: React.RefObject<T | (() => T)>): void {
  const declaredInitialValue = latestInitialValue.current
  const initialValue = isFunction(declaredInitialValue) ? declaredInitialValue() : declaredInitialValue

  applyValue(initialValue, INITIAL_SOURCE)
}

/** Hands the item to `applyValue` unless the hook already holds it, and returns what `entry` says of the item. */
function applyStoredEntry<T>(
  itemKey: string,
  entry: string,
  applyValue: ApplyValue<T>,
  valueSource: React.RefObject<ValueSource>,
  parseEntry: ParseEntry,
): StoredValue<T>['status'] {
  const stored = readStoredValue<T>(itemKey, entry, parseEntry)

  if (stored.status !== 'stored') return stored.status

  // Every write rewrites the whole entry, so most changes leave this item as it was. Decoding it
  // again would hand consumers a new identity for the same value and wake every effect keyed on it.
  if (!isSameStoredSource(valueSource.current, stored.source)) applyValue(stored.value, stored.source)

  return stored.status
}

function createStorageHandler<T>(
  itemKey: string,
  applyValue: ApplyValue<T>,
  latestInitialValue: React.RefObject<T | (() => T)>,
  valueSource: React.RefObject<ValueSource>,
  parseEntry: ParseEntry,
) {
  // Invariant the entry feed relies on: a change with a `newValue` never throws here. The parse runs inside a catch.
  // The sync hook's `applyValue` only records state. The async hook's confirms the value and replays the pending sets,
  // and the replay catches what an updater throws. Nothing here writes, so a feed's delivery never reaches the
  // notifier's limit of 100 changes. Only a removal can throw, because it calls a functional initial value.
  return (changes: { [key: string]: StorageChange }): void => {
    // The map holds one change, because a feed delivers one change at a time. The `changes` option requires that
    // change to be of the hook's entry.
    for (const change of Object.values(changes)) {
      if (change.newValue === null || change.newValue === undefined) {
        // Applied every time: the listener cannot prove the current React state
        // already matches, so comparing `oldValue` would skip resets that are needed.
        applyInitialValue(applyValue, latestInitialValue)
        continue
      }

      applyStoredEntry<T>(itemKey, change.newValue, applyValue, valueSource, parseEntry)
    }
  }
}

/**
 * Whether storage held the value the hook shows. A `'caller'` value landed, because a failed write rolls it back. But
 * JSON may have omitted it from the entry, as it omits `undefined`.
 */
function hasBeenStored(itemKey: string, source: ValueSource, heldRecord: HeldRecord): boolean {
  if (source.from !== 'caller') return source.from === 'storage'

  return !isOmittedFromEntry(itemKey, heldRecord.latestValue)
}

/**
 * Catches up with a change made while the hook did not listen, such as one between its render and its subscription.
 */
function reconcileEntry<T>(
  itemKey: string,
  entry: string | undefined,
  applyValue: ApplyValue<T>,
  latestInitialValue: React.RefObject<T | (() => T)>,
  valueSource: React.RefObject<ValueSource>,
  parseEntry: ParseEntry,
  heldRecord: HeldRecord,
): void {
  if (entry !== undefined) {
    const status = applyStoredEntry<T>(itemKey, entry, applyValue, valueSource, parseEntry)

    // The entry can lack the key because JSON omitted this hook's own value. A value that storage held has left it since.
    if (status === 'absent' && hasBeenStored(itemKey, valueSource.current, heldRecord))
      applyInitialValue(applyValue, latestInitialValue)

    return
  }

  // A set writes the entry even when JSON omits its value, so a missing entry was removed, or an inert adapter discarded
  // the set. Either way a stored or a set value resets. A hook that shows an initial value, from its start or from a
  // reset, keeps it, even when `initialValue` has changed since.
  if (valueSource.current.from !== 'initial') applyInitialValue(applyValue, latestInitialValue)
}

/** The record that owns `valueSource`. Passed whole, because `latestValue` changes in place and the effect reads it live. */
interface HeldRecord {
  readonly latestValue: unknown
}

/** For a hook that read the entry during render. */
interface CatchUpOptions {
  /** The subscription starts later than that render, so the hook reads the entry again just before it subscribes. */
  readEntry: () => string | undefined
  /** Holds the value to test for omission by JSON when the entry lacks its key. */
  heldRecord: HeldRecord
}

interface BaseOptions {
  /** The definition's parser, so hooks that share an entry parse it once. */
  parseEntry: ParseEntry
  /**
   * The change event of an entry feed, which the hook subscribes to. A feed delivers the changes of its own entry
   * only. The handler applies every change it gets, so the feed must be the feed of the hook's entry.
   */
  changes: StorageChangeEvent
}

type StorageHandlerOptions = BaseOptions & (CatchUpOptions | { readEntry?: undefined; heldRecord?: undefined })

/**
 * Keeps a hook in step with changes to its entry. `valueSource` must describe the value the hook holds. It may change
 * after `applyValue` returns, and the handler reads it on each change.
 */
export default function useStorageHandler<T>(
  key: string,
  applyValue: ApplyValue<T>,
  initialValue: T | (() => T),
  valueSource: React.RefObject<ValueSource>,
  options: StorageHandlerOptions,
): void {
  // Destructured so the effect depends on the members, not on the object callers pass anew on every render.
  const { parseEntry, changes, readEntry, heldRecord } = options
  const latestInitialValue = useRef(initialValue)

  // An abandoned render must not change the fallback observed by the active listener.
  useLayoutEffect(() => {
    latestInitialValue.current = initialValue
  }, [initialValue])

  useEffect(() => {
    // Before subscribing, as React's own external-store shim does: a read that throws ends the effect
    // before it returns its cleanup, so a listener added first would never be removed. Nothing can run
    // between this synchronous read and the subscription below.
    if (readEntry)
      reconcileEntry<T>(key, readEntry(), applyValue, latestInitialValue, valueSource, parseEntry, heldRecord)

    const handleStorage = createStorageHandler<T>(key, applyValue, latestInitialValue, valueSource, parseEntry)

    changes.addListener(handleStorage)

    return () => changes.removeListener(handleStorage)
  }, [key, changes, applyValue, valueSource, readEntry, heldRecord, parseEntry])
}
