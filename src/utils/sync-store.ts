import isPromise from '@plq/is/is-promise'

import type { Storage } from '../@types/storage'
import { EMPTY_MEMORY, type EntryMemory, withItem, withText } from './entry-memory'
import { createStoreLookup, createSubscribers, nextItem, type Store } from './store'

function createSyncStore(storage: Storage, entryKey: string): Store<void> {
  let memory = EMPTY_MEMORY

  const readText = (): string | undefined => {
    const items = storage.get(entryKey)

    // Read as synchronous, the entry of an asynchronous storage looks empty, and a write would drop its other keys.
    if (isPromise(items)) {
      // Its rejection would otherwise be unhandled, which ends a process on Node.
      items.then(undefined, () => undefined)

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
  /**
   * Sets `memory` to what storage holds after a set or a removal that threw, because a listener can throw after the
   * change has landed. It reuses the value objects of the failed set when storage holds that set, and those of `before`
   * otherwise. When this read fails too, `before` stays. The caller notifies the hooks.
   */
  const recover = (before: EntryMemory): void => {
    const memoryAfterWrite = memory

    memory = before

    try {
      const text = readText()

      memory = text === memoryAfterWrite.text ? memoryAfterWrite : withText(before, text)
    } catch {
      // The caller throws the error of the set or the removal, which says more than this one.
    }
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
        recover(before)

        throw error
      } finally {
        notify()
      }
    },
    clear() {
      try {
        storage.remove(entryKey)
      } catch (error) {
        recover(memory)
        notify()

        throw error
      }

      // Read instead of assumed empty, because a listener of the storage can set a key during the removal.
      readAgain()
    },
  }
}

export const getSyncStore = createStoreLookup(createSyncStore)
