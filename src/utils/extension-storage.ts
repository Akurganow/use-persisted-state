import type { AsyncStorage, StorageChange, StorageChangeEvent } from '../@types/storage'
import { type ChangeNotifier, createChangeNotifier } from './change-notifier'

const TRACKED_AREAS = ['local', 'sync', 'managed'] as const

type Area = (typeof TRACKED_AREAS)[number]

// Both browsers also report `session`, an area this library does not expose; dispatching one would throw.
function isTrackedArea(area: string): area is Area {
  return (TRACKED_AREAS as readonly string[]).includes(area)
}

/** Extension storage holds arbitrary JSON; this library writes only strings, so anything else reads as absent. */
export function toStoredValue(value: unknown): string | null | undefined {
  if (value === undefined) return

  return typeof value === 'string' ? value : null
}

type ExtensionStorageChanges = { [key: string]: { oldValue?: unknown; newValue?: unknown } }

/**
 * The part of a `StorageArea` the adapters call. They pass no callback, which selects the promise form. The callback
 * form leaves failures in `runtime.lastError`.
 */
interface ExtensionStorageArea {
  get(keys: string | string[]): Promise<{ [key: string]: unknown }>
  set(items: { [key: string]: string }): Promise<void>
  remove(keys: string | string[]): Promise<void>
}

/** `chrome.storage` or `browser.storage`, typed here because core code must not name either global. */
type ExtensionStorageNamespace = { [area in Area]: ExtensionStorageArea } & {
  onChanged: { addListener(listener: (changes: ExtensionStorageChanges, area: string) => void): void }
}

export function toStorageChanges(changes: ExtensionStorageChanges): {
  [key: string]: StorageChange
} {
  return Object.fromEntries(
    Object.entries(changes).map(([key, change]) => [
      key,
      { oldValue: toStoredValue(change.oldValue), newValue: toStoredValue(change.newValue) },
    ]),
  )
}

export function toStoredItems(items: { [key: string]: unknown }): { [key: string]: string } {
  return Object.fromEntries(
    Object.entries(items).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  )
}

export interface ListenerRegistry {
  fire(changes: { [key: string]: StorageChange }, area: string): void
  createOnChanged(area: Area): StorageChangeEvent
}

/** Demultiplexes an extension's single `onChanged` event to one notifier per area, one registry per adapter. */
export function createListenerRegistry(): ListenerRegistry {
  const notifiers: { [area in Area]: ChangeNotifier } = {
    local: createChangeNotifier(),
    sync: createChangeNotifier(),
    managed: createChangeNotifier(),
  }

  return {
    fire(changes, area) {
      if (!isTrackedArea(area)) return

      notifiers[area].fire(changes)
    },
    createOnChanged(area) {
      return notifiers[area].onChanged
    },
  }
}

/**
 * Builds the `local`, `sync` and `managed` adapters of one extension's storage. It registers the extension's one
 * `onChanged` listener and looks up each area once, without reading storage.
 */
export function createExtensionStorages(storage: ExtensionStorageNamespace): { [area in Area]: AsyncStorage } {
  const registry = createListenerRegistry()

  storage.onChanged.addListener((changes, area) => {
    registry.fire(toStorageChanges(changes), area)
  })

  // Each method is called through its area, because a torn-off `StorageArea` method throws `Illegal invocation` in
  // Chrome, also when Chrome 148 or later provides `browser`. `get` stays `async` so asking whether this storage is
  // asynchronous costs no round trip to the extension.
  const createStorage = (area: Area): AsyncStorage => {
    const storageArea = storage[area]

    return {
      get: async keys => toStoredItems(await storageArea.get(keys)),
      set: items => storageArea.set(items),
      remove: keys => storageArea.remove(keys),
      onChanged: registry.createOnChanged(area),
    }
  }

  return { local: createStorage('local'), sync: createStorage('sync'), managed: createStorage('managed') }
}
