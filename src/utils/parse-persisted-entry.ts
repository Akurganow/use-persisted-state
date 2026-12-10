import isObject from '@plq/is/is-object'

/**
 * A parsed shared entry. Copy one only by spread or a computed key: `Object.assign`
 * and plain assignment reach the `__proto__` accessor on `Object.prototype`, which
 * drops that hook key silently and, for an object value, reparents the entry so
 * that every later lookup on it inherits keys nobody stored.
 */
export type PersistedEntry = Record<string, unknown>

export function hasOwnPersistedKey(entry: PersistedEntry, key: string): boolean {
  return Object.hasOwn(entry, key)
}

export default function parsePersistedEntry(entry: string | undefined): PersistedEntry {
  if (entry === undefined) return {}

  const parsed: unknown = JSON.parse(entry)

  if (!isObject(parsed)) {
    // Prefixed because this one reaches consumer code: a write propagates it out of the setter.
    throw new TypeError('use-persisted-state: the stored entry is not an object of hook keys')
  }

  return parsed
}

/** Turns a raw shared entry into its object. A parser from `createEntryParser` may return a cached object. */
export type ParseEntry = (entry: string | undefined) => PersistedEntry

/**
 * Returns a parser that keeps the last raw entry and the object parsed from it. Every hook of a definition reads the
 * same entry on mount and on each change, so they parse it once. The object stays shared until the raw entry changes,
 * so no caller may mutate it. Copy a parsed entry only by spread or a computed key, as `PersistedEntry` says. A parse
 * that throws caches nothing, and an absent entry is never cached. The parser holds its last entry for as long as the
 * definition lives, which keeps data cached against that entry alive too.
 *
 * Writes do not use it. A write parses the entry it merges into with `parsePersistedEntry`, since a hook may have
 * mutated a shared object.
 */
export function createEntryParser(): ParseEntry {
  let last: { raw: string; entry: PersistedEntry } | undefined

  return raw => {
    if (raw === undefined) return parsePersistedEntry(raw)

    if (last?.raw === raw) return last.entry

    const entry = parsePersistedEntry(raw)

    last = { raw, entry }

    return entry
  }
}
