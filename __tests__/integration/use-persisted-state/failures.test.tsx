import { clearPersistedState, definePersistedState, usePersistedState } from '../../../src'
import localStorageAdapter from '../../../src/storages/local-storage'
import React, { Component, type ReactNode } from 'react'
import { renderHook, render, act } from '@testing-library/react'
import type { Storage as StorageAdapter, StorageChangeListener } from '../../../src/@types/storage'
import type { PersistedStateDefinition } from '../../../src/@types/hook'
import { catchThrown } from '../../helpers/outcomes'
import { setupSync } from './fixtures'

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
  const rollbackEntryKey = 'persisted_state_hook:rollback'

  test.each([
    ['an empty shared entry', '', SyntaxError],
    ['an unreadable entry', '{"alpha":"one"', SyntaxError],
    ['a non-object entry', 'null', TypeError],
  ])(
    'throws for %s, without replacing its bytes, and shows the value held before the set',
    (_name, persistedEntry, ErrorType) => {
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
      expect(result.current[0]).toBe('initial')
      expect(stored[entryKey]).toBe(persistedEntry)
      expect(set).not.toHaveBeenCalled()
      expect(consoleError).not.toHaveBeenCalled()
    },
  )

  test('throws on serialization failure without replacing the entry, and shows the value held before the set', () => {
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
    expect(result.current[0]).toEqual({})
    expect(stored[entryKey]).toBe(persistedEntry)
    expect(set).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
  })

  /** Mounts a hook on `gamma`; `writeRequested` sets 'requested' inside `act` and returns what the setter threw. */
  const mountOnGamma = (definition: PersistedStateDefinition) => {
    const { result } = renderHook(() => usePersistedState(definition, 'gamma', 'initial'))
    const writeRequested = (): unknown => {
      let thrownBySetter: unknown

      act(() => {
        thrownBySetter = catchThrown(() => result.current[1]('requested'))
      })

      return thrownBySetter
    }

    return { result, writeRequested }
  }

  test('propagates a write-time backend get failure unchanged, and shows the value held before the set', () => {
    const failure = new Error('get failed')
    const { get, set, definition } = setupSync()
    const { result, writeRequested } = mountOnGamma(definition)

    get.mockImplementationOnce(() => {
      throw failure
    })

    expect(writeRequested()).toBe(failure)
    expect(result.current[0]).toBe('initial')
    expect(set).not.toHaveBeenCalled()
  })

  test('propagates a backend set failure unchanged, and shows the value held before the set', () => {
    const failure = new Error('set failed')
    const { set, definition } = setupSync()
    const { result, writeRequested } = mountOnGamma(definition)

    set.mockImplementationOnce(() => {
      throw failure
    })

    expect(writeRequested()).toBe(failure)
    expect(result.current[0]).toBe('initial')
  })

  test('rolls back to the value held before the set, and keeps that object when another hook writes', () => {
    const definition = definePersistedState('rollback', localStorageAdapter)

    localStorage.setItem(rollbackEntryKey, JSON.stringify({ a: { n: 5 } }))

    const hookA = renderHook(() => usePersistedState<{ n: number }>(definition, 'a', { n: 0 }))
    const hookB = renderHook(() => usePersistedState<{ n: number }>(definition, 'b', { n: 0 }))
    const decodedAtRender = hookA.result.current[0]
    let thrownBySetter: unknown

    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded')
    })

    act(() => {
      thrownBySetter = catchThrown(() => hookA.result.current[1]({ n: 7 }))
    })

    expect(thrownBySetter).toEqual(new Error('quota exceeded'))
    expect(hookA.result.current[0]).toBe(decodedAtRender)

    // The adapter reports this write to every hook of the entry.
    // The hook still holds the item it decoded, so a report of an unchanged item must not give it a new object.
    // It would, if the rollback left the hook holding a value of the caller.
    act(() => {
      hookB.result.current[1]({ n: 60 })
    })

    expect(hookA.result.current[0]).toBe(decodedAtRender)
    expect(localStorage.getItem(rollbackEntryKey)).toBe('{"a":{"n":5},"b":{"n":60}}')
  })

  test('starts the next updater from the rolled-back value', () => {
    const { set, readEntry, definition } = setupSync({ a: 10 })
    const { result } = renderHook(() => usePersistedState<number>(definition, 'a', 0))

    set.mockImplementationOnce(() => {
      throw new Error('quota exceeded')
    })

    act(() => {
      expect(() => result.current[1](previous => previous + 1)).toThrow('quota exceeded')
    })

    expect(result.current[0]).toBe(10)
    expect(readEntry()).toEqual({ a: 10 })

    act(() => {
      result.current[1](previous => previous + 1)
    })

    expect(result.current[0]).toBe(11)
    expect(readEntry()).toEqual({ a: 11 })
  })

  test('keeps a value a landed write left, when a change listener throws', () => {
    const definition = definePersistedState('rollback', localStorageAdapter)

    localStorage.setItem(rollbackEntryKey, JSON.stringify({ a: 5 }))

    const { result } = renderHook(() => usePersistedState<number>(definition, 'a', 0))
    const listenerError = new Error('listener failed')
    let thrownBySetter: unknown

    // A listener on the adapter, as another component's hook would be, that fails once the write has landed.
    // The adapter reports the hook's own write, and the hook takes that report.
    // The rollback then sees a newer value than the set took, so it does nothing.
    const failingListener = (): void => {
      throw listenerError
    }

    localStorageAdapter.onChanged.addListener(failingListener)
    onTestFinished(() => localStorageAdapter.onChanged.removeListener(failingListener))

    act(() => {
      thrownBySetter = catchThrown(() => result.current[1](7))
    })

    expect(thrownBySetter).toBe(listenerError)
    expect(result.current[0]).toBe(7)
    expect(localStorage.getItem(rollbackEntryKey)).toBe('{"a":7}')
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
