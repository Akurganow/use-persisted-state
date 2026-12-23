import { act, renderHook, waitFor } from '@testing-library/react'

import type { AsyncStorage, Storage, StorageChangeListener } from '../../src'

import { clearPersistedState, definePersistedState, useAsyncPersistedState, usePersistedState } from '../../src'
import { local as asyncStorage } from '../../src/storages/browser-storage'
import syncStorage from '../../src/storages/local-storage'
import { startWrite } from '../helpers/outcomes'
import { createChangeListeners } from '../helpers/create-change-listeners'
import { countRenders, createCountingStorage, settle } from '../helpers/render-loop'

const SYNC_ENTRY = 'persisted_state_hook:sync-definition'
const ASYNC_ENTRY = 'persisted_state_hook:async-definition'

const syncDefinition = definePersistedState('sync-definition', syncStorage)
const asyncDefinition = definePersistedState('async-definition', asyncStorage)

const readAsyncEntry = async (): Promise<string | undefined> => (await asyncStorage.get(ASYNC_ENTRY))[ASYNC_ENTRY]

describe('module-level hooks', () => {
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
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  test('usePersistedState throws a TypeError naming useAsyncPersistedState', () => {
    expect(() => renderHook(() => usePersistedState(asyncDefinition as never, 'count', 0))).toThrow(
      expect.objectContaining({
        name: 'TypeError',
        message:
          'use-persisted-state: usePersistedState got a definition of an asynchronous storage. Use useAsyncPersistedState with it.',
      }),
    )
  })

  test('useAsyncPersistedState throws a TypeError naming usePersistedState', () => {
    expect(() => renderHook(() => useAsyncPersistedState(syncDefinition as never, 'count', 0))).toThrow(
      expect.objectContaining({
        name: 'TypeError',
        message:
          'use-persisted-state: useAsyncPersistedState got a definition of a synchronous storage. Use usePersistedState with it. If the storage is asynchronous, declare its get async, so definePersistedState detects it.',
      }),
    )
  })

  test('a value that is not a definition throws a TypeError naming definePersistedState', () => {
    expect(() => renderHook(() => usePersistedState(undefined as never, 'count', 0))).toThrow(
      expect.objectContaining({
        name: 'TypeError',
        message:
          'use-persisted-state: usePersistedState got a value that is not a definition. Pass the result of definePersistedState(name, storage).',
      }),
    )
    expect(() => renderHook(() => useAsyncPersistedState({} as never, 'count', 0))).toThrow(
      expect.objectContaining({
        name: 'TypeError',
        message:
          'use-persisted-state: useAsyncPersistedState got a value that is not a definition. Pass the result of definePersistedState(name, storage).',
      }),
    )
  })
})

describe('clearPersistedState', () => {
  test('removes the entry of a synchronous definition and returns undefined', () => {
    localStorage.setItem(SYNC_ENTRY, JSON.stringify({ count: 3 }))

    expect(clearPersistedState(syncDefinition)).toBeUndefined()
    expect(localStorage.getItem(SYNC_ENTRY)).toBeNull()
  })

  test('throws a TypeError naming definePersistedState for a value that is not a definition', () => {
    const notADefinition = expect.objectContaining({
      name: 'TypeError',
      message:
        'use-persisted-state: clearPersistedState got a value that is not a definition. Pass the result of definePersistedState(name, storage).',
    })

    expect(() => clearPersistedState(undefined as never)).toThrow(notADefinition)
    expect(() => clearPersistedState((() => undefined) as never)).toThrow(notADefinition)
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
    // Seeds `sibling`, so a write that read the entry before the removal restores it and fails the assertion.
    items.set(entry, JSON.stringify({ sibling: 1 }))

    let removal: Promise<void> | undefined
    let write: Promise<void> | undefined

    act(() => {
      removal = clearPersistedState(definition)
      write = result.current[1](7)
    })
    await waitFor(() => expect(finishRemoval).toBeTypeOf('function'))
    await act(async () => {
      finishRemoval?.()
      await Promise.all([removal, write])
    })

    expect(items.get(entry)).toBe(JSON.stringify({ count: 7 }))
  })
})

describe('an asynchronous hook whose definition is created during render', () => {
  test('definePersistedState called in the component body loads once and settles', async () => {
    const { storage, reads } = createCountingStorage()
    const renders = countRenders()
    const { result } = renderHook(() => {
      renders.render()

      return useAsyncPersistedState(definePersistedState('x', storage), 'k', { a: 0 })
    })

    // Repeats the assertions of
    // 'createAsyncPersistedState called in the component body loads once and settles' in deprecated-factories.test.tsx.
    // jscpd:ignore-start
    await waitFor(() => expect(result.current[0]).toEqual({ a: 1 }))
    await settle()

    expect(renders.count()).toBe(2)
    expect(reads()).toBe(1)
    // jscpd:ignore-end
  })
})

describe('a hook given a definition of another storage or another name', () => {
  const noListeners = { addListener: () => undefined, removeListener: () => undefined, hasListener: () => false }

  // Both kinds keep entries in one map. `get` is declared `async` in the asynchronous one, so detection reads nothing.
  const createMemoryStorage = (): { sync: Storage; async: AsyncStorage; entries: Map<string, string> } => {
    const entries = new Map<string, string>()
    const read = (keys: string | string[]): { [key: string]: string } =>
      Object.fromEntries(
        (typeof keys === 'string' ? [keys] : keys).flatMap(key => {
          const value = entries.get(key)

          return value === undefined ? [] : [[key, value]]
        }),
      )
    const write = (items: { [key: string]: string }): void => {
      for (const [key, value] of Object.entries(items)) entries.set(key, value)
    }
    const erase = (keys: string | string[]): void => {
      for (const key of typeof keys === 'string' ? [keys] : keys) entries.delete(key)
    }

    return {
      entries,
      sync: { get: read, set: write, remove: erase, onChanged: noListeners },
      async: {
        get: async keys => read(keys),
        set: async items => write(items),
        remove: async keys => erase(keys),
        onChanged: noListeners,
      },
    }
  }

  const scenarios = [
    {
      label: 'another storage',
      build: () => {
        const first = createMemoryStorage()
        const second = createMemoryStorage()

        return {
          first: { memory: first, name: 'shared' },
          second: { memory: second, name: 'shared' },
        }
      },
    },
    {
      label: 'another name on one storage',
      build: () => {
        const memory = createMemoryStorage()

        return {
          first: { memory, name: 'one' },
          second: { memory, name: 'two' },
        }
      },
    },
  ]

  const seed = (target: { memory: { entries: Map<string, string> }; name: string }, value: number): void => {
    target.memory.entries.set(`persisted_state_hook:${target.name}`, JSON.stringify({ k: value }))
  }

  const stored = (target: { memory: { entries: Map<string, string> }; name: string }): unknown =>
    JSON.parse(target.memory.entries.get(`persisted_state_hook:${target.name}`) ?? 'null')

  test.each(scenarios)(
    'a synchronous hook switched to $label shows the new entry at once and writes only it',
    ({ build }) => {
      const { first, second } = build()

      seed(first, 1)
      seed(second, 100)

      const firstDefinition = definePersistedState(first.name, first.memory.sync)
      const secondDefinition = definePersistedState(second.name, second.memory.sync)
      const shown: number[] = []
      const { result, rerender } = renderHook(
        ({ definition }) => {
          const state = usePersistedState(definition, 'k', 0)

          shown.push(state[0])

          return state
        },
        { initialProps: { definition: firstDefinition } },
      )

      expect(result.current[0]).toBe(1)

      const renderedBefore = shown.length

      rerender({ definition: secondDefinition })

      expect(shown.slice(renderedBefore).every(value => value === 100)).toBe(true)
      expect(result.current[0]).toBe(100)

      act(() => {
        result.current[1](previous => previous + 1)
      })

      expect(result.current[0]).toBe(101)
      expect(stored(second)).toEqual({ k: 101 })
      expect(stored(first)).toEqual({ k: 1 })
    },
  )

  test.each(scenarios)(
    'an asynchronous hook switched to $label shows its initial value, loads the new entry and writes only it',
    async ({ build }) => {
      const { first, second } = build()

      seed(first, 1)
      seed(second, 100)

      const firstDefinition = definePersistedState(first.name, first.memory.async)
      const secondDefinition = definePersistedState(second.name, second.memory.async)
      const shown: number[] = []
      const { result, rerender } = renderHook(
        ({ definition }) => {
          const state = useAsyncPersistedState(definition, 'k', 0)

          shown.push(state[0])

          return state
        },
        { initialProps: { definition: firstDefinition } },
      )

      await waitFor(() => expect(result.current[0]).toBe(1))

      const renderedBefore = shown.length

      rerender({ definition: secondDefinition })

      expect(shown[renderedBefore]).toBe(0)
      expect(shown.slice(renderedBefore)).not.toContain(1)

      await waitFor(() => expect(result.current[0]).toBe(100))
      // Repeats the closing steps of
      // 'a synchronous hook switched to $label shows the new entry at once and writes only it' above.
      // jscpd:ignore-start
      await act(() => result.current[1](previous => previous + 1))

      expect(result.current[0]).toBe(101)
      expect(stored(second)).toEqual({ k: 101 })
      expect(stored(first)).toEqual({ k: 1 })
      // jscpd:ignore-end
    },
  )

  test.each(scenarios)(
    'an asynchronous hook switched to $label has no value, so an updater given before the new load waits for it',
    async ({ build }) => {
      // Fails if the hook keeps its value across the switch: it shows 2, the updater on 1.
      // Repeats the setup of
      // 'an asynchronous hook switched to $label shows its initial value, loads the new entry and writes only it'
      // above.
      // jscpd:ignore-start
      const { first, second } = build()

      seed(first, 1)
      seed(second, 100)

      const firstDefinition = definePersistedState(first.name, first.memory.async)
      const secondDefinition = definePersistedState(second.name, second.memory.async)
      // jscpd:ignore-end
      const { result, rerender } = renderHook(({ definition }) => useAsyncPersistedState(definition, 'k', 0), {
        initialProps: { definition: firstDefinition },
      })

      await waitFor(() => expect(result.current[0]).toBe(1))

      rerender({ definition: secondDefinition })

      // No `await` sits between `rerender` and `startWrite`, so no microtask runs, and the new load has not landed.
      const write = startWrite(() => result.current[1](previous => previous + 1))

      // The updater waits, so the hook shows its initial 0.
      expect(result.current[0]).toBe(0)

      await act(() => write)

      expect(result.current[0]).toBe(101)
      expect(stored(second)).toEqual({ k: 101 })
    },
  )
})

describe('a hook switched to a definition of another storage', () => {
  // Holds nothing and keeps the listeners it was given. `get` is declared `async` in the asynchronous one.
  const createListenerStorage = (): { sync: Storage; async: AsyncStorage; listeners: Set<StorageChangeListener> } => {
    const { listeners, onChanged } = createChangeListeners()

    return {
      listeners,
      sync: { get: () => ({}), set: () => undefined, remove: () => undefined, onChanged },
      async: { get: async () => ({}), set: async () => undefined, remove: async () => undefined, onChanged },
    }
  }

  test.each([
    {
      label: 'synchronous',
      renderHookFor: (
        first: ReturnType<typeof createListenerStorage>,
        second: ReturnType<typeof createListenerStorage>,
      ) => {
        const firstDefinition = definePersistedState('listeners', first.sync)
        const secondDefinition = definePersistedState('listeners', second.sync)
        const { rerender, unmount } = renderHook(({ definition }) => usePersistedState(definition, 'k', 0), {
          initialProps: { definition: firstDefinition },
        })

        return { switchToSecond: () => rerender({ definition: secondDefinition }), unmount }
      },
    },
    {
      label: 'asynchronous',
      renderHookFor: (
        first: ReturnType<typeof createListenerStorage>,
        second: ReturnType<typeof createListenerStorage>,
      ) => {
        const firstDefinition = definePersistedState('listeners', first.async)
        const secondDefinition = definePersistedState('listeners', second.async)
        const { rerender, unmount } = renderHook(({ definition }) => useAsyncPersistedState(definition, 'k', 0), {
          initialProps: { definition: firstDefinition },
        })

        return { switchToSecond: () => rerender({ definition: secondDefinition }), unmount }
      },
    },
  ])('the $label hook moves its listener from the first storage to the second', async ({ renderHookFor }) => {
    const first = createListenerStorage()
    const second = createListenerStorage()
    let hook: ReturnType<typeof renderHookFor> | undefined

    await act(async () => {
      hook = renderHookFor(first, second)
    })

    expect([first.listeners.size, second.listeners.size]).toEqual([1, 0])

    await act(async () => hook?.switchToSecond())

    expect([first.listeners.size, second.listeners.size]).toEqual([0, 1])

    await act(async () => hook?.unmount())

    expect([first.listeners.size, second.listeners.size]).toEqual([0, 0])
  })
})
