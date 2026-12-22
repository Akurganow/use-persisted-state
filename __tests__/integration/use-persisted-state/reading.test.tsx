import { definePersistedState, usePersistedState } from '../../../src'
import storage from '../../../src/storages/local-storage'
import { renderHook, act } from '@testing-library/react'
import { setupSync } from './fixtures'

describe('reference initial values', () => {
  const definition = definePersistedState('loop', storage)

  test('does not re-render endlessly when initialValue is an inline object and a value is already persisted', () => {
    localStorage.setItem('persisted_state_hook:loop', JSON.stringify({ inlineObject: { count: 1 } }))

    // With the defect present the sync effect loop would exhaust React's update
    // depth or hang the runner, so the run is capped by an explicit render budget.
    const renderBudget = 60
    let renders = 0

    const { result } = renderHook(() => {
      renders += 1

      if (renders > renderBudget) {
        throw new Error(`exceeded render budget of ${renderBudget}: infinite render loop`)
      }

      return usePersistedState(definition, 'inlineObject', { count: 0 })
    })

    expect(result.current[0]).toEqual({ count: 1 })
  })
})

// A read that took a stored falsy value for an absent one would be corrected by the read made as the hook
// subscribes, one render later, so the value of every render has to be checked, not only the last.
describe('a stored falsy value', () => {
  test.each<[string, number | boolean | null, number | boolean]>([
    ['0', 0, 7],
    ['false', false, true],
    ['null', null, 7],
  ])('%s is shown in every render, from the first', (_label, stored, initial) => {
    const { definition } = setupSync({ flag: stored })
    const rendered: (number | boolean)[] = []

    renderHook(() => {
      const [value] = usePersistedState(definition, 'flag', initial)

      rendered.push(value)
    })

    expect(new Set(rendered)).toEqual(new Set([stored]))
  })
})

// The mount-time read also logs when it fails, and the read made as the hook subscribes logs the same
// message again, so only the first render shows that the mount-time read reported it.
describe('a malformed entry', () => {
  test('is reported while the hook mounts, not only when it subscribes', () => {
    const { stored, entryKey, definition } = setupSync()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let loggedInFirstRender: unknown[][] | undefined

    stored[entryKey] = '{broken'

    renderHook(() => {
      usePersistedState(definition, 'foo', 'initial')
      loggedInFirstRender ??= [...consoleError.mock.calls]
    })

    expect(loggedInFirstRender).toContainEqual([
      "use-persisted-state: Can't parse value from storage",
      expect.anything(),
    ])
  })
})

describe('foreign entries under the factory key', () => {
  const entryKey = 'persisted_state_hook:foreign'
  const definition = definePersistedState('foreign', storage)

  /** Stores `entry` as it is, then mounts a hook on `foo` with `console.error` silenced and spied on. */
  const mountOnEntry = (entry: string, initialValue: string) => {
    localStorage.setItem(entryKey, entry)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result } = renderHook(() => usePersistedState(definition, 'foo', initialValue))

    return { consoleError, result }
  }

  test('reports an empty stored entry and falls back to the initial value', () => {
    const { consoleError, result } = mountOnEntry('', 'initial')

    expect(result.current[0]).toBe('initial')
    expect(consoleError).toHaveBeenCalledWith(expect.any(String), expect.any(SyntaxError))
  })

  test('does not read an inherited constructor as a persisted value', () => {
    localStorage.setItem(entryKey, '{}')

    const { result } = renderHook(() => usePersistedState(definition, 'constructor', 'initial'))

    expect(result.current[0]).toBe('initial')
  })

  // `constructor` is an inherited data property; `__proto__` is an accessor on
  // `Object.prototype`, so it breaks under assignment where `constructor` does not.
  test('round-trips a __proto__ key without touching the prototype', () => {
    localStorage.setItem(entryKey, '{"alpha":"kept"}')

    const { result } = renderHook(() => usePersistedState(definition, '__proto__', 'initial'))

    expect(result.current[0]).toBe('initial')

    act(() => {
      result.current[1]('written')
    })

    expect(localStorage.getItem(entryKey)).toBe('{"alpha":"kept","__proto__":"written"}')

    const { result: reader } = renderHook(() => usePersistedState(definition, '__proto__', 'fresh initial'))

    expect(reader.current[0]).toBe('written')
  })

  test('reports a non-object JSON entry and mounts on its initial value', () => {
    const { consoleError, result } = mountOnEntry('5', 'initial')

    expect(result.current[0]).toBe('initial')
    expect(consoleError).toHaveBeenCalledWith(expect.any(String), expect.any(TypeError))
  })
})
