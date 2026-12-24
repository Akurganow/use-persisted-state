import type { StorageChange, StorageChangeEvent, StorageChangeListener } from '../@types/storage'
import callEachThenRethrow from './call-each-then-rethrow'

export interface ChangeNotifier {
  /**
   * Delivers `changes` to every listener, in write order. A call made by a listener leaves its changes in the queue, for
   * the call that started the delivery. That call throws the errors of the listeners: one error as it is, and several as
   * an `AggregateError`. After 100 changes written during one delivery it drops the rest and throws an error saying so.
   */
  fire(changes: { [key: string]: StorageChange }): void
  hasListeners(): boolean
  onChanged: StorageChangeEvent
}

// Without a limit, a listener that writes on every change would keep the delivery running and freeze the page.
const MAX_QUEUED_CHANGES = 100

function throwEndlessDelivery(): never {
  throw new Error(
    `use-persisted-state: storage change listeners wrote more than ${MAX_QUEUED_CHANGES} changes during one delivery. The delivery dropped the remaining changes, so a listener can miss the value that storage holds. A listener that writes on every change causes this, even when it writes the value the entry already holds, because storage reports every write. Stop writing once the entry holds what the listener wants.`,
  )
}

/** Holds the subscribers of a single change source, so a change never reaches listeners that subscribed elsewhere. */
export function createChangeNotifier(): ChangeNotifier {
  const listeners = new Set<StorageChangeListener>()
  // A listener that writes makes the notifier fire again before the change it handles has reached the later
  // listeners. Delivered at once, that newer change would reach them first, and the older one would overwrite it.
  const queue: { [key: string]: StorageChange }[] = []
  let isDelivering = false

  // Lazy, so a change that a listener queues is delivered by the same loop.
  function* deliveries(): Generator<() => void> {
    let deliveredCount = 0

    for (let changes = queue.shift(); changes; changes = queue.shift()) {
      // The count includes the change the outer call fired, so that change and 100 queued ones are delivered.
      if (deliveredCount > MAX_QUEUED_CHANGES) {
        queue.length = 0

        yield throwEndlessDelivery

        break
      }

      const delivered = changes

      for (const listener of listeners) yield () => listener(delivered)

      deliveredCount += 1
    }
  }

  return {
    fire(changes) {
      queue.push(changes)

      if (isDelivering) return

      isDelivering = true

      try {
        callEachThenRethrow(deliveries(), deliver => deliver(), 'Storage change listeners threw')
      } finally {
        isDelivering = false
      }
    },
    hasListeners: () => listeners.size > 0,
    onChanged: {
      addListener(listener) {
        listeners.add(listener)
      },
      removeListener(listener) {
        listeners.delete(listener)
      },
      hasListener: listener => listeners.has(listener),
    },
  }
}
