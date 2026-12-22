import type React from 'react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { StorageChange, StorageChangeEvent } from '../@types/storage'
import isFunction from '@plq/is/is-function'
import type { ParseEntry, PersistedEntry } from './parse-persisted-entry'
import { isOmittedFromEntry } from './get-new-item'
import { INITIAL_SOURCE, isSameStoredSource, readStoredItem, type ValueSource } from './get-persisted-value'

/**
 * Why the subscription skipped a reported change: `'unchanged'` when the item matches the held value, `'absent'` when
 * the entry lacks the item, and `'unparseable'` when the entry does not parse.
 */
export type SkipReason = 'unchanged' | 'absent' | 'unparseable'

// A stored `null` is a value, so absence needs a status of its own rather than a `null` value.
type StoredValue<T> = { status: 'stored'; value: T; source: ValueSource } | { status: Exclude<SkipReason, 'unchanged'> }

/**
 * `isOwnWrite` tells a change the definition delivered for its own write from a report, as `EntryFeed` explains. It is
 * given only to a hook that passes `options.isOwnWrite`.
 */
type ApplyValue<T> = (value: T, source: ValueSource, isOwnWrite?: boolean) => void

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

/** Returns `'applied'` when it handed the item to `applyValue`, and otherwise why it did not. */
function applyStoredEntry<T>(
  itemKey: string,
  entry: string,
  applyValue: ApplyValue<T>,
  valueSource: React.RefObject<ValueSource>,
  parseEntry: ParseEntry,
): 'applied' | SkipReason {
  const stored = readStoredValue<T>(itemKey, entry, parseEntry)

  if (stored.status !== 'stored') return stored.status

  // Every write rewrites the whole entry, so most changes leave this item as it was. Decoding it
  // again would hand consumers a new identity for the same value and wake every effect keyed on it.
  if (isSameStoredSource(valueSource.current, stored.source)) return 'unchanged'

  applyValue(stored.value, stored.source)

  return 'applied'
}

function createStorageHandler<T>(
  itemKey: string,
  applyValue: ApplyValue<T>,
  latestInitialValue: React.RefObject<T | (() => T)>,
  valueSource: React.RefObject<ValueSource>,
  parseEntry: ParseEntry,
  onSkippedReport: ((reason: SkipReason) => void) | undefined,
  isOwnWrite: ((change: StorageChange) => boolean) | undefined,
) {
  // Invariant the entry feed relies on: a change with a `newValue` never throws here. The parse runs inside a catch.
  // The sync hook's `applyValue` only records state. The async hook's either starts a read and catches its rejection,
  // or confirms an own write and replays the pending sets. The replay catches what an updater throws. The async hook's
  // `onSkippedReport` counts, and may start a read as `applyValue` does. Nothing here writes, so a feed's delivery
  // never reaches the notifier's limit of 100 changes. Only a removal calls user code: a functional initial value,
  // which may throw.
  return (changes: { [key: string]: StorageChange }): void => {
    // The map holds one change, because a feed delivers one change at a time. The `changes` option requires that
    // change to be of the hook's entry.
    for (const change of Object.values(changes)) {
      const applyChangeValue: ApplyValue<T> = isOwnWrite
        ? (value, source) => applyValue(value, source, isOwnWrite(change))
        : applyValue

      if (change.newValue === null || change.newValue === undefined) {
        // Applied every time: the listener cannot prove the current React state
        // already matches, so comparing `oldValue` would skip resets that are needed.
        applyInitialValue(applyChangeValue, latestInitialValue)
        continue
      }

      const outcome = applyStoredEntry<T>(itemKey, change.newValue, applyChangeValue, valueSource, parseEntry)

      if (outcome !== 'applied') onSkippedReport?.(outcome)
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
    const outcome = applyStoredEntry<T>(itemKey, entry, applyValue, valueSource, parseEntry)

    // The entry can lack the key because JSON omitted this hook's own value. A value that storage held has left it since.
    if (outcome === 'absent' && hasBeenStored(itemKey, valueSource.current, heldRecord))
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
  /**
   * Called with the reason for each reported change of the entry that the subscription does not hand to `applyValue`.
   * A removal never calls it, because the subscription always applies one.
   */
  onSkippedReport?: (reason: SkipReason) => void
  /** The feed's test for a change it delivered for its own definition's write, passed on to `applyValue`. */
  isOwnWrite?: (change: StorageChange) => boolean
}

type StorageHandlerOptions = BaseOptions & (CatchUpOptions | { readEntry?: undefined; heldRecord?: undefined })

/**
 * Keeps a hook in step with changes to its entry. `valueSource` must describe the value the hook holds. It may change
 * after `applyValue` returns, and the handler reads it on each change. The `changes` event delivers the own
 * writes of the feed's definition and the storage's reports of the entry.
 * The asynchronous hook uses `onSkippedReport` to drop a report check that a skipped report overtook. It also uses
 * it to make its load read again when such a report overtook what the load read, and to check a report of the item it
 * holds while a write of its definition that changes that item is under way.
 */
export default function useStorageHandler<T>(
  key: string,
  applyValue: ApplyValue<T>,
  initialValue: T | (() => T),
  valueSource: React.RefObject<ValueSource>,
  options: StorageHandlerOptions,
): void {
  // Destructured so the effect depends on the members, not on the object callers pass anew on every render.
  const { parseEntry, changes, readEntry, heldRecord, onSkippedReport, isOwnWrite } = options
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

    const handleStorage = createStorageHandler<T>(
      key,
      applyValue,
      latestInitialValue,
      valueSource,
      parseEntry,
      onSkippedReport,
      isOwnWrite,
    )

    changes.addListener(handleStorage)

    return () => changes.removeListener(handleStorage)
  }, [key, changes, applyValue, valueSource, readEntry, heldRecord, parseEntry, onSkippedReport, isOwnWrite])
}
