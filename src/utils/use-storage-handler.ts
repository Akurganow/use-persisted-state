import type React from 'react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { AsyncStorage, Storage, StorageChange, StorageChangeEvent } from '../@types/storage'
import isFunction from '@plq/is/is-function'
import parsePersistedEntry, { type ParseEntry, type PersistedEntry } from './parse-persisted-entry'
import { INITIAL_SOURCE, isSameStoredSource, readStoredItem, type ValueSource } from './get-persisted-value'
import { markHookListener } from './change-notifier'

/**
 * Why the subscription skipped a reported change: `'unchanged'` when the item matches the held value, `'absent'` when
 * the entry lacks the item, and `'unparseable'` when the entry does not parse.
 */
export type SkipReason = 'unchanged' | 'absent' | 'unparseable'

// A stored `null` is a value, so absence needs a status of its own rather than a `null` value.
type StoredValue<T> = { status: 'stored'; value: T; source: ValueSource } | { status: Exclude<SkipReason, 'unchanged'> }

/**
 * `isOwnWrite` tells a change the definition delivered for its own write from a report, as `EntryFeed` explains. It is
 * given only to a hook that passes `options.isOwnWrite`, so `lib/utils` callers keep their two arguments.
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
  valueSource: React.RefObject<ValueSource> | undefined,
  parseEntry: ParseEntry,
): 'applied' | SkipReason {
  const stored = readStoredValue<T>(itemKey, entry, parseEntry)

  if (stored.status !== 'stored') return stored.status

  // Every write rewrites the whole entry, so most changes leave this item as it was. Decoding it
  // again would hand consumers a new identity for the same value and wake every effect keyed on it.
  if (isSameStoredSource(valueSource?.current, stored.source)) return 'unchanged'

  applyValue(stored.value, stored.source)

  return 'applied'
}

function createStorageHandler<T>(
  itemKey: string,
  entryKey: string,
  applyValue: ApplyValue<T>,
  latestInitialValue: React.RefObject<T | (() => T)>,
  valueSource: React.RefObject<ValueSource> | undefined,
  parseEntry: ParseEntry,
  onSkippedReport: ((reason: SkipReason, change: StorageChange) => void) | undefined,
  isOwnWrite: ((change: StorageChange) => boolean) | undefined,
) {
  // Invariant the entry feed relies on: a change with a `newValue` never throws here. The parse runs inside a catch.
  // The sync hook's `applyValue` only records state. The async hook's either starts a read and catches its rejection,
  // or confirms an own write and replays the pending sets. The replay catches what an updater throws. The async hook's
  // `onSkippedReport` counts, and may start a read as `applyValue` does. Nothing here writes, so a feed's delivery
  // never reaches the notifier's limit of 100 changes. Only a removal calls user code: a functional initial value,
  // which may throw.
  return (changes: { [key: string]: StorageChange }): void => {
    for (const [key, change] of Object.entries(changes)) {
      if (key !== entryKey) continue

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

      if (outcome !== 'applied') onSkippedReport?.(outcome, change)
    }
  }
}

/**
 * Catches up with a change made after the render that read `entry` and before the subscription
 * existed, which no listener received.
 */
function reconcileEntry<T>(
  itemKey: string,
  entry: string | undefined,
  applyValue: ApplyValue<T>,
  latestInitialValue: React.RefObject<T | (() => T)>,
  valueSource: React.RefObject<ValueSource>,
  parseEntry: ParseEntry,
): void {
  if (entry !== undefined) {
    applyStoredEntry<T>(itemKey, entry, applyValue, valueSource, parseEntry)

    return
  }

  // Unlike a removal event, absence here is no proof that anything was removed: a hook already
  // showing its initial value would only be handed a new identity of it.
  if (valueSource.current.from !== 'initial') applyInitialValue(applyValue, latestInitialValue)
}

interface StorageHandlerOptions {
  /** The definition's parser, so hooks that share an entry parse it once. */
  parseEntry?: ParseEntry
  /**
   * Called with the reason and the change for each reported change of the entry that the subscription does not hand
   * to `applyValue`. A removal never calls it, because the subscription always applies one.
   */
  onSkippedReport?: (reason: SkipReason, change: StorageChange) => void
  /**
   * The definition's entry feed, which the hooks subscribe to. Without it the subscription goes to `storage.onChanged`,
   * as `lib/utils` callers expect.
   */
  changes?: StorageChangeEvent
  /** The feed's test for a change it delivered for its own definition's write, passed on to `applyValue`. */
  isOwnWrite?: (change: StorageChange) => boolean
}

/**
 * Keeps a hook in step with changes to its entry. `valueSource` must describe the value the hook holds,
 * which an `applyValue` that checks a change first updates later than it is called; without it every
 * stored change is applied, as before values were tracked by source, which keeps five-argument callers
 * of the `lib/utils` path working. Pass `readEntry` when the hook read the entry during render: the
 * subscription starts later, so it reads again. `options` carries the definition's `parseEntry`, `onSkippedReport` and
 * the `changes` event that delivers the definition's own writes.
 * The asynchronous hook uses `onSkippedReport` to drop a report check that a skipped report overtook. It also uses
 * it to make its load read again when such a report overtook what the load read, and to check a report of the item it
 * holds while a write of its definition is under way.
 */
export default function useStorageHandler<T>(
  key: string,
  entryKey: string,
  applyValue: ApplyValue<T>,
  storage: AsyncStorage | Storage,
  initialValue: T | (() => T),
  valueSource?: React.RefObject<ValueSource>,
  readEntry?: () => string | undefined,
  options: StorageHandlerOptions = {},
): void {
  // Destructured so the effect depends on the members, not on the object callers pass anew on every render.
  const { parseEntry = parsePersistedEntry, onSkippedReport, changes = storage.onChanged, isOwnWrite } = options
  const latestInitialValue = useRef(initialValue)

  // An abandoned render must not change the fallback observed by the active listener.
  useLayoutEffect(() => {
    latestInitialValue.current = initialValue
  }, [initialValue])

  useEffect(() => {
    // Before subscribing, as React's own external-store shim does: a read that throws ends the effect
    // before it returns its cleanup, so a listener added first would never be removed. Nothing can run
    // between this synchronous read and the subscription below.
    if (readEntry && valueSource) {
      reconcileEntry<T>(key, readEntry(), applyValue, latestInitialValue, valueSource, parseEntry)
    }

    const handleStorage = createStorageHandler<T>(
      key,
      entryKey,
      applyValue,
      latestInitialValue,
      valueSource,
      parseEntry,
      onSkippedReport,
      isOwnWrite,
    )

    // Without `changes`, a bundled adapter's notifier delivers to a marked listener before its other listeners. A
    // custom adapter ignores the mark. On a feed the mark changes nothing: every listener of a feed is a hook's.
    markHookListener(handleStorage)
    changes.addListener(handleStorage)

    return () => changes.removeListener(handleStorage)
  }, [key, changes, entryKey, applyValue, valueSource, readEntry, parseEntry, onSkippedReport, isOwnWrite])
}
