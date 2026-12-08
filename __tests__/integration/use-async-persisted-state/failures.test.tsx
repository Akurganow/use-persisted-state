import { clearPersistedState, definePersistedState, useAsyncPersistedState } from '../../../src'
import { renderHook, act } from '@testing-library/react'
import type { AsyncStorage } from '../../../src/@types/storage'
import type { MockInstance } from 'vitest'
import { flushPendingWork } from '../../helpers/render-harness'
import { startWrite } from '../../helpers/outcomes'
import { setupAsync } from './fixtures'

describe('a backend that fails the read', () => {
  let consoleError: MockInstance

  beforeEach(() => {
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  test('reports the failure and mounts on the initial value', async () => {
    const failure = new Error('storage unavailable')
    const failingStorage: AsyncStorage = {
      get: vi.fn(() => Promise.reject(failure)),
      // Not `async`: `@plq/is` recognises no Vitest mock of an async function (#1044).
      set: vi.fn(() => Promise.resolve(undefined)),
      remove: vi.fn(() => Promise.resolve(undefined)),
      onChanged: {
        addListener: () => undefined,
        removeListener: () => undefined,
        hasListener: () => false,
      },
    }
    const definition = definePersistedState('failing', failingStorage)
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'foo', 'initial'))

    await flushPendingWork()

    // An extension backend rejects on a quota error or an invalidated context.
    // Left unclaimed the rejection terminates the process on Node, and the
    // sync path reports its failures rather than dropping them. Asserting the
    // backend's own error keeps React's logging from satisfying this.
    expect(consoleError).toHaveBeenCalledWith(expect.any(String), failure)
    expect(result.current[0]).toBe('initial')
  })
})

describe('write failures', () => {
  test.each([
    ['an empty shared entry', '', SyntaxError],
    ['an unreadable entry', '{"alpha":"one"', SyntaxError],
    ['a non-object entry', 'null', TypeError],
  ])('rejects for %s, preserves its bytes, and recovers the queue', async (_name, persistedEntry, ErrorType) => {
    const { entryKey, set, stored, definition } = setupAsync()

    stored[entryKey] = persistedEntry

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'gamma', 'initial'))
    let rejection: unknown

    await flushPendingWork()
    consoleError.mockClear()

    await act(async () => {
      try {
        await result.current[1]('requested')
      } catch (error) {
        rejection = error
      }
    })

    expect(rejection).toBeInstanceOf(ErrorType)
    expect(result.current[0]).toBe('requested')
    expect(stored[entryKey]).toBe(persistedEntry)
    expect(set).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()

    stored[entryKey] = '{"alpha":"one"}'

    await act(async () => {
      await result.current[1]('accepted')
    })

    expect(stored[entryKey]).toBe('{"alpha":"one","gamma":"accepted"}')
  })

  test('rejects, rather than throws, when an updater throws', async () => {
    const { definition } = setupAsync({})
    const { result } = renderHook(() => useAsyncPersistedState<number>(definition, 'gamma', 0))

    await flushPendingWork()

    const write = startWrite(() =>
      result.current[1](() => {
        throw new Error('updater failed')
      }),
    )

    await expect(write).rejects.toThrow('updater failed')
  })

  test('rejects on serialization failure, preserves the entry, and recovers the queue', async () => {
    const persistedEntry = '{"alpha":"one"}'
    const { entryKey, set, stored, definition } = setupAsync({ alpha: 'one' })
    const { result } = renderHook(() => useAsyncPersistedState<object>(definition, 'gamma', {}))
    const circular: { self?: unknown } = {}
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    let rejection: unknown

    circular.self = circular
    await flushPendingWork()

    await act(async () => {
      try {
        await result.current[1](circular)
      } catch (error) {
        rejection = error
      }
    })

    expect(rejection).toBeInstanceOf(TypeError)
    expect(result.current[0]).toBe(circular)
    expect(stored[entryKey]).toBe(persistedEntry)
    expect(set).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()

    await act(async () => {
      await result.current[1]({ accepted: true })
    })

    expect(stored[entryKey]).toBe('{"alpha":"one","gamma":{"accepted":true}}')
  })

  test('propagates a write-time backend get failure and recovers the queue', async () => {
    const failure = new Error('get failed')
    const { entryKey, get, set, stored, definition } = setupAsync()
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'gamma', 'initial'))

    await flushPendingWork()
    get.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(result.current[1]('requested')).rejects.toBe(failure)
    })

    expect(result.current[0]).toBe('requested')
    expect(set).not.toHaveBeenCalled()

    await act(async () => {
      await result.current[1]('accepted')
    })

    expect(stored[entryKey]).toBe('{"gamma":"accepted"}')
  })

  test('propagates a backend set failure and recovers the queue', async () => {
    const failure = new Error('set failed')
    const { entryKey, set, stored, definition } = setupAsync()
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'gamma', 'initial'))

    await flushPendingWork()
    set.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(result.current[1]('requested')).rejects.toBe(failure)
    })

    expect(result.current[0]).toBe('requested')
    expect(stored[entryKey]).toBeUndefined()

    await act(async () => {
      await result.current[1]('accepted')
    })

    expect(stored[entryKey]).toBe('{"gamma":"accepted"}')
  })

  test('propagates a backend remove failure and recovers the queue', async () => {
    const failure = new Error('remove failed')
    const persistedEntry = '{"gamma":"kept"}'
    const { entryKey, remove, stored, definition } = setupAsync({ gamma: 'kept' })

    remove.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(clearPersistedState(definition)).rejects.toBe(failure)
    })

    expect(stored[entryKey]).toBe(persistedEntry)

    await act(async () => {
      await clearPersistedState(definition)
    })

    expect(stored[entryKey]).toBeUndefined()
  })
})

describe('a waiting update whose read fails', () => {
  test('rejects, leaves the updater unrun, and lets a later plain value apply at once', async () => {
    // The `1` holds the mount's load, so the record has taken nothing and the updater waits.
    const { get, definition } = setupAsync({ a: 10 }, { deferredReads: 1 })
    const hook = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))
    const updater = vi.fn((previous: number) => previous + 1)

    await flushPendingWork()

    get.mockRejectedValueOnce(new Error('read failed'))

    const rejection = startWrite(() => hook.result.current[1](updater)).catch((err: unknown) => err)

    await flushPendingWork()

    expect(await rejection).toBeInstanceOf(Error)
    expect(updater).not.toHaveBeenCalled()
    expect(hook.result.current[0]).toBe(0)

    act(() => {
      hook.result.current[1](5)
    })

    expect(hook.result.current[0]).toBe(5)
  })
})
