import { definePersistedState } from '../../../src'
import type { Storage as StorageAdapter } from '../../../src/@types/storage'

/** A silent backend: unlike the async fake, it never fires a change event for its own writes. */
export function createFakeSyncStorage(entries: { [key: string]: string } = {}) {
  const stored: { [key: string]: string } = { ...entries }
  const get = vi.fn((keys: string | string[]) => {
    const result: { [key: string]: string } = {}

    for (const key of Array.isArray(keys) ? keys : [keys]) {
      if (key in stored) result[key] = stored[key]
    }

    return result
  })
  const set = vi.fn((items: { [key: string]: string }) => {
    Object.assign(stored, items)
  })
  const remove = vi.fn((keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) delete stored[key]
  })
  const fakeStorage: StorageAdapter = {
    get,
    set,
    remove,
    onChanged: {
      addListener: () => undefined,
      removeListener: () => undefined,
      hasListener: () => false,
    },
  }

  return { fakeStorage, get, set, remove, stored }
}

/** A definition on a fresh silent fake, seeded with `item` when given; a fresh fake lets every case share one name. */
export function setupSync(item?: object) {
  const entryKey = 'persisted_state_hook:fixture'
  const fake = createFakeSyncStorage(item ? { [entryKey]: JSON.stringify(item) } : {})
  const definition = definePersistedState('fixture', fake.fakeStorage)

  return { ...fake, entryKey, definition, readEntry: (): unknown => JSON.parse(fake.stored[entryKey]) }
}
