import { vi } from 'vitest'

type Items = Record<string, unknown>
type Keys = string | string[] | Items | null | undefined
type Listener = (...args: unknown[]) => void

function pick(keys: Keys, store: Map<string, unknown>): Items {
  if (keys === null || keys === undefined) return Object.fromEntries(store)
  if (typeof keys === 'string') return pick([keys], store)
  if (Array.isArray(keys))
    return Object.fromEntries(keys.filter(key => store.has(key)).map(key => [key, store.get(key)]))

  return { ...keys, ...pick(Object.keys(keys), store) }
}

const stores: Map<string, unknown>[] = []

function createArea() {
  const store = new Map<string, unknown>()

  stores.push(store)

  return {
    get: vi.fn((keys?: Keys) => Promise.resolve(pick(keys, store))),
    set: vi.fn((items: Items) => {
      for (const [key, value] of Object.entries(items)) store.set(key, value)

      return Promise.resolve()
    }),
    remove: vi.fn((keys: string | string[]) => {
      for (const key of [keys].flat()) store.delete(key)

      return Promise.resolve()
    }),
    clear: vi.fn(() => {
      store.clear()

      return Promise.resolve()
    }),
  }
}

function createEvent() {
  const listeners = new Set<Listener>()

  return {
    addListener: vi.fn((listener: Listener) => listeners.add(listener)),
    removeListener: vi.fn((listener: Listener) => listeners.delete(listener)),
    hasListener: vi.fn((listener: Listener) => listeners.has(listener)),
  }
}

/**
 * Stands in for the `chrome` and `browser` extension globals: one object, with in-memory `local`, `sync` and
 * `managed` areas that keep non-string values. Nothing fires `onChanged`, because tests call the listener the
 * adapter registered by hand.
 */
const extension = {
  storage: {
    local: createArea(),
    sync: createArea(),
    managed: createArea(),
    onChanged: createEvent(),
  },
}

Object.assign(globalThis, { chrome: extension, browser: extension })

/**
 * Empties every area without touching the `vi.fn` members, so the call history that `clearMocks` resets stays
 * the test's own.
 */
export function resetExtensionStorage(): void {
  for (const store of stores) store.clear()
}
