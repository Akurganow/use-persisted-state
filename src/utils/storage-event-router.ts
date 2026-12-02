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
  // The HTML Standard gives a null key to the event of `clear()` alone; the empty string is a key like any other.
  const { key } = event

  for (const route of routes) {
    // An event a consumer synthesized often cannot name an area, so those still reach every route.
    if (event.storageArea != null && event.storageArea !== route.storage) continue

    if (key === null) {
      route.fireClear()
    } else {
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
