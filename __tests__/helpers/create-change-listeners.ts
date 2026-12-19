import type { StorageChangeEvent, StorageChangeListener } from '../../src'

/** An `onChanged` that keeps what it is given in `listeners`, so a fake storage can count or call them. */
export const createChangeListeners = (): { listeners: Set<StorageChangeListener>; onChanged: StorageChangeEvent } => {
  const listeners = new Set<StorageChangeListener>()

  return {
    listeners,
    onChanged: {
      addListener: listener => {
        listeners.add(listener)
      },
      removeListener: listener => {
        listeners.delete(listener)
      },
      hasListener: listener => listeners.has(listener),
    },
  }
}
