import { clearPersistedState, definePersistedState, usePersistedState } from '../../../src'
import React, { Component, type ReactNode } from 'react'
import { renderHook, render, act } from '@testing-library/react'
import type { Storage as StorageAdapter, StorageChangeListener } from '../../../src/@types/storage'
import type { PersistedStateDefinition } from '../../../src/@types/hook'
import { catchThrown } from '../../helpers/outcomes'
import { setupSync } from './fixtures'

// Cases on the shipped localStorage adapter share one store, so each starts from an empty one.
beforeEach(() => {
  localStorage.clear()
})

// `getDerivedStateFromError` is static and has no props, so the boundary reports into this array.
const caughtErrors: unknown[] = []

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError(error: unknown): { failed: boolean } {
    caughtErrors.push(error)

    return { failed: true }
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children
  }
}

const Consumer = ({ definition }: { definition: PersistedStateDefinition }) => {
  usePersistedState(definition, 'foo', 'initial')

  return null
}

describe('a read that fails as the hook subscribes', () => {
  beforeEach(() => {
    caughtErrors.length = 0
  })

  test('leaves no listener behind', () => {
    const listeners = new Set<StorageChangeListener>()
    let reads = 0
    const throwingStorage: StorageAdapter = {
      get: () => {
        reads += 1

        // The render reads first; the read made as the hook subscribes fails.
        if (reads > 1) throw new Error('backend unavailable')

        return {}
      },
      set: () => undefined,
      remove: () => undefined,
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
    const definition = definePersistedState('throwing', throwingStorage)

    // The reset drops the kind probe, so the test counts the subscription's read alone.
    reads = 0

    vi.spyOn(console, 'error').mockImplementation(() => {})

    const { unmount } = render(
      <Boundary>
        <Consumer definition={definition} />
      </Boundary>,
    )

    unmount()

    expect(reads).toBeGreaterThan(1)
    // The failure surfaces to the component tree rather than being swallowed.
    expect(caughtErrors).toEqual([new Error('backend unavailable')])
    // An effect that throws never hands React its cleanup, so a listener added
    // before the failing read would stay registered for good.
    expect(listeners.size).toBe(0)
  })
})

describe('write failures', () => {
  test.each([
    ['an empty shared entry', '', SyntaxError],
    ['an unreadable entry', '{"alpha":"one"', SyntaxError],
    ['a non-object entry', 'null', TypeError],
  ])('throws for %s without replacing its bytes', (_name, persistedEntry, ErrorType) => {
    const { entryKey, set, stored, definition } = setupSync()

    stored[entryKey] = persistedEntry

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result } = renderHook(() => usePersistedState(definition, 'gamma', 'initial'))
    let thrownBySetter: unknown

    consoleError.mockClear()

    act(() => {
      thrownBySetter = catchThrown(() => result.current[1]('requested'))
    })

    expect(thrownBySetter).toBeInstanceOf(ErrorType)
    expect(result.current[0]).toBe('requested')
    expect(stored[entryKey]).toBe(persistedEntry)
    expect(set).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
  })

  test('throws on serialization failure without replacing the entry', () => {
    const persistedEntry = '{"alpha":"one"}'
    const { entryKey, set, stored, definition } = setupSync({ alpha: 'one' })
    const { result } = renderHook(() => usePersistedState<object>(definition, 'gamma', {}))
    const circular: { self?: unknown } = {}
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    let thrownBySetter: unknown

    circular.self = circular

    act(() => {
      thrownBySetter = catchThrown(() => result.current[1](circular))
    })

    expect(thrownBySetter).toBeInstanceOf(TypeError)
    expect(result.current[0]).toBe(circular)
    expect(stored[entryKey]).toBe(persistedEntry)
    expect(set).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
  })

  test('propagates a write-time backend get failure unchanged', () => {
    const failure = new Error('get failed')
    const { get, set, definition } = setupSync()
    const { result } = renderHook(() => usePersistedState(definition, 'gamma', 'initial'))
    let thrownBySetter: unknown

    get.mockImplementationOnce(() => {
      throw failure
    })

    act(() => {
      thrownBySetter = catchThrown(() => result.current[1]('requested'))
    })

    expect(thrownBySetter).toBe(failure)
    expect(result.current[0]).toBe('requested')
    expect(set).not.toHaveBeenCalled()
  })

  test('propagates a backend set failure unchanged', () => {
    const failure = new Error('set failed')
    const { set, definition } = setupSync()
    const { result } = renderHook(() => usePersistedState(definition, 'gamma', 'initial'))
    let thrownBySetter: unknown

    set.mockImplementationOnce(() => {
      throw failure
    })

    act(() => {
      thrownBySetter = catchThrown(() => result.current[1]('requested'))
    })

    expect(thrownBySetter).toBe(failure)
    expect(result.current[0]).toBe('requested')
  })

  test('propagates a backend remove failure unchanged', () => {
    const failure = new Error('remove failed')
    const { remove, definition } = setupSync()

    remove.mockImplementationOnce(() => {
      throw failure
    })

    expect(catchThrown(() => clearPersistedState(definition))).toBe(failure)
  })
})
