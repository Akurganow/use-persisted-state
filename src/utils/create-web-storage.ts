import type { Storage, StorageChange, StorageChangeEvent } from '../@types/storage'
import callEachThenRethrow from './call-each-then-rethrow'
import { createChangeNotifier } from './change-notifier'
import { addRoute, removeRoute, type StorageEventRoute } from './storage-event-router'

function toKeyList(keys: string | string[]): string[] {
  return Array.isArray(keys) ? keys : [keys]
}

/** Adapts a Web Storage area. With `undefined` it is inert: it reads back nothing and discards every write. */
export default (storage: globalThis.Storage | undefined): Storage => {
  // Per instance: the localStorage and sessionStorage adapters must not share listeners.
  const notifier = createChangeNotifier()

  // Only `undefined` is inert; anything else a caller passes has to fail on first use.
  if (storage === undefined) {
    return {
      get: () => ({}),
      set: () => {},
      remove: () => {},
      onChanged: notifier.onChanged,
    }
  }

  // The keys this adapter last saw holding a value. A clear in another document names no key,
  // so this is the only record of what it removed; every hook reads its key here on mount.
  const presentKeys = new Set<string>()

  function notePresence(key: string, value: string | null | undefined): void {
    if (value === null || value === undefined) {
      presentKeys.delete(key)
    } else {
      presentKeys.add(key)
    }
  }

  const route: StorageEventRoute = {
    storage,
    fire(changes) {
      for (const [key, change] of Object.entries(changes)) notePresence(key, change.newValue)

      notifier.fire(changes)
    },
    fireClear() {
      const changes = new Map<string, StorageChange>()

      for (const key of presentKeys) {
        // This event is a queued task, so a write made since the clear may already be here. Nothing removed
        // the value now held; a write from another document reports itself with its own keyed event.
        if (storage.getItem(key) !== null) continue

        presentKeys.delete(key)

        // The browser reports a null oldValue for a clear, and the removed bytes are gone, so none is invented.
        changes.set(key, { oldValue: null, newValue: null })
      }

      // A key known to hold nothing is not reported: a removal resets every hook on it.
      if (changes.size > 0) notifier.fire(Object.fromEntries(changes))
    },
  }

  // The DOM subscription is shared and reference counted, so adapters nobody listens to attach nothing.
  const onChanged: StorageChangeEvent = {
    addListener(listener) {
      notifier.onChanged.addListener(listener)

      addRoute(route)
    },
    removeListener(listener) {
      notifier.onChanged.removeListener(listener)

      if (!notifier.hasListeners()) removeRoute(route)
    },
    hasListener(listener) {
      return notifier.onChanged.hasListener(listener)
    },
  }

  // Reports the changes that landed even when a later write throws, so no listener stays out of step with storage.
  // `write` records a key only after its storage call returns, so the map never names a write that did not land.
  function writeAndNotify(write: (changes: Map<string, StorageChange>) => void): void {
    const changes = new Map<string, StorageChange>()
    const performWrite = (): void => write(changes)
    // No key changed, so no listener is told.
    const notifyLanded = (): void => {
      if (changes.size > 0) notifier.fire(Object.fromEntries(changes))
    }

    // The step order is the error order: when both throw, the write error comes first.
    callEachThenRethrow(
      [performWrite, notifyLanded],
      step => step(),
      'A storage write and the notification of the changes that landed both threw',
    )
  }

  return {
    get: keys => {
      const result = new Map<string, string>()

      for (const key of toKeyList(keys)) {
        const item = storage.getItem(key)

        notePresence(key, item)

        // `null` is the only answer meaning absence; an empty string is a value the caller stored.
        if (item !== null) result.set(key, item)
      }

      return Object.fromEntries(result)
    },
    set: items => {
      writeAndNotify(changes => {
        for (const [key, value] of Object.entries(items)) {
          const oldValue = storage.getItem(key)

          storage.setItem(key, value)

          presentKeys.add(key)

          changes.set(key, {
            oldValue,
            newValue: value,
          })
        }
      })
    },
    remove: keys => {
      writeAndNotify(changes => {
        for (const key of toKeyList(keys)) {
          const oldValue = storage.getItem(key)

          notePresence(key, oldValue)

          // Nothing was there, so nothing changed. A reported removal resets every
          // hook on the entry, calling a functional initial value to do it.
          if (oldValue === null) continue

          storage.removeItem(key)

          presentKeys.delete(key)

          changes.set(key, {
            oldValue,
            newValue: null,
          })
        }
      })
    },
    onChanged,
  }
}
