import { vi } from 'vitest'

const createArea = () => ({
  get: vi.fn(async () => ({})),
  set: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
})

/**
 * Stands in for one extension global. It records calls and stores nothing. Nothing fires `onChanged`, because tests
 * call the adapter's listener by hand.
 */
const createExtension = () => ({
  storage: {
    local: createArea(),
    sync: createArea(),
    managed: createArea(),
    onChanged: { addListener: vi.fn() },
  },
})

// Two objects, so a test notices an adapter that uses the wrong global. In a Firefox Manifest V2 extension, `chrome`
// takes callbacks and returns no promises.
Object.assign(globalThis, { chrome: createExtension(), browser: createExtension() })
