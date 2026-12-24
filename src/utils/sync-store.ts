import isPromise from '@plq/is/is-promise'

import type { Storage } from '../@types/storage'
import { EMPTY_MEMORY, withItem, withText } from './entry-memory'
import { createStoreLookup, createSubscribers, nextItem, type Store } from './store'

function createSyncStore(storage: Storage, entryKey: string): Store<void> {
  let memory = EMPTY_MEMORY

  const readText = (): string | undefined => {
    const items = storage.get(entryKey)

    // Read as synchronous, the entry of an asynchronous storage looks empty, and a write would drop its other keys.
    if (isPromise(items)) {
      throw new TypeError(
        "use-persisted-state: the storage's get returned a promise. Declare its get async, so definePersistedState detects an asynchronous storage.",
      )
    }

    return items[entryKey]
  }
  const readAgain = (): void => {
    const next = withText(memory, readText())

    if (next === memory) return

    memory = next
    notify()
  }
  const { subscribe, notify, hasListeners } = createSubscribers(storage, entryKey, readAgain)

  return {
    subscribe,
    getItem(key) {
      // While a hook listens, each report reads the entry again, so a render reads no storage.
      if (!hasListeners()) readAgain()

      return memory.items.get(key)
    },
    set(request) {
      readAgain()

      const item = nextItem(request, memory.items.get(request.key))
      // Taken after the updater ran, because it can set another key.
      const before = memory
      const next = withItem(before, request.key, item)

      // Assigned before the write, because a listener of the storage can set the key during it.
      memory = next

      try {
        storage.set({ [entryKey]: next.text })
      } catch (error) {
        // A listener can throw after the write has landed, so storage says what it holds. `before` keeps the value
        // objects that the hooks showed, and `memoryAfterWrite` the ones that were set.
        const memoryAfterWrite = memory

        memory = before

        try {
          const text = readText()

          memory = text === memoryAfterWrite.text ? memoryAfterWrite : withText(before, text)
        } catch {
          // The hooks keep the value from before the set, and the caller gets the first error.
        }

        throw error
      } finally {
        notify()
      }
    },
    clear() {
      try {
        storage.remove(entryKey)
      } finally {
        // Read instead of assumed empty, because a listener of the storage can set a key during the removal.
        readAgain()
      }
    },
  }
}

export const getSyncStore = createStoreLookup(createSyncStore)
