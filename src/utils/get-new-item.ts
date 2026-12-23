import parsePersistedEntry from './parse-persisted-entry'

/**
 * Merges `newValue` under `key` into the shared entry and serializes the result.
 *
 * A parse failure propagates: the caller owns an entry this must not rebuild.
 */
export default function getNewItem<T>(key: string, persistedItem: string | undefined, newValue: T): string {
  // Parsed afresh, not through a definition's shared parser, so a value a hook mutated in place never reaches storage.
  const persist = parsePersistedEntry(persistedItem)

  // Spread and a computed key define own properties; assigning instead would lose
  // a sibling hook's `__proto__` key. See PersistedEntry.
  const entry: Record<string, unknown> = { ...persist, [key]: newValue }

  // `JSON.stringify` would serialize what a `toJSON` function returns in place of the whole entry, and every sibling
  // key would be lost. JSON omits a function under any other key, so this one is omitted too. `typeof` is the test
  // `JSON.stringify` applies, so async and generator functions are caught as well.
  if (typeof entry.toJSON === 'function') delete entry.toJSON

  return JSON.stringify(entry)
}

/** Whether `getNewItem` leaves `key` out of the entry for `value`, as JSON omits `undefined`. */
export function isOmittedFromEntry(key: string, value: unknown): boolean {
  return getNewItem(key, undefined, value) === '{}'
}
