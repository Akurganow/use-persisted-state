import type { WebStorageArea } from './storage-event-router'

/** Keeps values until the page unloads, for a browser that gives the page no storage. */
function createMemoryArea(): WebStorageArea {
  const items = new Map<string, string>()

  return {
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value)
    },
    removeItem: key => {
      items.delete(key)
    },
  }
}

/**
 * The Web Storage area that `window` provides, also without a document, as in React Native. Where it provides none, a
 * page gets an area in memory, and any other runtime gets `undefined`.
 */
export default function getWindowStorage(area: 'localStorage' | 'sessionStorage'): WebStorageArea | undefined {
  // Read through `window`, not the global object. Node 26 defines `sessionStorage`, and `localStorage` when started with
  // `--localstorage-file`, without a window. There, one area would serve every request of a server.
  const browserWindow = globalThis.window

  try {
    // Against its declared type, the area can be `null`, as in https://stackoverflow.com/questions/8701015.
    const provided = browserWindow?.[area]

    if (provided) return provided
  } catch {
    // The getter throws a SecurityError in a sandboxed iframe or where site data is blocked. Any throw means that the
    // page cannot use the area, and one that escaped would fail the import, where no consumer can catch it.
  }

  // A server can define `window = {}`, so only a document proves a page.
  return browserWindow?.document ? createMemoryArea() : undefined
}
