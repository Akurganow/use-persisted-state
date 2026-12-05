/**
 * @jest-environment node
 *
 * Server rendering check. A jsdom test cannot prove anything here: under jsdom `window` and the storage
 * globals exist, so the render would be green by construction. This has to run without a DOM (see
 * .agents/rules/testing.md).
 */
import React from 'react'
import { renderToString } from 'react-dom/server'
import type * as Package from '../src'
import type * as LocalStorage from '../src/storages/local-storage'

// At module scope so React never sees a new component type; the hook arrives as a prop because the package
// is only imported inside the test, after the globals are gone.
const Counter = ({ useCount }: { useCount: () => number }) => <span>{useCount()}</span>

describe('a hook rendered on the server', () => {
  test('renders the initial value without a DOM and without logging an error', () => {
    // jest-localstorage-mock (setupFilesAfterEnv) defines storage globals even in the node environment;
    // a real server runtime has none of them.
    delete (globalThis as { localStorage?: unknown }).localStorage
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage

    const consoleError = jest.spyOn(console, 'error')
    const { createPersistedState } = jest.requireActual<typeof Package>('../src')
    const { default: storage } = jest.requireActual<typeof LocalStorage>('../src/storages/local-storage')
    const [usePersistedState] = createPersistedState('ssr', storage)

    const useCount = (): number => usePersistedState('count', 7)[0]

    expect(typeof globalThis.window).toBe('undefined')
    expect(renderToString(<Counter useCount={useCount} />)).toBe('<span>7</span>')
    expect(consoleError).not.toHaveBeenCalled()
  })
})
