import parsePersistedEntry, { type PersistedEntry } from './parse-persisted-entry'

/** Serializes `persist` with `newValue` under `key`, for a caller that has parsed the entry already. */
export function mergeIntoEntry<T>(persist: PersistedEntry, key: string, newValue: T): string {
  // Spread and a computed key define own properties; assigning instead would lose
  // a sibling hook's `__proto__` key. See PersistedEntry.
  return JSON.stringify({ ...persist, [key]: newValue })
}

/**
 * Merges `newValue` under `key` into the shared entry and serializes the result.
 *
 * A parse failure propagates: the caller owns an entry this must not rebuild.
 */
export default function getNewItem<T>(key: string, persistedItem: string | undefined, newValue: T): string {
  return mergeIntoEntry(parsePersistedEntry(persistedItem), key, newValue)
}
