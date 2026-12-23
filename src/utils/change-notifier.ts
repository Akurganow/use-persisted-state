import type { StorageChange, StorageChangeEvent, StorageChangeListener } from '../@types/storage'
import callEachThenRethrow from './call-each-then-rethrow'

export interface ChangeNotifier {
  /**
   * Delivers `changes` to every listener, in write order. Each change reaches the listeners `markFeedListener` marked
   * first, then the others, each group in subscription order. Each group has a queue. A call made while a group gets a
   * change leaves `changes` in the queue of that group, for the call that started the delivery. So a write of an
   * unmarked listener reaches the marked ones at once. Each call throws the errors of what it delivered: one error as it
   * is, and several as an `AggregateError` in delivery order. Once more than 100 changes were written during a delivery
   * to a group, the delivery drops the rest, and the call that started it throws an error saying so.
   */
  fire(changes: { [key: string]: StorageChange }): void
  hasListeners(): boolean
  onChanged: StorageChangeEvent
}

/**
 * A delivery takes at most this many changes written during it from the queue, then drops the rest. Without a limit, a
 * listener that writes on every change would keep the delivery running and freeze the page.
 */
const MAX_QUEUED_CHANGES = 100

// A feed listener is the storage listener of an entry feed, which passes each change on to the hooks of its
// definition. It takes a change before the other listeners run. An updater that one of the other listeners passes
// to a setter then starts from that change or a newer one, not from the value before it (#1060). It also takes a change
// written during a delivery at once. If that change waited in the queue, it could reach the hooks after a newer set of
// theirs.
const feedListeners = new WeakSet<StorageChangeListener>()

/** Marks a feed listener, so a notifier delivers to it before the notifier's other listeners. */
export function markFeedListener(listener: StorageChangeListener): void {
  feedListeners.add(listener)
}

function throwEndlessDelivery(): never {
  throw new Error(
    `use-persisted-state: storage change listeners wrote more than ${MAX_QUEUED_CHANGES} changes during one delivery. The delivery dropped the remaining changes, so a listener can miss the value that storage holds. A listener that writes on every change causes this, even when it writes the value the entry already holds, because storage reports every write. Stop writing once the entry holds what the listener wants.`,
  )
}

type Changes = { [key: string]: StorageChange }

/**
 * Queues changes for `listeners`. The returned function takes a change, and returns the steps that deliver the queue, or
 * none while an earlier call delivers it. The caller has to run every step.
 */
function createQueue(listeners: Set<StorageChangeListener>): (changes: Changes) => Iterable<() => void> {
  // A listener that writes makes the notifier fire again before the change it handles has reached the later
  // listeners. Delivered at once, that newer change would reach them first, and the older one would overwrite it.
  const pendingChanges: Changes[] = []
  let isDelivering = false

  // The generator is lazy, so a change that a listener queues during the loop is still delivered by the same loop.
  function* deliveries(): Generator<() => void> {
    let deliveredCount = 0

    for (;;) {
      const changes = pendingChanges.shift()

      if (!changes) break

      // The count includes the change the outer call fired, so that change and 100 queued ones are delivered.
      if (deliveredCount > MAX_QUEUED_CHANGES) {
        // The queue is emptied so the next write starts a delivery of its own. The limit's error is yielded as a step,
        // so it joins the errors of the listeners that ran before it.
        pendingChanges.length = 0

        yield throwEndlessDelivery

        break
      }

      for (const listener of listeners) yield () => listener(changes)

      deliveredCount += 1
    }

    isDelivering = false
  }

  return changes => {
    pendingChanges.push(changes)

    if (isDelivering) return []

    isDelivering = true

    return deliveries()
  }
}

/** Holds the subscribers of a single change source, so a change never reaches listeners that subscribed elsewhere. */
export function createChangeNotifier(): ChangeNotifier {
  const feeds = new Set<StorageChangeListener>()
  const others = new Set<StorageChangeListener>()
  const queueForFeeds = createQueue(feeds)
  const queueForOthers = createQueue(others)
  const groupOf = (listener: StorageChangeListener) => (feedListeners.has(listener) ? feeds : others)

  // A feed adds its storage listener when its first hook subscribes. One added after the feeds got a change misses it,
  // and both hooks read the entry to catch up: the sync hook just before it subscribes, and the async hook in its load.
  function* inDeliveryOrder(groups: Iterable<() => void>[]): Generator<() => void> {
    for (const group of groups) yield* group
  }

  return {
    fire(changes) {
      // Both queues take the change before any listener runs, so what a feed listener writes waits behind it in both.
      const groups = [queueForFeeds(changes), queueForOthers(changes)]

      callEachThenRethrow(inDeliveryOrder(groups), deliver => deliver(), 'Storage change listeners threw')
    },
    hasListeners() {
      return feeds.size + others.size > 0
    },
    onChanged: {
      addListener(listener) {
        groupOf(listener).add(listener)
      },
      removeListener(listener) {
        groupOf(listener).delete(listener)
      },
      hasListener(listener) {
        return groupOf(listener).has(listener)
      },
    },
  }
}
