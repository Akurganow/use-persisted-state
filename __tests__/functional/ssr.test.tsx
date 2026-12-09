/**
 * Server rendering check. A jsdom test cannot prove anything here: under jsdom `window` and the storage
 * globals exist, so the render would be green by construction. This has to run without a DOM (see
 * .agents/rules/testing.md).
 */
import React from 'react'
import { renderToString } from 'react-dom/server'
import type * as Package from '../../src'
import type * as LocalStorage from '../../src/storages/local-storage'

// The package root may load only after the storage globals are gone, so each test loads it and hands the hooks over
// through these variables. React's rules forbid passing a hook as a prop. Biome 2.6's `noComponentHookFactories`
// flags a hook defined inside the test. So `Counter` and `AsyncCounter` take the definition instead.
let usePersistedState: typeof Package.usePersistedState
let useAsyncPersistedState: typeof Package.useAsyncPersistedState

const Counter = ({ definition }: { definition: Package.PersistedStateDefinition }) => (
  <span>{usePersistedState(definition, 'count', 7)[0]}</span>
)

const AsyncCounter = ({ definition }: { definition: Package.AsyncPersistedStateDefinition }) => (
  <span>{useAsyncPersistedState(definition, 'count', 7)[0]}</span>
)

async function loadPackageWithoutStorage(): Promise<typeof Package> {
  // Node 26 defines a `sessionStorage` global of its own, and `localStorage` when started with
  // `--localstorage-file`; this helper removes both to check a runtime that has none.
  delete (globalThis as { localStorage?: unknown }).localStorage
  delete (globalThis as { sessionStorage?: unknown }).sessionStorage

  return vi.importActual<typeof Package>('../../src')
}

describe('a hook rendered on the server', () => {
  test('renders the initial value without a DOM and without logging an error', async () => {
    const consoleError = vi.spyOn(console, 'error')
    const pkg = await loadPackageWithoutStorage()
    usePersistedState = pkg.usePersistedState
    const { default: storage } = await vi.importActual<typeof LocalStorage>('../../src/storages/local-storage')
    const definition = pkg.definePersistedState('ssr', storage)
    const addListener = vi.spyOn(storage.onChanged, 'addListener')

    expect(typeof globalThis.window).toBe('undefined')
    expect(renderToString(<Counter definition={definition} />)).toBe('<span>7</span>')
    // A server render runs no effect, so a subscription made in render would leave a listener per request.
    expect(addListener).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
  })

  test('renders the initial value of an asynchronous storage without reading it', async () => {
    let getCalls = 0
    const listeners = new Set<Package.StorageChangeListener>()
    // Plain methods, not `vi.fn`: `@plq/is` recognises no Vitest mock of an async function (#1044), so the
    // definition would not see an asynchronous storage.
    const storage: Package.AsyncStorage = {
      async get() {
        getCalls += 1

        return {}
      },
      async set() {},
      async remove() {},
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

    const consoleError = vi.spyOn(console, 'error')
    const pkg = await loadPackageWithoutStorage()
    useAsyncPersistedState = pkg.useAsyncPersistedState
    const definition = pkg.definePersistedState('ssr-async', storage)

    expect(typeof globalThis.window).toBe('undefined')
    expect(renderToString(<AsyncCounter definition={definition} />)).toBe('<span>7</span>')
    // A read waits behind the queued writes, so one begun during render reaches `get` after this render returned.
    await new Promise(resolve => setTimeout(resolve, 0))

    // A server render runs no effect. A read or a subscription made during render would cost every request a
    // storage call or a listener that nothing removes.
    expect(getCalls).toBe(0)
    expect(listeners.size).toBe(0)
    expect(consoleError).not.toHaveBeenCalled()
  })
})
