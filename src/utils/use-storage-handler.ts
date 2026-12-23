import type React from 'react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { StorageChange, StorageChangeEvent } from '../@types/storage'
import isFunction from '@plq/is/is-function'
import type { ParseEntry, PersistedEntry } from './parse-persisted-entry'
import { isOmittedFromEntry } from './get-new-item'
import { INITIAL_SOURCE, isSameStoredSource, readStoredItem, type ValueSource } from './get-persisted-value'
import type { KeyRecord, VisitRun } from './use-key-record-state'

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
  record: KeyRecord<T>,
  entry: string,
  applyValue: ApplyValue<T>,
  parseEntry: ParseEntry,
): StoredValue<T>['status'] {
  const stored = readStoredValue<T>(record.key, entry, parseEntry)

  if (stored.status !== 'stored') return stored.status

  // Every write rewrites the whole entry, so most changes leave this item as it was. Decoding it
  // again would hand consumers a new identity for the same value and wake every effect keyed on it.
  if (!isSameStoredSource(record.valueSource, stored.source)) applyValue(stored.value, stored.source)

  return stored.status
}

function createStorageHandler<T>(
  record: KeyRecord<T>,
  applyValue: ApplyValue<T>,
  latestInitialValue: React.RefObject<T | (() => T)>,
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

      applyStoredEntry<T>(record, change.newValue, applyValue, parseEntry)
    }
  }
}

/**
 * Whether storage held the value the hook shows. A `'caller'` value landed, because a failed write rolls it back. But
 * JSON may have omitted it from the entry, as it omits `undefined`.
 */
function hasBeenStored({ key, valueSource, latestValue }: KeyRecord<unknown>): boolean {
  if (valueSource.from !== 'caller') return valueSource.from === 'storage'

  return !isOmittedFromEntry(key, latestValue)
}

/**
 * Catches up with a change made while the hook did not listen, such as one between its render and its subscription.
 */
function reconcileEntry<T>(
  record: KeyRecord<T>,
  entry: string | undefined,
  applyValue: ApplyValue<T>,
  latestInitialValue: React.RefObject<T | (() => T)>,
  parseEntry: ParseEntry,
): void {
  if (entry !== undefined) {
    const status = applyStoredEntry<T>(record, entry, applyValue, parseEntry)

    // The entry can lack the key because JSON omitted this hook's own value. A value that storage held has left it since.
    if (status === 'absent' && hasBeenStored(record)) applyInitialValue(applyValue, latestInitialValue)

    return
  }

  // A set writes the entry even when JSON omits its value, so a missing entry was removed, or an inert adapter discarded
  // the set. Either way a stored or a set value resets. A hook that shows an initial value, from its start or from a
  // reset, keeps it, even when `initialValue` has changed since.
  if (record.valueSource.from !== 'initial') applyInitialValue(applyValue, latestInitialValue)
}

interface StorageHandlerOptions {
  /** The definition's parser, so hooks that share an entry parse it once. */
  parseEntry: ParseEntry
  /**
   * The change event of an entry feed, which the hook subscribes to. A feed delivers the changes of its own entry
   * only. The handler applies every change it gets, so the feed must be the feed of the hook's entry.
   */
  changes: StorageChangeEvent
  /**
   * Reads the entry, for a hook that read it during render. The subscription starts later than that render, so the
   * hook reads the entry again just before it subscribes.
   */
  readEntry?: () => string | undefined
  /**
   * Gets each run as it opens. The hook already listens by then, so it hears of a change that a read started here
   * misses. It must keep its identity during a visit, because a new function ends the run and opens another.
   */
  onRunOpen?: (run: VisitRun) => void
}

/**
 * Keeps a hook in step with changes to its entry, and holds a run open on `record` while the hook listens.
 * `applyValue` must keep its identity during a visit, as `onRunOpen` must. It must store the source it gets in
 * `record.valueSource`, because the handler compares each stored item with that source. The run ends when `<Activity>`
 * hides the hook, when it unmounts, when it starts another visit and when it gets other `changes`.
 */
export default function useStorageHandler<T>(
  record: KeyRecord<T>,
  applyValue: ApplyValue<T>,
  initialValue: T | (() => T),
  options: StorageHandlerOptions,
): void {
  // Destructured so the effect depends on the members, not on the object callers pass anew on every render.
  const { parseEntry, changes, readEntry, onRunOpen } = options
  const latestInitialValue = useRef(initialValue)

  // An abandoned render must not change the fallback observed by the active listener.
  useLayoutEffect(() => {
    latestInitialValue.current = initialValue
  }, [initialValue])

  useEffect(() => {
    // Before subscribing, as React's own external-store shim does: a read that throws ends the effect
    // before it returns its cleanup, so a listener added first would never be removed. Nothing can run
    // between this synchronous read and the subscription below.
    if (readEntry) reconcileEntry<T>(record, readEntry(), applyValue, latestInitialValue, parseEntry)

    const handleStorage = createStorageHandler<T>(record, applyValue, latestInitialValue, parseEntry)
    const run: VisitRun = { isActive: true }
    // The record's readers see `run` as read-only.
    const opened: { run: VisitRun | undefined } = record

    changes.addListener(handleStorage)
    opened.run = run
    onRunOpen?.(run)

    return () => {
      // First, so a `removeListener` that throws cannot leave the run open.
      run.isActive = false
      changes.removeListener(handleStorage)
    }
  }, [record, changes, applyValue, readEntry, parseEntry, onRunOpen])
}
