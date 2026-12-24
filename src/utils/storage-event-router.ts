import callEachThenRethrow from './call-each-then-rethrow'

/** The part of a Web Storage area the adapters call. */
export type WebStorageArea = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>

/** An adapter waiting for DOM storage events about the area it wraps. */
export interface StorageEventRoute {
  storage: WebStorageArea
  /** Handles an event about `key`. The event can be late, so the adapter reports the value that its area holds now. */
  fireKeyed(key: string, oldValue: string | null): void
  /** The area was cleared. The event names none of the removed keys, so only the adapter can tell which they were. */
  fireClear(): void
}

const routes = new Set<StorageEventRoute>()

const ROUTING_FAILURE = 'Web storage adapters threw while handling a storage event'

// This runs as the DOM `storage` listener, so what it rethrows reaches the browser's error reporting, not a caller.
function routeStorageEvent(event: StorageEvent): void {
  const { key, storageArea } = event

  // The HTML Standard gives a null key to the event of `clear()` alone, and always names its area. An
  // unlabelled one, such as `new StorageEvent('storage')` with no init, cannot say which area was emptied.
  if (key === null) {
    callEachThenRethrow(
      routes,
      route => {
        if (storageArea === route.storage) route.fireClear()
      },
      ROUTING_FAILURE,
    )

    return
  }

  // Anything else without a string key is not a storage event, though it was dispatched under the type.
  if (typeof key !== 'string') return

  callEachThenRethrow(
    routes,
    route => {
      if (storageArea != null && storageArea !== route.storage) return

      // A synthesized event often names no area. It is taken to be about another area, unless this one matches what it
      // reports.
      if (storageArea == null && route.storage.getItem(key) !== (event.newValue ?? null)) return

      route.fireKeyed(key, event.oldValue ?? null)
    },
    ROUTING_FAILURE,
  )
}

// A runtime can provide half the DOM event API, and subscribing where nothing can unsubscribe strands a listener.
function canSubscribe(): boolean {
  return typeof globalThis.addEventListener === 'function' && typeof globalThis.removeEventListener === 'function'
}

/** Starts routing DOM storage events to `route`. Every adapter shares one subscription on the global object. */
export function addRoute(route: StorageEventRoute): void {
  if (routes.size === 0 && canSubscribe()) globalThis.addEventListener('storage', routeStorageEvent)

  routes.add(route)
}

/** Stops routing to `route`, releasing the shared subscription with the last one. */
export function removeRoute(route: StorageEventRoute): void {
  routes.delete(route)

  if (routes.size === 0 && canSubscribe()) globalThis.removeEventListener('storage', routeStorageEvent)
}
