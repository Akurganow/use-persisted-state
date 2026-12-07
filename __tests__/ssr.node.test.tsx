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

// The hook is reached inside `Counter` through `requireActual`, because the package root may load only after the
// storage globals are gone. React's rules forbid passing a hook as a prop. Biome 2.6's `noComponentHookFactories`
// flags a hook defined inside the test. So `Counter` takes the definition instead.
const Counter = ({ definition }: { definition: Package.PersistedStateDefinition }) => (
  <span>{jest.requireActual<typeof Package>('../src').usePersistedState(definition, 'count', 7)[0]}</span>
)

describe('a hook rendered on the server', () => {
  test('renders the initial value without a DOM and without logging an error', () => {
    // jest-localstorage-mock (setupFilesAfterEnv) defines storage globals even in the node environment;
    // a real server runtime has none of them.
    delete (globalThis as { localStorage?: unknown }).localStorage
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage

    const consoleError = jest.spyOn(console, 'error')
    const { definePersistedState } = jest.requireActual<typeof Package>('../src')
    const { default: storage } = jest.requireActual<typeof LocalStorage>('../src/storages/local-storage')
    const definition = definePersistedState('ssr', storage)

    expect(typeof globalThis.window).toBe('undefined')
    expect(renderToString(<Counter definition={definition} />)).toBe('<span>7</span>')
    expect(consoleError).not.toHaveBeenCalled()
  })
})
