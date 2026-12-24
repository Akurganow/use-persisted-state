import type { AsyncStorage, Storage, StorageChange } from '../@types/storage'
import type { Item } from './entry-memory'

/** What a hook passes to a set: the value, or the updater, and the value to start from when nothing is stored. */
export interface SetRequest {
  readonly key: string
  readonly action: unknown
  readonly initialValue: unknown
}

/** The state of one storage entry, which all hooks of the entry share. */
export interface Store<Done> {
  readonly subscribe: (listener: () => void) => () => void
  readonly getItem: (key: string) => Item | undefined
  readonly set: (request: SetRequest) => Done
  readonly clear: () => Done
}

/** The item after `request`. */
export function nextItem({ action, initialValue }: SetRequest, held: Item | undefined): Item {
  return { value: typeof action === 'function' ? action(held ? held.value : initialValue) : action }
}

/** The hooks that show an entry. */
interface Subscribers {
  readonly subscribe: (listener: () => void) => () => void
  readonly notify: () => void
  readonly hasListeners: () => boolean
}

/**
 * Listens to the storage from the first hook to the last. `readAgain` runs on each report and each time a hook
 * subscribes, which also starts the first read of an asynchronous storage.
 */
export function createSubscribers(
  storage: Storage | AsyncStorage,
  entryKey: string,
  readAgain: () => void,
): Subscribers {
  const listeners = new Set<() => void>()
  // A report only says that the entry changed. Storage itself says what it holds now, whatever order reports come in.
  const onChanged = (changes: { [key: string]: StorageChange }): void => {
    if (Object.hasOwn(changes, entryKey)) readAgain()
  }

  return {
    hasListeners: () => listeners.size > 0,
    notify() {
      for (const listener of listeners) listener()
    },
    subscribe(listener) {
      // Storage can have changed since the last read without a report. The read runs before `listener` is added, so a
      // read that throws leaves no listener behind. React compares the value again once `subscribe` has returned.
      readAgain()

      if (listeners.size === 0) storage.onChanged.addListener(onChanged)

      listeners.add(listener)

      return () => {
        listeners.delete(listener)

        if (listeners.size === 0) storage.onChanged.removeListener(onChanged)
      }
    },
  }
}

/**
 * Returns a lookup that creates one store per storage and entry. Two definitions of one name on one storage
 * therefore share a store.
 */
export function createStoreLookup<S extends Storage | AsyncStorage, T>(
  createStore: (storage: S, entryKey: string) => T,
): (target: { readonly storage: S; readonly entryKey: string }) => T {
  // Weak, so a storage that a page or a test drops takes its stores with it.
  const storesByStorage = new WeakMap<S, Map<string, T>>()

  return ({ storage, entryKey }) => {
    const stores = storesByStorage.get(storage) ?? new Map<string, T>()
    const store = stores.get(entryKey) ?? createStore(storage, entryKey)

    storesByStorage.set(storage, stores.set(entryKey, store))

    return store
  }
}
