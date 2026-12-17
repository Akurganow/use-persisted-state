import type { StorageChange, StorageChangeEvent, StorageChangeListener } from '../@types/storage'
import callEachThenRethrow from './call-each-then-rethrow'

export interface ChangeNotifier {
  /**
   * Delivers `changes` to every listener, in write order. Each change reaches the listeners `markHookListener` marked
   * first, then the others, each group in subscription order. Called by a listener during a delivery, it only queues
   * `changes` and returns. The call that started the delivery throws the errors of every change it delivered. That
   * call throws one error as it is, and several as an `AggregateError` in delivery order. Once listeners have written
   * more than 100 changes during one delivery, the delivery drops the rest, and that call throws an error saying so.
   */
  fire(changes: { [key: string]: StorageChange }): void
  hasListeners(): boolean
  onChanged: StorageChangeEvent
}

/**
 * A delivery hands on at most this many changes written during it, the queued changes, then drops the rest. Without a
 * limit, a listener that writes on every change would keep the delivery running and freeze the page.
 */
const MAX_QUEUED_CHANGES = 100

// A hook listener is the storage listener of an entry feed, which passes each change on to the hooks of its definition.
// It takes a change before the other listeners run. An updater passed from one of them then starts from that change,
// not from the value before it (#1060).
const hookListeners = new WeakSet<StorageChangeListener>()

/** Marks a hook listener, so a notifier delivers to it before the notifier's other listeners. */
export function markHookListener(listener: StorageChangeListener): void {
  hookListeners.add(listener)
}

// A feed adds its hook listener when a hook subscribes and no other hook of the feed is subscribed. A hook that
// subscribes during a delivery can thus add a hook listener after the hook listeners have run, and that listener misses
// the change in flight. Both hooks read the entry to catch up: the sync hook just before it subscribes, and the async
// hook in its load.
function* inDeliveryOrder(listeners: Set<StorageChangeListener>): Generator<StorageChangeListener> {
  for (const listener of listeners) if (hookListeners.has(listener)) yield listener

  for (const listener of listeners) if (!hookListeners.has(listener)) yield listener
}

function throwEndlessDelivery(): never {
  throw new Error(
    `use-persisted-state: storage change listeners wrote more than ${MAX_QUEUED_CHANGES} changes during one delivery. The delivery dropped the remaining changes, so a hook can show a value storage no longer holds. A listener that writes on every change causes this, even when it writes the value the entry already holds, because storage reports every write. Stop writing once the entry holds what the listener wants.`,
  )
}

/** Holds the subscribers of a single change source, so a change never reaches listeners that subscribed elsewhere. */
export function createChangeNotifier(): ChangeNotifier {
  const listeners = new Set<StorageChangeListener>()
  // A listener that writes makes the notifier fire again before the change it handles has reached the later
  // listeners. Delivered at once, that newer change would reach them first, and the older one would overwrite it.
  const pendingChanges: { [key: string]: StorageChange }[] = []
  let isDelivering = false

  // The generator is lazy, so a change that a listener queues during the loop is still delivered by the same loop.
  function* deliveries(): Generator<() => void> {
    let deliveredCount = 0

    for (;;) {
      const changes = pendingChanges.shift()

      if (!changes) return

      // The count includes the change the outer call fired, so that change and 100 queued ones are delivered.
      if (deliveredCount > MAX_QUEUED_CHANGES) {
        // The queue is emptied so the next write starts a delivery of its own. The limit's error is yielded as a step,
        // so it joins the errors of the listeners that ran before it.
        pendingChanges.length = 0

        yield throwEndlessDelivery

        return
      }

      for (const listener of inDeliveryOrder(listeners)) yield () => listener(changes)

      deliveredCount += 1
    }
  }

  return {
    fire(changes) {
      pendingChanges.push(changes)

      // A nested call only queues its change. The delivery under way delivers it and throws the errors it causes.
      if (isDelivering) return

      isDelivering = true

      try {
        callEachThenRethrow(deliveries(), deliver => deliver(), 'Storage change listeners threw')
      } finally {
        isDelivering = false
      }
    },
    hasListeners() {
      return listeners.size > 0
    },
    onChanged: {
      addListener(listener) {
        listeners.add(listener)
      },
      removeListener(listener) {
        listeners.delete(listener)
      },
      hasListener(listener) {
        return listeners.has(listener)
      },
    },
  }
}
