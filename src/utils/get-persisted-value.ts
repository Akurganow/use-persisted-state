import type React from 'react'
import isFunction from '@plq/is/is-function'
import parsePersistedEntry, { hasOwnPersistedKey, type ParseEntry, type PersistedEntry } from './parse-persisted-entry'

/**
 * Where the value a hook holds came from. A stored item is identified by its serialization, because
 * reading a changed entry decodes every item in it into a new object. Comparing serializations tells an
 * event that left the item untouched from one that changed it.
 */
export type ValueSource = { from: 'storage'; serialized: string } | { from: 'initial' } | { from: 'caller' }

export const INITIAL_SOURCE: ValueSource = { from: 'initial' }

export const CALLER_SOURCE: ValueSource = { from: 'caller' }

// All hooks of a definition share one parsed entry object. Weak, so the cached sources go with that entry once the
// parser replaces it.
const sourcesByEntry = new WeakMap<PersistedEntry, Map<string, ValueSource>>()

/**
 * Reads the item stored under `key` in `entry`, or `undefined` when `entry` has no such own key. Hooks that read one
 * entry object get one source object for the item. A value mutated in place, which the README forbids, keeps the source
 * of the unmutated item. That source no longer describes the value.
 */
export function readStoredItem(entry: PersistedEntry, key: string): PersistedValue<unknown> | undefined {
  if (!hasOwnPersistedKey(entry, key)) return undefined

  let itemSources = sourcesByEntry.get(entry)

  if (itemSources === undefined) {
    itemSources = new Map()
    sourcesByEntry.set(entry, itemSources)
  }

  let source = itemSources.get(key)

  if (source === undefined) {
    source = { from: 'storage', serialized: JSON.stringify(entry[key]) }
    itemSources.set(key, source)
  }

  return { value: entry[key], source }
}

/** Whether both describe one stored item, so applying `reported` would only change the value's identity. */
export function isSameStoredSource(current: ValueSource | undefined, reported: ValueSource): boolean {
  return current?.from === 'storage' && reported.from === 'storage' && current.serialized === reported.serialized
}

export interface PersistedValue<T> {
  value: T
  source: ValueSource
}

// Resolves `initialValue` even when the entry holds the key: the README says the hook calls an `initialValue`
// function whenever it starts on a key.
function pickPersistedValue<T>(key: string, initialValue: T | (() => T), persisted: PersistedEntry): PersistedValue<T> {
  const resolvedInitialValue = isFunction(initialValue) ? initialValue() : initialValue

  const stored = readStoredItem(persisted, key)

  if (stored !== undefined) return stored as PersistedValue<T>

  return { value: resolvedInitialValue, source: INITIAL_SOURCE }
}

/**
 * Decodes a hook's value by key presence, so a persisted `null` is not mistaken for an absence.
 * An entry that does not parse, or parses to something other than an object, throws.
 */
export function decodePersistedValue<T>(
  key: string,
  initialValue: T | (() => T),
  persist: string | undefined,
  parseEntry: ParseEntry,
): PersistedValue<T> {
  return pickPersistedValue<T>(key, initialValue, parseEntry(persist))
}

/**
 * Resolves a hook's starting value as `decodePersistedValue` does. A broken entry gives `initialValue`, and
 * the entry is logged on `console.error`. The default parser serves callers of the `lib/utils` path.
 */
export function readPersistedValue<T>(
  key: string,
  initialValue: T | (() => T),
  persist?: string,
  parseEntry: ParseEntry = parsePersistedEntry,
): PersistedValue<T> {
  let persisted: PersistedEntry

  // Only the parse is caught: an `initialValue` function that throws is the caller's error, not a broken entry.
  try {
    persisted = parseEntry(persist)
  } catch (err) {
    // A shared backend can hold a foreign or truncated entry, so a parse failure must not stop the mount.
    console.error("use-persisted-state: Can't parse value from storage", err)

    persisted = {}
  }

  return pickPersistedValue<T>(key, initialValue, persisted)
}

/** The value alone, for callers of the `lib/utils/get-persisted-value` path, which stays resolvable. */
export default function getPersistedValue<T>(key: string, initialValue: T | (() => T), persist?: string): T {
  return readPersistedValue<T>(key, initialValue, persist).value
}

/** An update with no base in memory; unlike `readPersistedValue`, a broken entry throws and `initialValue` stays lazy. */
export function resolveStoredUpdate<T>(
  key: string,
  initialValue: T | (() => T),
  newState: React.SetStateAction<T>,
  entry: string | undefined,
): T {
  if (!isFunction(newState)) return newState

  // Parsed afresh, not through the definition's shared parser, so an updater that mutates its argument changes no hook.
  const persisted = parsePersistedEntry(entry)

  if (hasOwnPersistedKey(persisted, key)) return newState(persisted[key] as T)

  return newState(isFunction(initialValue) ? initialValue() : initialValue)
}
