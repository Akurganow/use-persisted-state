/** What only the hook of a synchronous storage promises, and what it does with the bundled `localStorage` adapter. */
import { useLayoutEffect } from 'react'
import { act, renderHook } from '@testing-library/react'
import {
  type AsyncPersistedStateDefinition,
  clearPersistedState,
  definePersistedState,
  type PersistedStateDefinition,
  type Storage,
  usePersistedState,
} from '../../src'
import localStorageAdapter from '../../src/storages/local-storage'
import { errorOf, setupAsync, setupSync } from '../helpers/storage-backend'

const mount = (definition: PersistedStateDefinition) => {
  const values: number[] = []
  const { result, rerender, unmount } = renderHook(() => {
    const state = usePersistedState<number>(definition, 'a', 0)

    values.push(state[0])

    return state
  })

  return { result, rerender, unmount, values }
}

const increment = (value: number): number => value + 1

const failNextGet = (storage: Storage): void => {
  vi.spyOn(storage, 'get').mockImplementationOnce(() => {
    throw new Error('read failed')
  })
}

describe('usePersistedState', () => {
  test('shows the stored value in every render, from the first', () => {
    expect(mount(setupSync('{"a":1}').definition).values).toEqual([1])
  })

  test('reads no storage when its component renders again', () => {
    const { definition, storage } = setupSync('{"a":1}')
    const { rerender } = mount(definition)
    const get = vi.spyOn(storage, 'get')

    rerender()

    expect(get).not.toHaveBeenCalled()
  })

  test('has written the value when its setter returns', () => {
    const { definition, entry } = setupSync()
    const { result } = mount(definition)

    act(() => {
      result.current[1](1)
      expect(entry()).toEqual({ a: 1 })
      result.current[1](increment)
      expect(entry()).toEqual({ a: 2 })
    })
  })

  test('shows what a storage listener sets during the write of another value', () => {
    const { result } = mount(definePersistedState('app', localStorageAdapter))
    const restoreLimit = () => {
      if (JSON.parse(localStorage.getItem('persisted_state_hook:app') ?? '{}').a > 10) {
        result.current[1](10)
      }
    }

    localStorageAdapter.onChanged.addListener(restoreLimit)
    act(() => result.current[1](50))
    localStorageAdapter.onChanged.removeListener(restoreLimit)

    expect(result.current[0]).toBe(10)
    expect(localStorage.getItem('persisted_state_hook:app')).toBe('{"a":10}')
  })

  test('shows what a storage listener sets during a clear', () => {
    const { definition, onChanged, text, entry } = setupSync('{"a":1}')
    const { result } = mount(definition)

    onChanged.addListener(() => {
      if (text() === undefined) result.current[1](7)
    })
    act(() => clearPersistedState(definition))

    expect([result.current[0], entry()]).toEqual([7, { a: 7 }])
  })

  test('shows what a storage listener writes past the hook before it throws', async () => {
    const { definition, onChanged, changeSilently, entry } = setupSync('{"a":1}')
    const { result } = mount(definition)
    const brokenListener = new Error('broken listener')

    onChanged.addListener(() => {
      changeSilently('{"a":7}')
      throw brokenListener
    })

    expect(await errorOf(() => result.current[1](2))).toBe(brokenListener)
    expect([result.current[0], entry()]).toEqual([7, { a: 7 }])
  })

  test('throws the error of the write and keeps the value when the read after it fails too', async () => {
    const { definition, storage } = setupSync('{"a":1}')
    const { result } = mount(definition)
    const failedWrite = new Error('write failed')

    vi.spyOn(storage, 'set').mockImplementationOnce(() => {
      failNextGet(storage)
      throw failedWrite
    })

    expect(await errorOf(() => result.current[1](2))).toBe(failedWrite)
    expect(result.current[0]).toBe(1)
  })

  test('throws the error of a clear and keeps the value when the read after it fails too', async () => {
    const { definition, storage } = setupSync('{"a":1}')
    const { result } = mount(definition)
    const denied = new Error('denied')

    vi.spyOn(storage, 'remove').mockImplementationOnce(() => {
      failNextGet(storage)
      throw denied
    })
    expect(await errorOf(() => clearPersistedState(definition))).toBe(denied)
    expect(result.current[0]).toBe(1)
  })

  test('keeps the entries of two names on one storage apart', () => {
    const first = mount(definePersistedState('first', localStorageAdapter))
    const second = mount(definePersistedState('second', localStorageAdapter))

    act(() => first.result.current[1](1))
    act(() => second.result.current[1](2))

    expect([first.result.current[0], second.result.current[0]]).toEqual([1, 2])
    expect(localStorage.getItem('persisted_state_hook:first')).toBe('{"a":1}')
    expect(localStorage.getItem('persisted_state_hook:second')).toBe('{"a":2}')
  })

  test('leaves no listener behind when the read fails as the hook subscribes', () => {
    const { definition, failNextRead, listeners } = setupSync('{"a":1}')
    const failed = new Error('read failed')

    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() =>
      renderHook(() => {
        // A layout effect runs after the render has read the value, and before the hook subscribes.
        useLayoutEffect(() => failNextRead(failed), [])

        return usePersistedState(definition, 'a', 0)
      }),
    ).toThrow(failed)
    expect(listeners.size).toBe(0)
  })

  test('keeps values after the last hook unmounts when the browser denies storage', async () => {
    vi.spyOn(globalThis.window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    vi.resetModules()

    const { default: deniedAdapter } = await vi.importActual<{ default: Storage }>('../../src/storages/local-storage')
    const definition = definePersistedState('app', deniedAdapter)
    const first = mount(definition)

    act(() => first.result.current[1](increment))
    act(() => first.result.current[1](increment))
    first.unmount()

    expect(mount(definition).result.current[0]).toBe(2)
  })

  test('names the other hook for an asynchronous definition, and definePersistedState for anything else', () => {
    const asynchronous: AsyncPersistedStateDefinition = setupAsync().definition

    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => mount(asynchronous as never)).toThrow(/Use useAsyncPersistedState with it/)
    expect(() => mount(undefined as never)).toThrow(/definePersistedState\(name, storage\)/)
    expect(() => clearPersistedState({} as never)).toThrow(/definePersistedState\(name, storage\)/)
  })

  test('refuses a get that returns a promise, instead of reading the entry as empty', async () => {
    let calls = 0
    // Not a `vi.fn`, which would handle the rejection itself. Vitest fails the run on one that nobody handles.
    const get = () => {
      calls += 1

      // The first call is the probe of definePersistedState. It throws, so the storage counts as synchronous.
      if (calls === 1) throw new Error('not ready')

      return Promise.reject(new Error('offline'))
    }
    const definition = definePersistedState('app', { ...setupSync().storage, get } as unknown as Storage)

    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => mount(definition)).toThrow(/Declare its get async/)

    // An unhandled rejection is reported only after a turn of the event loop, so the test waits for one.
    await new Promise(resolve => setTimeout(resolve, 0))
  })
})
