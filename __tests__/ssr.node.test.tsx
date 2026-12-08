// @vitest-environment node
/**
 * Server rendering check. A jsdom test cannot prove anything here: under jsdom `window` and the storage
 * globals exist, so the render would be green by construction. This has to run without a DOM (see
 * .agents/rules/testing.md).
 */
import React from 'react'
import { renderToString } from 'react-dom/server'
import type * as Package from '../src'
import type * as LocalStorage from '../src/storages/local-storage'

// The package root may load only after the storage globals are gone, so the test loads it and hands the hook over
// through this variable. React's rules forbid passing a hook as a prop. Biome 2.6's `noComponentHookFactories`
// flags a hook defined inside the test. So `Counter` takes the definition instead.
let usePersistedState: typeof Package.usePersistedState

const Counter = ({ definition }: { definition: Package.PersistedStateDefinition }) => (
  <span>{usePersistedState(definition, 'count', 7)[0]}</span>
)

describe('a hook rendered on the server', () => {
  test('renders the initial value without a DOM and without logging an error', async () => {
    // Node 26 defines a `sessionStorage` global of its own, and `localStorage` when started with
    // `--localstorage-file`; the test removes both to check a runtime that has none.
    delete (globalThis as { localStorage?: unknown }).localStorage
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage

    const consoleError = vi.spyOn(console, 'error')
    const pkg = await vi.importActual<typeof Package>('../src')
    const { default: storage } = await vi.importActual<typeof LocalStorage>('../src/storages/local-storage')
    usePersistedState = pkg.usePersistedState
    const definition = pkg.definePersistedState('ssr', storage)

    expect(typeof globalThis.window).toBe('undefined')
    expect(renderToString(<Counter definition={definition} />)).toBe('<span>7</span>')
    expect(consoleError).not.toHaveBeenCalled()
  })
})
