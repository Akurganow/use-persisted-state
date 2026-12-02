import type { StorageChange } from '../@types/storage'

/** An adapter waiting for DOM storage events about the area it wraps. */
export interface StorageEventRoute {
  storage: globalThis.Storage
  fire(changes: { [key: string]: StorageChange }): void
  /** The area was cleared. The event names none of the removed keys, so only the adapter can tell which they were. */
  fireClear(): void
}

const routes = new Set<StorageEventRoute>()

let subscription: ((event: StorageEvent) => void) | null = null

function routeStorageEvent(event: StorageEvent): void {
  const { key, storageArea } = event

  // The HTML Standard gives a null key to the event of `clear()` alone, and always names its area. An
  // unlabelled one, such as `new StorageEvent('storage')` with no init, cannot say which area was emptied.
  if (key === null) {
    for (const route of routes) {
      if (storageArea === route.storage) route.fireClear()
    }

    return
  }

  // Anything else without a string key is not a storage event, though it was dispatched under the type.
  if (typeof key !== 'string') return

  for (const route of routes) {
    // An event a consumer synthesized often cannot name an area, so those still reach every route.
    if (storageArea == null || storageArea === route.storage) {
      route.fire({ [key]: { newValue: event.newValue, oldValue: event.oldValue } })
    }
  }
}

// A runtime can provide half the DOM event API, and subscribing where nothing can unsubscribe strands a listener.
function canSubscribe(): boolean {
  return typeof globalThis.addEventListener === 'function' && typeof globalThis.removeEventListener === 'function'
}

/** Starts routing DOM storage events to `route`. Every adapter shares one subscription on the global object. */
export function addRoute(route: StorageEventRoute): void {
  routes.add(route)

  if (!subscription && canSubscribe()) {
    subscription = routeStorageEvent

    globalThis.addEventListener('storage', subscription)
  }
}

/** Stops routing to `route`, releasing the shared subscription with the last one. */
export function removeRoute(route: StorageEventRoute): void {
  routes.delete(route)

  if (routes.size === 0 && subscription) {
    globalThis.removeEventListener('storage', subscription)

    subscription = null
  }
}
