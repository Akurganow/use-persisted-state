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

  // The keys this adapter saw holding a value and has not reported as removed. A clear in another document names no
  // key, so this is the only record of what it removed; every hook reads its key here on mount. Finding a key absent, in
  // `get` or `remove`, does not forget it: that can happen between a clear and its event, while the hooks still show
  // the value.
  const rememberedKeys = new Set<string>()

  const recordAndFire = (changes: { [key: string]: StorageChange }): void => {
    const entries = Object.entries(changes)

    // An empty change map would still call every listener.
    if (entries.length === 0) return

    for (const [key, change] of entries) {
      if (change.newValue == null) rememberedKeys.delete(key)
      else rememberedKeys.add(key)
    }

    notifier.fire(changes)
  }

  // The event of a removal or a clear is a queued task, so a key may be written again by now. The hooks still get the
  // removal: the value now held can lack their items, and a hook keeps its item when a value lacks it.
  const fireRemoval = (removal: { [key: string]: StorageChange }): void => {
    // Picked before the removal is delivered, so a key that was absent and that a listener then writes through the
    // adapter is reported once, by that write.
    const rewrittenKeys = Object.keys(removal).filter(key => storage.getItem(key) !== null)
    const fireHeldValues = (): void => {
      const changes = new Map<string, StorageChange>()

      for (const key of rewrittenKeys) {
        // Read after the removal was delivered, because a listener can write or remove the key meanwhile.
        const newValue = storage.getItem(key)

        if (newValue !== null) changes.set(key, { oldValue: null, newValue })
      }

      recordAndFire(Object.fromEntries(changes))
    }

    callEachThenRethrow(
      [() => recordAndFire(removal), fireHeldValues],
      step => step(),
      'The delivery of a removal and the delivery of the values now held both threw',
    )
  }

  const route: StorageEventRoute = {
    storage,
    fireKeyed(key, change) {
      // An absent `newValue` reports a removal, as a `null` one does.
      if (change.newValue == null) {
        fireRemoval({ [key]: change })

        return
      }

      // The event is a queued task, so a newer write may have landed since. The event's own value would then take a
      // listener back to an older one, so listeners get the value the area holds now. Dropping the event would lose
      // data: until the newer write's event arrives, an updater would start from the value before both writes.
      const newValue = storage.getItem(key)

      if (newValue !== null) recordAndFire({ [key]: { oldValue: change.oldValue, newValue } })
    },
    fireClear() {
      // The browser reports a null oldValue for a clear, and the removed bytes are gone, so none is invented.
      fireRemoval(Object.fromEntries([...rememberedKeys].map(key => [key, { oldValue: null, newValue: null }])))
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
    const notifyLanded = (): void => recordAndFire(Object.fromEntries(changes))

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

        // `null` is the only answer meaning absence; an empty string is a value the caller stored.
        if (item === null) continue

        rememberedKeys.add(key)
        result.set(key, item)
      }

      return Object.fromEntries(result)
    },
    set: items => {
      writeAndNotify(changes => {
        for (const [key, value] of Object.entries(items)) {
          const oldValue = storage.getItem(key)

          storage.setItem(key, value)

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

          // Nothing was there, so nothing changed. A reported removal resets every
          // hook on the entry, calling a functional initial value to do it.
          if (oldValue === null) continue

          storage.removeItem(key)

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
