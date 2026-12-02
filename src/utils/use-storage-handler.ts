import type React from 'react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { AsyncStorage, Storage, StorageChange } from '../@types/storage'
import { isFunction } from '@plq/is'
import parsePersistedEntry, { hasOwnPersistedKey, type PersistedEntry } from './parse-persisted-entry'
import { INITIAL_SOURCE, type ValueSource } from './get-persisted-value'

const useIsomorphicLayoutEffect = typeof globalThis.window === 'undefined' ? useEffect : useLayoutEffect

// A stored `null` is a value, so absence needs a status of its own rather than a `null` value.
type StoredValue<T> = { status: 'stored'; value: T; serialized: string } | { status: 'unavailable' }

type ApplyValue<T> = (value: T, source: ValueSource) => void

function readStoredValue<T>(key: string, entry: string): StoredValue<T> {
  let parsed: PersistedEntry

  try {
    parsed = parsePersistedEntry(entry)
  } catch (err) {
    console.error("use-persisted-state: Can't parse value from storage", err)

    return { status: 'unavailable' }
  }

  if (!hasOwnPersistedKey(parsed, key)) return { status: 'unavailable' }

  const value = parsed[key]

  return { status: 'stored', value: value as T, serialized: JSON.stringify(value) }
}

function applyInitialValue<T>(applyValue: ApplyValue<T>, latestInitialValue: React.RefObject<T | (() => T)>): void {
  const declaredInitialValue = latestInitialValue.current
  const initialValue = isFunction(declaredInitialValue) ? declaredInitialValue() : declaredInitialValue

  applyValue(initialValue, INITIAL_SOURCE)
}

function applyStoredEntry<T>(
  itemKey: string,
  entry: string,
  applyValue: ApplyValue<T>,
  valueSource: React.RefObject<ValueSource> | undefined,
): void {
  const stored = readStoredValue<T>(itemKey, entry)

  if (stored.status !== 'stored') return

  const source = valueSource?.current

  // Every write rewrites the whole entry, so most changes leave this item as it was. Decoding it
  // again would hand consumers a new identity for the same value and wake every effect keyed on it.
  if (source?.from === 'storage' && source.serialized === stored.serialized) return

  applyValue(stored.value, { from: 'storage', serialized: stored.serialized })
}

function createStorageHandler<T>(
  itemKey: string,
  storageKey: string,
  applyValue: ApplyValue<T>,
  latestInitialValue: React.RefObject<T | (() => T)>,
  valueSource: React.RefObject<ValueSource> | undefined,
) {
  return (changes: { [key: string]: StorageChange }): void => {
    for (const [key, change] of Object.entries(changes)) {
      if (key !== storageKey) continue

      if (change.newValue === null || change.newValue === undefined) {
        // Applied every time: the listener cannot prove the current React state
        // already matches, so comparing `oldValue` would skip resets that are needed.
        applyInitialValue(applyValue, latestInitialValue)
        continue
      }

      applyStoredEntry<T>(itemKey, change.newValue, applyValue, valueSource)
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
): void {
  if (entry !== undefined) {
    applyStoredEntry<T>(itemKey, entry, applyValue, valueSource)

    return
  }

  // Unlike a removal event, absence here is no proof that anything was removed: a hook already
  // showing its initial value would only be handed a new identity of it.
  if (valueSource.current.from !== 'initial') applyInitialValue(applyValue, latestInitialValue)
}

/**
 * Keeps a hook in step with changes to its entry. `valueSource` must describe the value the hook holds,
 * which an `applyValue` that checks a change first updates later than it is called; without it every
 * stored change is applied, as before values were tracked by source, which keeps five-argument callers
 * of the `lib/utils` path working. Pass `readEntry` when the hook read the entry during render: the
 * subscription starts later, so it reads again.
 */
export default function useStorageHandler<T>(
  key: string,
  storageKey: string,
  applyValue: ApplyValue<T>,
  storage: AsyncStorage | Storage,
  initialValue: T | (() => T),
  valueSource?: React.RefObject<ValueSource>,
  readEntry?: () => string | undefined,
): void {
  const latestInitialValue = useRef(initialValue)

  // An abandoned render must not change the fallback observed by the active listener.
  useIsomorphicLayoutEffect(() => {
    latestInitialValue.current = initialValue
  }, [initialValue])

  useEffect(() => {
    // Before subscribing, as React's own external-store shim does: a read that throws ends the effect
    // before it returns its cleanup, so a listener added first would never be removed. Nothing can run
    // between this synchronous read and the subscription below.
    if (readEntry && valueSource) {
      reconcileEntry<T>(key, readEntry(), applyValue, latestInitialValue, valueSource)
    }

    const handleStorage = createStorageHandler<T>(key, storageKey, applyValue, latestInitialValue, valueSource)

    storage.onChanged.addListener(handleStorage)

    return () => {
      if (storage.onChanged.hasListener(handleStorage)) {
        storage.onChanged.removeListener(handleStorage)
      }
    }
  }, [key, storage.onChanged, storageKey, applyValue, valueSource, readEntry])
}
