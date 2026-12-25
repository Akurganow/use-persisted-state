/** What only the hook of an asynchronous storage promises. */
import { act, renderHook } from '@testing-library/react'
import {
  type AsyncPersistedStateDefinition,
  clearPersistedState,
  type PersistedStateDefinition,
  useAsyncPersistedState,
} from '../../src'
import { errorOf, settle, setupAsync, setupSync } from '../helpers/storage-backend'

const mount = (definition: AsyncPersistedStateDefinition) =>
  renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

const increment = (value: number): number => value + 1

describe('useAsyncPersistedState', () => {
  test('says that it loads until the first read has ended', async () => {
    const { result } = mount(setupAsync('{"a":1}').definition)

    expect([result.current[0], result.current[2]]).toEqual([0, { isLoading: true }])

    await settle()
    expect([result.current[0], result.current[2]]).toEqual([1, { isLoading: false }])
  })

  test('shows the last known value without loading when it mounts later', async () => {
    const { definition } = setupAsync('{"a":1}')
    const first = mount(definition)

    await settle()
    first.unmount()

    const { result } = mount(definition)

    expect([result.current[0], result.current[2]]).toEqual([1, { isLoading: false }])
  })

  test('logs a read that fails, ends the loading, and starts a later updater from storage', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { definition, failNextRead, entry } = setupAsync('{"a":10}')
    const gone = new Error('gone')

    failNextRead(gone)

    const { result } = mount(definition)

    await settle()
    expect([result.current[0], result.current[2]]).toEqual([0, { isLoading: false }])
    expect(consoleError).toHaveBeenCalledExactlyOnceWith(expect.any(String), gone)

    act(() => void result.current[1](increment))
    expect(result.current[0]).toBe(0)

    await settle()
    expect([result.current[0], entry()]).toEqual([11, { a: 11 }])
  })

  test('holds an updater given before the load, and starts it from the stored value', async () => {
    const { definition, entry } = setupAsync('{"a":10}')
    const { result } = mount(definition)
    let write = Promise.resolve()

    act(() => {
      write = result.current[1](increment)
    })
    expect(result.current[0]).toBe(0)

    await act(() => write)
    expect(result.current[0]).toBe(11)
    expect(entry()).toEqual({ a: 11 })
  })

  test('shows a plain value set before the load at once, with a later updater on it, and keeps both', async () => {
    const { definition, entry } = setupAsync('{"a":10}')
    const { result } = mount(definition)

    act(() => {
      void result.current[1](5)
      void result.current[1](increment)
    })
    expect(result.current[0]).toBe(6)

    await settle()
    expect([result.current[0], entry()]).toEqual([6, { a: 6 }])
  })

  test('shows a value at once, writes in call order, and resolves each set after its write', async () => {
    const { definition, entry } = setupAsync('{"a":1}')
    const { result } = mount(definition)
    const landed: unknown[] = []

    await settle()
    act(() => {
      void result.current[1](2).then(() => landed.push(entry()))
      void result.current[1](value => value * 10).then(() => landed.push(entry()))
    })
    expect([result.current[0], entry()]).toEqual([20, { a: 1 }])

    await settle()
    expect(landed).toEqual([{ a: 2 }, { a: 20 }])
  })

  test('shows the object of an updater while its write is pending, and keeps that object', async () => {
    const { definition } = setupAsync('{"a":{"n":1}}')
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'a', { n: 0 }))

    await settle()
    act(() => void result.current[1](({ n }) => ({ n: n + 1 })))

    const shown = result.current[0]

    expect(shown).toEqual({ n: 2 })
    await settle()
    expect(result.current[0]).toBe(shown)
  })

  test('rejects with the error of the write and keeps the value when the read after it fails too', async () => {
    const { definition, storage, failNextRead } = setupAsync('{"a":1}')
    const { result } = mount(definition)
    const denied = new Error('denied')

    await settle()
    // The failure is armed inside the write, because otherwise the read before the write would take it.
    vi.spyOn(storage, 'set').mockImplementationOnce(async () => {
      failNextRead(new Error('gone'))
      throw denied
    })

    expect(await errorOf(() => result.current[1](2))).toBe(denied)
    expect(result.current[0]).toBe(1)
  })

  test('starts the updater behind a failed set from what storage holds', async () => {
    const { definition, failNextWrite, entry } = setupAsync('{"a":1}')
    const { result } = mount(definition)

    await settle()
    failNextWrite(new Error('no space'))
    act(() => {
      result.current[1](50).catch(() => undefined)
      void result.current[1](increment)
    })
    expect(result.current[0]).toBe(51)

    await settle()
    expect([result.current[0], entry()]).toEqual([2, { a: 2 }])
  })

  test('keeps the change of another tab that lands between a set and its write, and shows the next one', async () => {
    const { definition, changeElsewhere, entry } = setupAsync('{"a":1}')
    const { result } = mount(definition)

    await settle()
    act(() => void result.current[1](2))
    await changeElsewhere('{"a":1,"b":5}')

    expect([result.current[0], entry()]).toEqual([2, { a: 2, b: 5 }])

    await changeElsewhere('{"a":1}')
    expect(result.current[0]).toBe(1)
  })

  test('shows a change of another tab that lands while the first read runs', async () => {
    const { definition, changeElsewhere } = setupAsync('{"a":1}')
    const { result } = mount(definition)

    // The read has started with the old value, and answers a task later.
    await act(async () => {})
    await changeElsewhere('{"a":2}')

    expect(result.current[0]).toBe(2)
  })

  test('keeps the changes of another tab that land while a set reads the entry', async () => {
    const { definition, storage, changeDuringReads, entry } = setupAsync('{"a":1}')
    const { result } = mount(definition)

    await settle()
    changeDuringReads(storage, ['{"a":100,"b":1}', '{"a":200,"b":2}'])
    act(() => void result.current[1](increment))
    await settle()

    expect([result.current[0], entry()]).toEqual([201, { a: 201, b: 2 }])
  })

  test('lands a set, and the clear behind it, while another tab never stops writing', async () => {
    const { definition, storage, changeDuringReads } = setupAsync('{"a":1}')
    const { result } = mount(definition)
    const landed: string[] = []

    await settle()
    changeDuringReads(storage, Array(1000).fill('{"a":0}'))
    act(() => {
      void result.current[1](2).then(() => landed.push('set'))
      void clearPersistedState(definition).then(() => landed.push('clear'))
    })
    await settle()

    expect(landed).toEqual(['set', 'clear'])
  })

  test('starts an updater from storage when a clear ran before the first read', async () => {
    const { definition, changeSilently, entry } = setupAsync('{"a":1}')

    await clearPersistedState(definition)
    changeSilently('{"a":10}')

    const { result } = mount(definition)

    act(() => void result.current[1](increment))

    const shownBeforeRead = result.current[0]

    await settle()
    expect([shownBeforeRead, result.current[0], entry()]).toEqual([0, 11, { a: 11 }])
  })

  test('keeps the value when the read after a change fails, and logs the error', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { definition, failNextRead, changeElsewhere } = setupAsync('{"a":1}')
    const { result } = mount(definition)
    const failed = new Error('read failed')

    await settle()
    failNextRead(failed)
    await changeElsewhere('{"a":2}')

    expect(result.current[0]).toBe(1)
    expect(consoleError).toHaveBeenCalledExactlyOnceWith(expect.any(String), failed)
  })

  test('runs a clear after the writes given before it, and before the writes given after it', async () => {
    const { definition, text, entry } = setupAsync('{"a":1,"b":1}')
    const { result } = mount(definition)

    await settle()
    act(() => {
      void result.current[1](2)
      void clearPersistedState(definition)
    })
    await settle()
    expect([result.current[0], text()]).toEqual([0, undefined])

    act(() => {
      void clearPersistedState(definition)
      void result.current[1](3)
    })
    await settle()
    expect([result.current[0], entry()]).toEqual([3, { a: 3 }])
  })

  test('rejects a clear that fails, and keeps the value', async () => {
    const { definition, failNextWrite, entry } = setupAsync('{"a":1}')
    const { result } = mount(definition)
    const denied = new Error('denied')

    await settle()
    failNextWrite(denied)
    await expect(clearPersistedState(definition)).rejects.toBe(denied)
    expect([result.current[0], entry()]).toEqual([1, { a: 1 }])
  })

  test('names the other hook for a synchronous definition, and definePersistedState for anything else', () => {
    const synchronous: PersistedStateDefinition = setupSync().definition

    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => mount(synchronous as never)).toThrow(/Use usePersistedState with it/)
    expect(() => mount({} as never)).toThrow(/definePersistedState\(name, storage\)/)
  })
})
