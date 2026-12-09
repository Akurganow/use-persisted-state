import type React from 'react'
import isFunction from '@plq/is/is-function'
import parsePersistedEntry, { hasOwnPersistedKey, type PersistedEntry } from './parse-persisted-entry'

/**
 * Where the value a hook holds came from. A stored item is identified by its serialization, because
 * every read decodes it into a new object: comparing serializations is what tells an event that left
 * the item untouched from one that changed it.
 */
export type ValueSource = { from: 'storage'; serialized: string } | { from: 'initial' } | { from: 'caller' }

export const INITIAL_SOURCE: ValueSource = { from: 'initial' }

export const CALLER_SOURCE: ValueSource = { from: 'caller' }

/** The source of a value read from storage; its serialization is the item's identity. */
export function storedSource(value: unknown): ValueSource {
  return { from: 'storage', serialized: JSON.stringify(value) }
}

/** Whether both describe one stored item, so applying `reported` would only change the value's identity. */
export function isSameStoredSource(current: ValueSource | undefined, reported: ValueSource): boolean {
  return current?.from === 'storage' && reported.from === 'storage' && current.serialized === reported.serialized
}

export interface PersistedValue<T> {
  value: T
  source: ValueSource
}

/** Resolves a hook's starting value by key presence, so a persisted `null` is not mistaken for an absence. */
export function readPersistedValue<T>(key: string, initialValue: T | (() => T), persist?: string): PersistedValue<T> {
  let initialPersist: PersistedEntry

  try {
    initialPersist = parsePersistedEntry(persist)
  } catch (err) {
    // A shared backend can hold a foreign or truncated entry, so a parse failure must not stop the mount.
    console.error("use-persisted-state: Can't parse value from storage", err)

    initialPersist = {}
  }

  const resolvedInitialValue = isFunction(initialValue) ? initialValue() : initialValue

  if (hasOwnPersistedKey(initialPersist, key)) {
    const value = initialPersist[key]

    return { value: value as T, source: storedSource(value) }
  }

  return { value: resolvedInitialValue, source: INITIAL_SOURCE }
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

  const persisted = parsePersistedEntry(entry)

  if (hasOwnPersistedKey(persisted, key)) return newState(persisted[key] as T)

  return newState(isFunction(initialValue) ? initialValue() : initialValue)
}
