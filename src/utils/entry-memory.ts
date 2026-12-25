import isObject from '@plq/is/is-object'

/**
 * A value under one key. The wrapper tells a held `undefined` from an absent key. A read that finds the same JSON keeps
 * the item, so React gets the same value object.
 */
export interface Item {
  readonly value: unknown
}

/**
 * What a store knows of an entry: the JSON object that storage holds under `persisted_state_hook:<name>`, with one
 * property per hook key. An item is parsed from the text, or holds the value that a hook set.
 */
export interface EntryMemory {
  readonly text: string | undefined
  readonly items: ReadonlyMap<string, Item>
}

export const EMPTY_MEMORY: EntryMemory = { text: undefined, items: new Map() }

function parseEntry(text: string | undefined): Record<string, unknown> {
  if (text === undefined) return {}

  const entry: unknown = JSON.parse(text)

  // The setter hands this error to consumer code, so it names the library.
  if (!isObject(entry)) throw new TypeError('use-persisted-state: the stored entry is not an object of hook keys')

  return entry
}

/** The memory once storage holds `text`. */
export function withText(memory: EntryMemory, text: string | undefined): EntryMemory {
  if (text === memory.text) return memory

  const items = new Map<string, Item>()

  try {
    const entry = parseEntry(text)

    for (const [key, value] of Object.entries(entry)) {
      const held = memory.items.get(key)

      items.set(key, held && JSON.stringify(held.value) === JSON.stringify(value) ? held : { value })
    }

    // `JSON.stringify` returns `undefined` for a value that an entry leaves out, such as `undefined` or a function. An
    // entry without the key still agrees with a hook that set such a value.
    if (text !== undefined) {
      for (const [key, held] of memory.items) {
        if (!items.has(key) && JSON.stringify(held.value) === undefined) items.set(key, held)
      }
    }
  } catch (error) {
    // The entry can be foreign or cut short. The hooks then show their initial values, and a set fails.
    console.error("use-persisted-state: Can't parse value from storage", error)
  }

  return { text, items }
}

/** The memory after a set of `key`. It throws on an entry it cannot parse, so such an entry is never replaced. */
export function withItem(memory: EntryMemory, key: string, item: Item): EntryMemory & { readonly text: string } {
  // Spread and a computed key define own properties, so a key such as `__proto__` stays a key.
  const entry: Record<string, unknown> = { ...parseEntry(memory.text), [key]: item.value }

  // `JSON.stringify` would call a `toJSON` function and store its result in place of the whole entry.
  if (typeof entry.toJSON === 'function') delete entry.toJSON

  return { text: JSON.stringify(entry), items: new Map(memory.items).set(key, item) }
}
