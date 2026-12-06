import { act, renderHook, waitFor } from '@testing-library/react'

import type { AsyncStorage } from '../src'

import {
  clearPersistedState,
  createPersistedState,
  definePersistedState,
  useAsyncPersistedState,
  usePersistedState,
} from '../src'
import { local as asyncStorage } from '../src/storages/browser-storage'
import syncStorage from '../src/storages/local-storage'

const SYNC_ENTRY = 'persisted_state_hook:sync-definition'
const ASYNC_ENTRY = 'persisted_state_hook:async-definition'

const syncDefinition = definePersistedState('sync-definition', syncStorage)
const asyncDefinition = definePersistedState('async-definition', asyncStorage)

const readAsyncEntry = async (): Promise<string | undefined> => (await asyncStorage.get(ASYNC_ENTRY))[ASYNC_ENTRY]

describe('module-level hooks', () => {
  beforeEach(async () => {
    localStorage.clear()
    await asyncStorage.remove(ASYNC_ENTRY)
  })

  test('usePersistedState shows the stored value and its setter writes storage and returns undefined', () => {
    localStorage.setItem(SYNC_ENTRY, JSON.stringify({ count: 3 }))

    const { result } = renderHook(() => usePersistedState(syncDefinition, 'count', 0))

    expect(result.current[0]).toBe(3)

    let returned: unknown = 'not called'

    act(() => {
      returned = result.current[1](7)
    })

    expect(returned).toBeUndefined()
    expect(result.current[0]).toBe(7)
    expect(JSON.parse(localStorage.getItem(SYNC_ENTRY) ?? '{}')).toEqual({ count: 7 })
  })

  test('useAsyncPersistedState loads the stored value and its setter resolves and writes storage', async () => {
    await asyncStorage.set({ [ASYNC_ENTRY]: JSON.stringify({ count: 3 }) })

    const { result } = renderHook(() => useAsyncPersistedState(asyncDefinition, 'count', 0))

    await waitFor(() => expect(result.current[0]).toBe(3))

    await act(() => expect(result.current[1](7)).resolves.toBeUndefined())

    expect(result.current[0]).toBe(7)
    expect(JSON.parse((await readAsyncEntry()) ?? '{}')).toEqual({ count: 7 })
  })

  test('resolves a lazy initial value in both hooks when storage holds nothing', async () => {
    const syncHook = renderHook(() => usePersistedState(syncDefinition, 'lazy', () => 5))
    const asyncHook = renderHook(() => useAsyncPersistedState(asyncDefinition, 'lazy', () => 5))

    expect(syncHook.result.current[0]).toBe(5)

    await waitFor(() => expect(asyncHook.result.current[0]).toBe(5))
  })
})

describe('a definition given to the hook of the other kind', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  test('usePersistedState throws a TypeError naming useAsyncPersistedState', () => {
    expect(() => renderHook(() => usePersistedState(asyncDefinition as never, 'count', 0))).toThrow(
      expect.objectContaining({ name: 'TypeError', message: expect.stringContaining('useAsyncPersistedState') }),
    )
  })

  test('useAsyncPersistedState throws a TypeError naming usePersistedState', () => {
    expect(() => renderHook(() => useAsyncPersistedState(syncDefinition as never, 'count', 0))).toThrow(
      expect.objectContaining({ name: 'TypeError', message: expect.stringContaining('usePersistedState') }),
    )
  })

  test('a value that is no definition throws the same TypeError', () => {
    expect(() => renderHook(() => usePersistedState(undefined as never, 'count', 0))).toThrow(
      expect.objectContaining({ name: 'TypeError', message: expect.stringContaining('definePersistedState') }),
    )
    expect(() => renderHook(() => useAsyncPersistedState({} as never, 'count', 0))).toThrow(
      expect.objectContaining({ name: 'TypeError', message: expect.stringContaining('definePersistedState') }),
    )
  })
})

describe('clearPersistedState', () => {
  beforeEach(async () => {
    localStorage.clear()
    await asyncStorage.remove(ASYNC_ENTRY)
  })

  test('removes the entry of a synchronous definition and returns undefined', () => {
    localStorage.setItem(SYNC_ENTRY, JSON.stringify({ count: 3 }))

    expect(clearPersistedState(syncDefinition)).toBeUndefined()
    expect(localStorage.getItem(SYNC_ENTRY)).toBeNull()
  })

  test('returns a promise for an asynchronous definition, and a clear right after a set leaves no entry', async () => {
    const { result } = renderHook(() => useAsyncPersistedState(asyncDefinition, 'count', 0))

    await act(async () => {
      const write = result.current[1](9)
      const removal = clearPersistedState(asyncDefinition)

      expect(removal).toBeInstanceOf(Promise)

      await Promise.all([write, removal])
    })

    expect(await readAsyncEntry()).toBeUndefined()
  })

  test('makes a write queued after an asynchronous clear wait for the removal', async () => {
    const entry = 'persisted_state_hook:queued'
    const items = new Map<string, string>()
    let finishRemoval: (() => void) | undefined
    // `get` is declared async, so detection needs no read; `remove` lands only when the test lets it.
    const deferredStorage: AsyncStorage = {
      get: async keys => {
        const requested = typeof keys === 'string' ? [keys] : keys

        return Object.fromEntries(requested.flatMap(key => (items.has(key) ? [[key, items.get(key) as string]] : [])))
      },
      set: async next => {
        for (const [key, value] of Object.entries(next)) items.set(key, value)
      },
      remove: keys =>
        new Promise(resolve => {
          finishRemoval = () => {
            for (const key of typeof keys === 'string' ? [keys] : keys) items.delete(key)
            resolve()
          }
        }),
      onChanged: { addListener: () => undefined, removeListener: () => undefined, hasListener: () => false },
    }
    const definition = definePersistedState('queued', deferredStorage)
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'count', 0))

    await act(async () => undefined)

    let removal: Promise<void> | undefined
    let write: Promise<void> | undefined

    act(() => {
      removal = clearPersistedState(definition)
      write = result.current[1](7)
    })
    await waitFor(() => expect(finishRemoval).toBeDefined())
    await act(async () => {
      finishRemoval?.()
      await Promise.all([removal, write])
    })

    expect(items.get(entry)).toBe(JSON.stringify({ count: 7 }))
  })
})

describe('createPersistedState given an asynchronous storage', () => {
  test('makes its hook throw a TypeError naming createAsyncPersistedState at the first read, and writes nothing', () => {
    const set = jest.spyOn(asyncStorage, 'set')
    const remove = jest.spyOn(asyncStorage, 'remove')
    const get = jest.spyOn(asyncStorage, 'get')
    const [useRejectedState] = createPersistedState('rejected', asyncStorage as never)

    // Creating the factory reads nothing, as it did before.
    expect(get).not.toHaveBeenCalled()
    expect(() => renderHook(() => useRejectedState('count', 0))).toThrow(
      expect.objectContaining({ name: 'TypeError', message: expect.stringContaining('createAsyncPersistedState') }),
    )
    expect(set).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  test('claims a rejection of the promise its storage returned', () => {
    const rejection = Promise.reject(new Error('backend unavailable'))
    const then = jest.spyOn(rejection, 'then')
    const rejectingStorage = {
      get: () => rejection,
      set: () => undefined,
      remove: () => undefined,
      onChanged: { addListener: () => undefined, removeListener: () => undefined, hasListener: () => false },
    }
    const [useRejectingState] = createPersistedState('rejecting', rejectingStorage as never)

    expect(() => renderHook(() => useRejectingState('count', 0))).toThrow(TypeError)
    expect(then).toHaveBeenCalledWith(undefined, expect.any(Function))
  })
})
