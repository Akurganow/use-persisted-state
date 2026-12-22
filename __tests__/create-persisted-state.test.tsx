import { createPersistedState } from '../src'
import storage from '../src/storages/local-storage'
import createStorage from '../src/utils/create-web-storage'
import React, {
  Component,
  Profiler,
  type ReactNode,
  Suspense,
  memo,
  startTransition,
  useEffect,
  useLayoutEffect,
  useState,
} from 'react'
import { renderHook, render, cleanup, act, screen } from '@testing-library/react'
import type { Storage as StorageAdapter, StorageChangeListener } from '../src/@types/storage'
import type { UsePersistedState } from '../src/@types/hook'

/** A silent backend: unlike the async fake, it never fires a change event for its own writes. */
function createFakeSyncStorage(entries: { [key: string]: string } = {}) {
  const stored: { [key: string]: string } = { ...entries }
  const get = jest.fn((keys: string | string[]) => {
    const result: { [key: string]: string } = {}

    for (const key of Array.isArray(keys) ? keys : [keys]) {
      if (key in stored) result[key] = stored[key]
    }

    return result
  })
  const set = jest.fn((items: { [key: string]: string }) => {
    Object.assign(stored, items)
  })
  const remove = jest.fn((keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) delete stored[key]
  })
  const fakeStorage: StorageAdapter = {
    get,
    set,
    remove,
    onChanged: {
      addListener: () => undefined,
      removeListener: () => undefined,
      hasListener: () => false,
    },
  }

  return { fakeStorage, get, set, remove, stored }
}

describe('hook defined correctly', () => {
  const [usePersistedState, clear] = createPersistedState('test', storage)

  beforeEach(() => {
    cleanup()
    clear()
    localStorage.clear()
  })

  test('is callable', () => {
    const { result } = renderHook(() => usePersistedState('foo', 'bar'))

    expect(usePersistedState).toBeDefined()
    expect(clear).toBeDefined()
    expect(result.current).toBeDefined()
    expect(localStorage.setItem).not.toHaveBeenCalled()

    act(() => {
      result.current[1]('baz')
    })

    // Keeps the negative assertion above honest: a dead write path would satisfy
    // it exactly as well as rendering-writes-nothing does.
    expect(localStorage.setItem).toHaveBeenCalledTimes(1)
  })

  test('localstorage called correctly', () => {
    const { result } = renderHook(() => usePersistedState('foo', 'bar'))
    const expected = JSON.stringify({ foo: 'baz' })

    act(() => {
      result.current[1]('baz')
    })

    expect(localStorage.setItem).toHaveBeenLastCalledWith('persisted_state_hook:test', expected)
    expect(localStorage.__STORE__['persisted_state_hook:test']).toEqual(expected)
  })
})

describe('hook works on SSR', () => {
  const testingSSRStorage = createStorage(undefined as unknown as Storage)
  const [usePersistedState, clear] = createPersistedState('test', testingSSRStorage)

  test('is callable', () => {
    const { result } = renderHook(() => usePersistedState('foo', 'bar'))

    expect(usePersistedState).toBeDefined()
    expect(clear).toBeDefined()
    expect(result.current).toBeDefined()
  })

  test('localstorage called correctly', () => {
    const { result } = renderHook(() => usePersistedState('foo', 'bar'))

    act(() => {
      result.current[1]('baz')
    })

    expect(result.current[0]).toBe('baz')
  })
})

describe('reference initial values', () => {
  const [usePersistedState] = createPersistedState('loop', storage)

  beforeEach(() => {
    cleanup()
    localStorage.clear()
  })

  test('does not re-render endlessly when initialValue is an inline object and a value is already persisted', () => {
    localStorage.setItem('persisted_state_hook:loop', JSON.stringify({ inlineObject: { count: 1 } }))

    // With the defect present the sync effect loop would exhaust React's update
    // depth or hang jest, so the run is capped by an explicit render budget.
    const renderBudget = 60
    let renders = 0

    const { result } = renderHook(() => {
      renders += 1

      if (renders > renderBudget) {
        throw new Error(`exceeded render budget of ${renderBudget}: infinite render loop`)
      }

      return usePersistedState('inlineObject', { count: 0 })
    })

    expect(result.current[0]).toEqual({ count: 1 })
  })
})

describe('functional updates', () => {
  const [usePersistedState] = createPersistedState('updates', storage)

  beforeEach(() => {
    cleanup()
    localStorage.clear()
  })

  test('persists every functional update queued in one batch', () => {
    const { result } = renderHook(() => usePersistedState('count', 0))

    act(() => {
      result.current[1](previous => previous + 1)
      result.current[1](previous => previous + 1)
    })

    expect(result.current[0]).toBe(2)
    expect(JSON.parse(localStorage.__STORE__['persisted_state_hook:updates'])).toEqual({ count: 2 })
  })
})

describe('changing key', () => {
  const [usePersistedState] = createPersistedState('keys', storage)

  beforeEach(() => {
    cleanup()
    localStorage.clear()
  })

  test('follows the key it is given and writes under it', () => {
    localStorage.setItem('persisted_state_hook:keys', JSON.stringify({ alpha: 'ALPHA', beta: 'BETA' }))

    const { result, rerender } = renderHook(({ itemKey }) => usePersistedState(itemKey, ''), {
      initialProps: { itemKey: 'alpha' },
    })

    expect(result.current[0]).toBe('ALPHA')

    rerender({ itemKey: 'beta' })

    expect(result.current[0]).toBe('BETA')

    act(() => {
      result.current[1](previous => `${previous}-edited`)
    })

    // A hook still showing the previous key's value writes that value back under
    // the new key, destroying whatever the new key held.
    expect(result.current[0]).toBe('BETA-edited')
    expect(JSON.parse(localStorage.__STORE__['persisted_state_hook:keys'])).toEqual({
      alpha: 'ALPHA',
      beta: 'BETA-edited',
    })
  })

  test('keeps the identity of the new key value when a sibling key is written after the change', () => {
    localStorage.setItem(
      'persisted_state_hook:keys',
      JSON.stringify({ alpha: { name: 'ALPHA' }, beta: { name: 'BETA' } }),
    )

    const effectRuns = jest.fn()
    const { result, rerender } = renderHook(
      ({ itemKey }) => {
        const [record] = usePersistedState(itemKey, { name: '' })
        const [, setCount] = usePersistedState('count', 0)

        useEffect(() => {
          effectRuns(record)
        }, [record])

        return { record, setCount }
      },
      { initialProps: { itemKey: 'alpha' } },
    )

    rerender({ itemKey: 'beta' })

    expect(result.current.record).toEqual({ name: 'BETA' })
    expect(effectRuns).toHaveBeenCalledTimes(2)

    const recordAfterKeyChange = result.current.record

    act(() => {
      result.current.setCount(1)
    })

    // The value read for the new key came out of storage, so the write of a
    // sibling key leaves its item, and its identity, as they were.
    expect(effectRuns).toHaveBeenCalledTimes(2)
    expect(result.current.record).toBe(recordAfterKeyChange)
  })

  test('keeps a setter returned for the previous key from changing what the new key shows', () => {
    // Silent, so no report of the write can put the right value back afterwards and hide the defect.
    const { fakeStorage, stored } = createFakeSyncStorage({
      'persisted_state_hook:rekeyed': JSON.stringify({ a: 10, b: 20 }),
    })
    const [useRekeyedState] = createPersistedState('rekeyed', fakeStorage)
    const rendered: number[] = []
    const { result, rerender } = renderHook(
      ({ itemKey }) => {
        const state = useRekeyedState<number>(itemKey, 0)

        rendered.push(state[0])

        return state
      },
      { initialProps: { itemKey: 'a' } },
    )
    const setPreviousKey = result.current[1]

    rerender({ itemKey: 'b' })

    expect(result.current[0]).toBe(20)

    rendered.length = 0

    act(() => {
      setPreviousKey(previous => previous + 1)
    })

    // The setter still writes the key it was handed out for, from that key's own value; `b` is what this
    // hook shows now, and it does not even flash another value on the way.
    expect(JSON.parse(stored['persisted_state_hook:rekeyed'])).toEqual({ a: 11, b: 20 })
    expect(result.current[0]).toBe(20)
    expect(rendered.filter(value => value !== 20)).toEqual([])
  })
})

/**
 * A component that suspends by throwing `gate` until it settles. React 18 and 19 both support a thrown
 * promise; `use()` exists only in 19, and the transition cases have to run on both.
 */
function createSuspender(gate: Promise<unknown>): () => null {
  let isSettled = false
  const markSettled = (): void => {
    isSettled = true
  }

  gate.then(markSettled, markSettled)

  return function Suspender(): null {
    if (!isSettled) throw gate

    return null
  }
}

/**
 * Mounts `Consumer` on `alpha` under a parent whose transition to `beta` a never-settling promise holds
 * back: React renders `beta`, throws that render away and keeps `alpha` committed. React also retries the
 * held-back render on its own, and those renders get `beta`, so a consumer that records what is on
 * screen has to record its `alpha` renders only.
 */
function renderWithHeldBackKeyChange(Consumer: (props: { itemKey: string }) => ReactNode) {
  const Suspender = createSuspender(new Promise<never>(() => undefined))
  let setItemKey: (itemKey: string) => void = () => undefined
  // Counts the renders that reach the suspender; each suspends, as the gate has not settled by then.
  let suspendedRenders = 0
  const CountedSuspender = () => {
    suspendedRenders += 1

    return <Suspender />
  }
  const Parent = () => {
    const [itemKey, setKey] = useState('alpha')

    setItemKey = setKey

    return (
      <Suspense fallback={<span data-testid="fallback" />}>
        <Consumer itemKey={itemKey} />
        {itemKey === 'beta' && <CountedSuspender />}
      </Suspense>
    )
  }

  render(<Parent />)

  return {
    holdBackKeyChange: async (): Promise<void> => {
      await act(async () => {
        startTransition(() => setItemKey('beta'))
      })

      // The transition has to have rendered `beta` and been held back, or nothing after this is about a
      // render React discarded.
      expect(suspendedRenders).toBeGreaterThan(0)
      expect(screen.queryByTestId('fallback')).toBeNull()
    },
  }
}

/**
 * A write to the committed key while a key change is held back has to land exactly as it would with
 * nothing held back, not by way of a fresh read of the key that only happens to show the same number.
 */
describe('a write while a key change is held back', () => {
  const entryKey = 'persisted_state_hook:heldBack'

  beforeEach(() => {
    cleanup()
  })

  test('keeps the setter, the subscription, the storage reads and the caller value of a plain write', async () => {
    // Silent, so the write is never reported back and the hook keeps the caller's own object.
    const { fakeStorage, get } = createFakeSyncStorage({
      [entryKey]: JSON.stringify({ alpha: { n: 5 }, beta: { n: 50 } }),
    })
    const [useHeldBackState] = createPersistedState('heldBack', fakeStorage)
    const addListener = jest.spyOn(fakeStorage.onChanged, 'addListener')
    let shownValue: { n: number } | undefined
    let committedSetter: UsePersistedState<{ n: number }>[1] = () => undefined
    let alphaRenderReads = 0
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const readsBeforeHook = get.mock.calls.length
      const [value, setValue] = useHeldBackState(itemKey, { n: 0 })

      if (itemKey === 'alpha') {
        alphaRenderReads += get.mock.calls.length - readsBeforeHook
        shownValue = value
        committedSetter = setValue
      }

      return <span data-testid="value">{value.n}</span>
    })

    // The mount read happens in render on purpose; after it, a write reads nothing while rendering.
    expect(alphaRenderReads).toBe(1)

    alphaRenderReads = 0

    const plainWrite = { n: 6 }

    act(() => {
      committedSetter(plainWrite)
    })

    // With nothing held back, a write shows the caller's own object, so the assertion below can hold.
    expect(shownValue).toBe(plainWrite)
    expect(alphaRenderReads).toBe(0)

    const setterBeforeTransition = committedSetter

    await holdBackKeyChange()

    expect(screen.getByTestId('value')).toHaveTextContent('6')

    const heldBackWrite = { n: 7 }
    const subscriptionsBeforeWrite = addListener.mock.calls.length

    act(() => {
      setterBeforeTransition(heldBackWrite)
    })

    // Reading the key again in place of the write shows the same number, but as a value decoded from
    // storage instead of the caller's own object, after a read a plain write does not make while
    // rendering, with a setter of a new identity, and with the subscription renewed for a key that
    // never changed.
    expect(screen.getByTestId('value')).toHaveTextContent('7')
    expect(shownValue).toBe(heldBackWrite)
    expect(alphaRenderReads).toBe(0)
    expect(committedSetter).toBe(setterBeforeTransition)
    expect(addListener.mock.calls.length).toBe(subscriptionsBeforeWrite)
  })

  test('derives an update from the value it shows, not from what storage holds', async () => {
    const { fakeStorage, stored } = createFakeSyncStorage({ [entryKey]: JSON.stringify({ alpha: 5, beta: 50 }) })
    const [useHeldBackState] = createPersistedState('heldBack', fakeStorage)
    let committedSetter: UsePersistedState<number>[1] = () => undefined
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const [count, setCount] = useHeldBackState(itemKey, 0)

      if (itemKey === 'alpha') committedSetter = setCount

      return <span data-testid="value">{count}</span>
    })

    // Another writer moves `alpha` on without a report, so the hook still shows 5, as it should until
    // something tells it otherwise.
    stored[entryKey] = JSON.stringify({ alpha: 40, beta: 50 })

    await holdBackKeyChange()

    act(() => {
      committedSetter(previous => previous + 1)
    })

    // The discarded render prepared `beta` but never committed it, so `alpha` is still the key on screen
    // and its updater starts from the value shown there.
    expect(screen.getByTestId('value')).toHaveTextContent('6')
    expect(JSON.parse(stored[entryKey])).toEqual({ alpha: 6, beta: 50 })
  })

  test('keeps the value it set when the write throws', async () => {
    const { fakeStorage, set, stored } = createFakeSyncStorage({ [entryKey]: JSON.stringify({ alpha: 5, beta: 50 }) })
    const [useHeldBackState] = createPersistedState('heldBack', fakeStorage)
    let committedSetter: UsePersistedState<number>[1] = () => undefined
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const [count, setCount] = useHeldBackState(itemKey, 0)

      if (itemKey === 'alpha') committedSetter = setCount

      return <span data-testid="value">{count}</span>
    })

    await holdBackKeyChange()

    set.mockImplementationOnce(() => {
      throw new Error('quota exceeded')
    })

    act(() => {
      expect(() => committedSetter(6)).toThrow('quota exceeded')
    })

    // Setters update React state optimistically before persistence. Reading the key again in place of
    // that update would replace the optimistic value with what storage still holds.
    expect(JSON.parse(stored[entryKey])).toEqual({ alpha: 5, beta: 50 })
    expect(screen.getByTestId('value')).toHaveTextContent('6')
  })
})

/**
 * React keeps an update made during render only while nothing of lower priority is pending; otherwise it
 * replays later updates on a state that predates it. A key change made while this hook still has a
 * transition update pending is the case that tells a key change committed as an ordinary update apart.
 */
describe('a key change made while a transition update is still pending', () => {
  const entryKey = 'persisted_state_hook:pendingKey'

  beforeEach(() => {
    cleanup()
  })

  test('keeps the setter, the subscription, the caller value and the optimistic value of the new key', async () => {
    const { fakeStorage, set } = createFakeSyncStorage({ [entryKey]: JSON.stringify({ a: { n: 1 }, b: { n: 3 } }) })
    const [usePendingState] = createPersistedState('pendingKey', fakeStorage)
    const addListener = jest.spyOn(fakeStorage.onChanged, 'addListener')
    const Suspender = createSuspender(new Promise<never>(() => undefined))
    let setItemKey: (itemKey: string) => void = () => undefined
    let setIsSuspended: (isSuspended: boolean) => void = () => undefined
    let setValue: UsePersistedState<{ n: number }>[1] = () => undefined
    let shownValue: { n: number } | undefined
    const Holder = () => {
      const [itemKey, setKey] = useState('a')
      const [isSuspended, setSuspended] = useState(false)
      const [value, setPersisted] = usePendingState(itemKey, { n: 0 })

      setItemKey = setKey
      setIsSuspended = setSuspended
      setValue = setPersisted
      shownValue = value

      return (
        <>
          <span data-testid="value">{value.n}</span>
          <Suspense fallback={null}>{isSuspended && <Suspender />}</Suspense>
        </>
      )
    }

    render(<Holder />)

    // A write to `a` that a held-back transition keeps pending for good.
    await act(async () => {
      startTransition(() => {
        setIsSuspended(true)
        setValue({ n: 9 })
      })
    })

    await act(async () => {
      setItemKey('b')
    })

    expect(screen.getByTestId('value')).toHaveTextContent('3')

    const setterForB = setValue
    const subscriptionsBeforeWrite = addListener.mock.calls.length
    const written = { n: 4 }

    await act(async () => {
      setterForB(written)
    })

    // Replayed on a state that still holds `a`, a write for `b` is dropped and `b` is read again: the
    // number matches, but as a decoded copy, with a new setter and a renewed subscription.
    expect(shownValue).toBe(written)
    expect(setValue).toBe(setterForB)
    expect(addListener.mock.calls.length).toBe(subscriptionsBeforeWrite)

    const thrownWrite = { n: 5 }

    set.mockImplementationOnce(() => {
      throw new Error('quota exceeded')
    })

    await act(async () => {
      expect(() => setterForB(thrownWrite)).toThrow('quota exceeded')
    })

    expect(shownValue).toBe(thrownWrite)
  })

  test('keeps a value a held-back transition set for the new key out of an urgent render', async () => {
    // An urgent render shows what urgent updates produced: the new key's read. A key change dispatched
    // during render would take the record's latest value instead, which a held-back transition has
    // already moved to 7, and show it in a render that transition is not part of.
    const { fakeStorage } = createFakeSyncStorage({ [entryKey]: JSON.stringify({ a: 1, b: 3 }) })
    const [usePendingState] = createPersistedState('pendingKey', fakeStorage)
    const Suspender = createSuspender(new Promise<never>(() => undefined))
    let setItemKey: (itemKey: string) => void = () => undefined
    let setIsSuspended: (isSuspended: boolean) => void = () => undefined
    let setTick: (tick: number) => void = () => undefined
    let setValue: UsePersistedState<number>[1] = () => undefined
    const Holder = () => {
      const [itemKey, setKey] = useState('a')
      const [isSuspended, setSuspended] = useState(false)
      const [tick, setTickState] = useState(0)
      const [value, setPersisted] = usePendingState(itemKey, 0)

      setItemKey = setKey
      setIsSuspended = setSuspended
      setTick = setTickState
      setValue = setPersisted

      return (
        <>
          <span data-testid="value">{`${value}|${tick}`}</span>
          <Suspense fallback={null}>{isSuspended && <Suspender />}</Suspense>
        </>
      )
    }

    render(<Holder />)

    await act(async () => {
      startTransition(() => {
        setIsSuspended(true)
        setValue(9)
      })
    })

    await act(async () => {
      setItemKey('b')
    })

    expect(screen.getByTestId('value')).toHaveTextContent('3|0')

    const setterForB = setValue

    await act(async () => {
      startTransition(() => setterForB(7))
    })

    expect(screen.getByTestId('value')).toHaveTextContent('3|0')

    await act(async () => {
      setTick(1)
    })

    expect(screen.getByTestId('value')).toHaveTextContent('3|1')
  })
})

describe('a value a transition set but never committed', () => {
  beforeEach(() => {
    cleanup()
  })

  test('does not keep an urgent update to that same value from showing', async () => {
    const [useHeldState] = createPersistedState('neverCommitted', createFakeSyncStorage().fakeStorage)
    const Suspender = createSuspender(new Promise<never>(() => undefined))
    let setValue: UsePersistedState<number>[1] = () => undefined
    let setIsSuspended: (isSuspended: boolean) => void = () => undefined
    const Holder = () => {
      const [value, setPersisted] = useHeldState('count', 0)
      const [isSuspended, setSuspended] = useState(false)

      setValue = setPersisted
      setIsSuspended = setSuspended

      return (
        <>
          <span data-testid="value">{value}</span>
          <Suspense fallback={null}>{isSuspended && <Suspender />}</Suspense>
        </>
      )
    }

    render(<Holder />)

    await act(async () => {
      startTransition(() => {
        setIsSuspended(true)
        setValue(5)
      })
    })

    expect(screen.getByTestId('value')).toHaveTextContent('0')

    await act(async () => {
      setValue(5)
    })

    // The transition that set 5 may never commit, so an urgent 5 must show now, as it would with `useState`.
    expect(screen.getByTestId('value')).toHaveTextContent('5')
  })

  test('starts an urgent updater from the value the transition set, which storage already holds', async () => {
    // An updater starts from the last value set for the key, which runs ahead of what is shown while a
    // transition holds it back; starting from the shown 0 would store 1 over the 5 already written.
    const { fakeStorage, stored } = createFakeSyncStorage()
    const [useHeldState] = createPersistedState('aheadOfShown', fakeStorage)
    const Suspender = createSuspender(new Promise<never>(() => undefined))
    let setValue: UsePersistedState<number>[1] = () => undefined
    let setIsSuspended: (isSuspended: boolean) => void = () => undefined
    const Holder = () => {
      const [value, setPersisted] = useHeldState('count', 0)
      const [isSuspended, setSuspended] = useState(false)

      setValue = setPersisted
      setIsSuspended = setSuspended

      return (
        <>
          <span data-testid="value">{value}</span>
          <Suspense fallback={null}>{isSuspended && <Suspender />}</Suspense>
        </>
      )
    }

    render(<Holder />)

    await act(async () => {
      startTransition(() => {
        setIsSuspended(true)
        setValue(5)
      })
    })

    expect(screen.getByTestId('value')).toHaveTextContent('0')
    expect(JSON.parse(stored['persisted_state_hook:aheadOfShown'])).toEqual({ count: 5 })

    await act(async () => {
      setValue(previous => previous + 1)
    })

    expect(JSON.parse(stored['persisted_state_hook:aheadOfShown'])).toEqual({ count: 6 })
    expect(screen.getByTestId('value')).toHaveTextContent('6')
  })
})

/**
 * Layout effects run children first: a child's layout effect runs before the hook's own, which commits
 * the key change, and an ancestor's after it. Whatever a setter does there, the hook reads the entry
 * again as it subscribes, still within the commit, so these cases tell the paths apart by where an
 * updater starts: another writer moves the key on silently first, and an updater for a key the hook
 * shows starts from the value shown, while one for a key it has not committed starts from storage.
 */
describe('a setter called from a layout effect in the commit that changes the key', () => {
  const entryKey = 'persisted_state_hook:layoutCall'

  beforeEach(() => {
    cleanup()
  })

  test('derives what the new setter sets from a child from the value shown, before the key committed', () => {
    const { fakeStorage, stored } = createFakeSyncStorage({ [entryKey]: JSON.stringify({ a: 1, b: 10 }) })
    const [useLayoutCallState] = createPersistedState('layoutCall', fakeStorage)
    const Child = ({ itemKey, setCount }: { itemKey: string; setCount: UsePersistedState<number>[1] }) => {
      useLayoutEffect(() => {
        if (itemKey !== 'b') return

        stored[entryKey] = JSON.stringify({ a: 1, b: 50 })
        setCount(previous => previous + 1)
      }, [itemKey, setCount])

      return null
    }
    const Holder = ({ itemKey }: { itemKey: string }) => {
      const [count, setCount] = useLayoutCallState(itemKey, 0)

      return (
        <>
          <span data-testid="value">{count}</span>
          <Child itemKey={itemKey} setCount={setCount} />
        </>
      )
    }

    const { rerender } = render(<Holder itemKey="a" />)

    rerender(<Holder itemKey="b" />)

    // The setter belongs to the visit of `b` being committed, which shows 10, though the hook still records
    // `a` as its committed key when the child calls it.
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 1, b: 11 })
    expect(screen.getByTestId('value')).toHaveTextContent('11')
  })

  test('carries a value the new setter set from a child into the state, where reading the entry cannot', () => {
    // A value set in the commit that changes the key is what the hook shows for the new key. `undefined`
    // never reaches storage, so reading the entry again as the hook subscribes cannot supply it; a key
    // commit that carried the render's read instead would show 10 here.
    const { fakeStorage, stored } = createFakeSyncStorage({ [entryKey]: JSON.stringify({ a: 1, b: 10 }) })
    const [useLayoutCallState] = createPersistedState('layoutCall', fakeStorage)
    let shownValue: number | undefined = -1
    let setter: UsePersistedState<number | undefined>[1] = () => undefined
    const Child = ({ itemKey, setValue }: { itemKey: string; setValue: UsePersistedState<number | undefined>[1] }) => {
      useLayoutEffect(() => {
        if (itemKey === 'b') setValue(undefined)
      }, [itemKey, setValue])

      return null
    }
    const Holder = ({ itemKey }: { itemKey: string }) => {
      const [value, setValue] = useLayoutCallState<number | undefined>(itemKey, 0)

      shownValue = value
      setter = setValue

      return <Child itemKey={itemKey} setValue={setValue} />
    }

    const { rerender } = render(<Holder itemKey="a" />)

    rerender(<Holder itemKey="b" />)

    expect(shownValue).toBeUndefined()

    act(() => {
      setter(previous => (previous ?? 100) + 1)
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 1, b: 101 })
    expect(shownValue).toBe(101)
  })

  // Mounts on `a`, moves to `b` and back to `a`, where `caller` moves `a` on silently and then calls the
  // setter the first visit of `a` returned, from its layout effect.
  const callKeptSetterOnReturn = (caller: 'child' | 'earlier sibling' | 'later sibling') => {
    const { fakeStorage, stored } = createFakeSyncStorage({ [entryKey]: JSON.stringify({ a: 1, b: 10 }) })
    const [useLayoutCallState] = createPersistedState('layoutCall', fakeStorage)
    let keptSetter: UsePersistedState<number>[1] | undefined
    const CallKept = ({ shouldCall }: { shouldCall: boolean }) => {
      useLayoutEffect(() => {
        if (!shouldCall) return

        stored[entryKey] = JSON.stringify({ a: 50, b: 10 })
        keptSetter?.(previous => previous + 1)
      }, [shouldCall])

      return null
    }
    const Holder = ({ itemKey, shouldCall }: { itemKey: string; shouldCall: boolean }) => {
      const [count, setCount] = useLayoutCallState(itemKey, 0)

      keptSetter ??= setCount

      return (
        <>
          <span data-testid="value">{count}</span>
          {caller === 'child' && <CallKept shouldCall={shouldCall} />}
        </>
      )
    }
    const Siblings = ({ itemKey, shouldCall }: { itemKey: string; shouldCall: boolean }) => (
      <>
        {caller === 'earlier sibling' && <CallKept shouldCall={shouldCall} />}
        <Holder itemKey={itemKey} shouldCall={shouldCall} />
        {caller === 'later sibling' && <CallKept shouldCall={shouldCall} />}
      </>
    )

    const { rerender } = render(<Siblings itemKey="a" shouldCall={false} />)

    rerender(<Siblings itemKey="b" shouldCall={false} />)
    rerender(<Siblings itemKey="a" shouldCall />)

    return { stored }
  }

  test('derives what a setter kept from an earlier visit sets from a later sibling from the value shown', () => {
    const { stored } = callKeptSetterOnReturn('later sibling')

    // The hook committed `a` again, showing 1, before the later sibling's layout effect ran.
    expect(JSON.parse(stored[entryKey])).toEqual({ a: 2, b: 10 })
    expect(screen.getByTestId('value')).toHaveTextContent('2')
  })

  test.each([
    ['a child', 'child' as const],
    ['an earlier sibling', 'earlier sibling' as const],
  ])('stores and shows the same value when a setter kept from an earlier visit is called from %s', (_, caller) => {
    // The write lands, from the value shown (2) or, while #991 stands, from what storage holds (51), and
    // the hook shows what was stored once it reads the entry again as it subscribes to `a`, within the
    // same commit.
    const { stored } = callKeptSetterOnReturn(caller)
    const { a: storedForA, b: storedForB } = JSON.parse(stored[entryKey])

    expect([2, 51]).toContain(storedForA)
    expect(storedForB).toBe(10)
    expect(screen.getByTestId('value')).toHaveTextContent(String(storedForA))
  })

  // The known gap (#991), asserted as the contract it should meet and expected to fail: a layout effect that
  // runs before the hook's own, a descendant's or an earlier sibling's, calls the kept setter while the hook
  // still records `b` as committed, and the visit of `a` being committed is one the setter cannot know, so
  // it starts from what storage holds (50) instead of the value shown (1).
  test.failing.each([
    ['a child', 'child' as const],
    ['an earlier sibling', 'earlier sibling' as const],
  ])('derives what a setter kept from an earlier visit sets from %s from the value shown', (_, caller) => {
    const { stored } = callKeptSetterOnReturn(caller)

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 2, b: 10 })
  })
})

/**
 * Between the commit that changes the key and the passive effect that moves the subscription, the
 * previous key's listener is still registered and can deliver a report.
 */
describe("a report from the previous key's subscription after the key changed", () => {
  const entryKey = 'persisted_state_hook:lateReport'

  beforeEach(() => {
    cleanup()
    localStorage.clear()
  })

  // A report about `a` must not reach `b`. With `b` stored, the hook's read as it subscribes to `b` would put
  // the stored value back over a stray report, so only the case with nothing stored for `b` shows a report
  // that leaked: a lingering listener applying it to the record committed for `b`.
  test.each([
    ['stored', { a: 1, b: 10 }, '10'],
    ['not stored', { a: 1 }, '0'],
  ])('does not replace what the new key shows (b %s)', (_, entry, shownForB) => {
    localStorage.setItem(entryKey, JSON.stringify(entry))

    const [useLateReportState] = createPersistedState('lateReport', storage)
    const Holder = ({ itemKey }: { itemKey: string }) => {
      const [count] = useLateReportState(itemKey, 0)

      return <span data-testid="value">{count}</span>
    }
    const ReportForA = ({ itemKey }: { itemKey: string }) => {
      useLayoutEffect(() => {
        if (itemKey !== 'b') return

        const oldValue = localStorage.getItem(entryKey)
        const newValue = JSON.stringify({ ...JSON.parse(oldValue ?? '{}'), a: 99 })

        localStorage.setItem(entryKey, newValue)
        globalThis.dispatchEvent(new StorageEvent('storage', { key: entryKey, oldValue, newValue }))
      }, [itemKey])

      return null
    }
    const Tree = ({ itemKey }: { itemKey: string }) => (
      <>
        <Holder itemKey={itemKey} />
        <ReportForA itemKey={itemKey} />
      </>
    )

    const { rerender } = render(<Tree itemKey="a" />)

    rerender(<Tree itemKey="b" />)

    // The report is about `a`, a key this hook has left; `b` keeps what it holds.
    expect(screen.getByTestId('value')).toHaveTextContent(shownForB)
  })
})

/**
 * React's pattern of adjusting state while rendering calls a setter during the render that changes the
 * key. The hook shows the new key from that render on, so the value set there has to be what it shows.
 */
describe('a setter called while rendering the key change', () => {
  const entryKey = 'persisted_state_hook:renderPhase'

  beforeEach(() => {
    cleanup()
  })

  test('shows the value it sets, so a clamp in render settles in one write', () => {
    // Showing the new key's read instead, while the change is pending, keeps the clamp's condition true
    // and the component re-rendering until React gives up.
    const { fakeStorage, stored, set } = createFakeSyncStorage({ [entryKey]: JSON.stringify({ 'page:b': 9 }) })
    const [useRenderPhaseState] = createPersistedState('renderPhase', fakeStorage)
    let renders = 0
    const Pager = ({ list }: { list: string }) => {
      renders += 1

      const [page, setPage] = useRenderPhaseState(`page:${list}`, 1)

      if (page > 3) setPage(3)

      return <span data-testid="value">{page}</span>
    }

    const { rerender } = render(<Pager list="a" />)

    renders = 0
    set.mockClear()

    rerender(<Pager list="b" />)

    expect(screen.getByTestId('value')).toHaveTextContent('3')
    expect(JSON.parse(stored[entryKey])).toEqual({ 'page:b': 3 })
    expect(set).toHaveBeenCalledTimes(1)
    expect(renders).toBeLessThanOrEqual(4)
  })

  test('commits only the clamped value, though nothing else in the component updates', () => {
    // The setter's dispatch is what makes React run the render again: the reducer drops the value, as the
    // state still holds the previous key, but the render that follows shows it from the record. Without
    // that dispatch the render commits the stored 9 first; the clamp test above cannot tell, as another
    // update in its own render would re-run it anyway.
    const { fakeStorage } = createFakeSyncStorage({ [entryKey]: JSON.stringify({ 'page:b': 9 }) })
    const [useRenderPhaseState] = createPersistedState('renderPhase', fakeStorage)
    const committed: number[] = []
    const Child = ({ page }: { page: number }) => {
      useEffect(() => {
        committed.push(page)
      }, [page])

      return null
    }
    const Pager = ({ list }: { list: string }) => {
      const [page, setPage] = useRenderPhaseState(`page:${list}`, 1)

      if (page > 3) setPage(3)

      return <Child page={page} />
    }

    const { rerender } = render(<Pager list="a" />)

    committed.length = 0

    rerender(<Pager list="b" />)

    expect(committed).toEqual([3])
  })

  test('commits only the value set while rendering, not the read it replaced', () => {
    // A guard on the previous key resets the draft as the key changes; no commit may show the new key's
    // stored draft first.
    const { fakeStorage } = createFakeSyncStorage({ [entryKey]: JSON.stringify({ 'draft:b': 'old b draft' }) })
    const [useRenderPhaseState] = createPersistedState('renderPhase', fakeStorage)
    const committed: string[] = []
    const Child = ({ itemKey, draft }: { itemKey: string; draft: string }) => {
      useEffect(() => {
        committed.push(`${itemKey}=${draft}`)
      }, [itemKey, draft])

      return null
    }
    const Editor = ({ itemKey }: { itemKey: string }) => {
      const [previousKey, setPreviousKey] = useState(itemKey)
      const [draft, setDraft] = useRenderPhaseState(`draft:${itemKey}`, '')

      if (previousKey !== itemKey) {
        setPreviousKey(itemKey)
        setDraft('')
      }

      return <Child itemKey={itemKey} draft={draft} />
    }

    const { rerender } = render(<Editor itemKey="a" />)

    committed.length = 0

    rerender(<Editor itemKey="b" />)

    expect(committed).toEqual(['b='])
  })

  test('keeps the clamped value of a key change a transition holds back out of urgent renders', async () => {
    // The record shown while a key change is pending belongs to the render that carries the change, so an
    // urgent render, which shows the committed key, never shows what a setter set on it.
    const { fakeStorage, stored } = createFakeSyncStorage({
      [entryKey]: JSON.stringify({ 'page:a': 1, 'page:b': 9 }),
    })
    const [useRenderPhaseState] = createPersistedState('renderPhase', fakeStorage)
    let settle: () => void = () => undefined
    const Suspender = createSuspender(
      new Promise<void>(resolve => {
        settle = resolve
      }),
    )
    let setList: (list: string) => void = () => undefined
    let setTick: (tick: number) => void = () => undefined
    const Pager = () => {
      const [list, setListState] = useState('a')
      const [tick, setTickState] = useState(0)
      const [page, setPage] = useRenderPhaseState(`page:${list}`, 1)

      setList = setListState
      setTick = setTickState

      if (page > 3) setPage(3)

      return (
        <>
          <span data-testid="value">{`${page}|${tick}`}</span>
          <Suspense fallback={<span data-testid="fallback" />}>{list === 'b' && <Suspender />}</Suspense>
        </>
      )
    }

    render(<Pager />)

    await act(async () => {
      startTransition(() => setList('b'))
    })

    await act(async () => {
      setTick(1)
    })

    expect(screen.queryByTestId('fallback')).toBeNull()
    expect(screen.getByTestId('value')).toHaveTextContent('1|1')

    await act(async () => {
      settle()
    })

    expect(screen.getByTestId('value')).toHaveTextContent('3|1')
    expect(JSON.parse(stored[entryKey])).toEqual({ 'page:a': 1, 'page:b': 3 })
  })
})

describe('a setter that escaped a render React discarded', () => {
  const entryKey = 'persisted_state_hook:escaped'

  beforeEach(() => {
    cleanup()
  })

  test('writes its own key but does not change what the committed key shows', async () => {
    // A consumer that keeps the setter of a held-back `beta` render can call it while `alpha` is shown. It
    // is taken for a pending visit (#992), so its value reaches the reducer, which drops it for any key but
    // the one it holds; without that, `alpha` would show 99.
    const { fakeStorage, stored } = createFakeSyncStorage({ [entryKey]: JSON.stringify({ alpha: 5, beta: 50 }) })
    const [useEscapedState] = createPersistedState('escaped', fakeStorage)
    let escapedSetter: UsePersistedState<number>[1] | undefined
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const [count, setCount] = useEscapedState(itemKey, 0)

      if (itemKey === 'beta') escapedSetter = setCount

      return <span data-testid="value">{count}</span>
    })

    await holdBackKeyChange()

    expect(escapedSetter).toBeDefined()

    act(() => {
      escapedSetter?.(99)
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ alpha: 5, beta: 99 })
    expect(screen.getByTestId('value')).toHaveTextContent('5')
  })
})

describe('the commits a key change costs', () => {
  const entryKey = 'persisted_state_hook:commits'

  beforeEach(() => {
    cleanup()
  })

  test('are one to mount and two to change the key, with the record and its setter kept', () => {
    // The key change is committed by one update from the hook's layout effect, which is dispatched only
    // while the state is behind the key: dispatching it on every commit would add a commit to each mount and
    // each key change. That update carries the record the render showed, the very object, so the setter
    // returned by the first render with the new key is the one kept after the commit and the subscription
    // stays put.
    const { fakeStorage } = createFakeSyncStorage({ [entryKey]: JSON.stringify({ a: 1, b: 2 }) })
    const [useCommitState] = createPersistedState('commits', fakeStorage)
    const addListener = jest.spyOn(fakeStorage.onChanged, 'addListener')
    let commits = 0
    const settersForB = new Set<UsePersistedState<number>[1]>()
    const Holder = ({ itemKey }: { itemKey: string }) => {
      const [value, setValue] = useCommitState(itemKey, 0)

      if (itemKey === 'b') settersForB.add(setValue)

      return <span data-testid="value">{value}</span>
    }
    const tree = (itemKey: string) => (
      <Profiler
        id="holder"
        onRender={() => {
          commits += 1
        }}
      >
        <Holder itemKey={itemKey} />
      </Profiler>
    )

    const { rerender } = render(tree('a'))

    expect(commits).toBe(1)

    commits = 0

    const subscriptionsBeforeKeyChange = addListener.mock.calls.length

    rerender(tree('b'))

    expect(screen.getByTestId('value')).toHaveTextContent('2')
    expect(commits).toBe(2)
    expect(settersForB.size).toBe(1)
    expect(addListener.mock.calls.length - subscriptionsBeforeKeyChange).toBe(1)
  })
})

describe('a key change made before the state caught up with the previous one', () => {
  const entryKey = 'persisted_state_hook:secondKeyChange'

  beforeEach(() => {
    cleanup()
  })

  test('is committed, so the setter for the newest key changes what the hook shows', () => {
    // The parent's layout effect turns `b` into `c` in the commit that brought `b`, after the hook's own
    // layout effect dispatched `b`. The state is behind the key on both renders, so only the record the
    // render shows tells the hook's effect that `c` still has to be committed.
    const { fakeStorage, stored } = createFakeSyncStorage({ [entryKey]: JSON.stringify({ a: 1, b: 2, c: 3 }) })
    const [useSecondKeyState] = createPersistedState('secondKeyChange', fakeStorage)
    let setter: UsePersistedState<number>[1] = () => undefined
    const Holder = ({ itemKey }: { itemKey: string }) => {
      const [value, setValue] = useSecondKeyState(itemKey, 0)

      setter = setValue

      return <span data-testid="value">{`${itemKey}:${value}`}</span>
    }
    const Parent = ({ requestedKey }: { requestedKey: string }) => {
      const [redirectedKey, setRedirectedKey] = useState<string>()
      const itemKey = redirectedKey ?? requestedKey

      useLayoutEffect(() => {
        if (itemKey === 'b') setRedirectedKey('c')
      }, [itemKey])

      return <Holder itemKey={itemKey} />
    }

    const { rerender } = render(<Parent requestedKey="a" />)

    rerender(<Parent requestedKey="b" />)

    expect(screen.getByTestId('value')).toHaveTextContent('c:3')

    act(() => {
      setter(30)
    })

    expect(JSON.parse(stored[entryKey])).toEqual({ a: 1, b: 2, c: 30 })
    expect(screen.getByTestId('value')).toHaveTextContent('c:30')
  })
})

describe('a setter kept while the key changes and changes back', () => {
  const entryKey = 'persisted_state_hook:roundTrip'

  beforeEach(() => {
    cleanup()
    localStorage.clear()
  })

  // Mounts a hook on `a` over either backend; only the silent one exposes its entries for other writers.
  const mountRoundTripHook = (backend: 'silent' | 'localStorage') => {
    const entry = JSON.stringify({ a: 10 })
    const fake = createFakeSyncStorage({ [entryKey]: entry })

    if (backend === 'localStorage') localStorage.setItem(entryKey, entry)

    const [useRoundTripState] = createPersistedState('roundTrip', backend === 'silent' ? fake.fakeStorage : storage)
    const readStored = (): unknown =>
      JSON.parse((backend === 'silent' ? fake.stored : localStorage.__STORE__)[entryKey])
    const hook = renderHook(({ itemKey }) => useRoundTripState<number>(itemKey, 0), {
      initialProps: { itemKey: 'a' },
    })

    return { hook, readStored, silentEntries: fake.stored }
  }

  test.each([
    ['a backend that never reports its writes', 'silent' as const],
    ['localStorage', 'localStorage' as const],
  ])('still derives from and shows its key (%s)', (_, backend) => {
    const { hook, readStored } = mountRoundTripHook(backend)
    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })
    hook.rerender({ itemKey: 'a' })

    act(() => {
      hook.result.current[1](15)
    })

    act(() => {
      keptSetter(previous => previous + 1)
    })

    // The kept setter belongs to `a`, the key shown again, so it starts from what `a` holds now and the
    // hook shows its result; neither may come from what `a` held before the key changed.
    expect(readStored()).toEqual({ a: 16 })
    expect(hook.result.current[0]).toBe(16)

    act(() => {
      hook.result.current[1](previous => previous + 1)
    })

    // The current setter must see the kept setter's write as well, or it overwrites it.
    expect(readStored()).toEqual({ a: 17 })
    expect(hook.result.current[0]).toBe(17)
  })

  test('derives from what storage holds for a key the hook has not committed', () => {
    const { hook, readStored, silentEntries } = mountRoundTripHook('silent')
    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    act(() => {
      hook.result.current[1](20)
    })

    // Another writer moves `a` on while this hook shows `b`, so nothing in the hook follows it.
    silentEntries[entryKey] = JSON.stringify({ a: 30, b: 20 })

    act(() => {
      keptSetter(previous => previous + 1)
    })

    expect(readStored()).toEqual({ a: 31, b: 20 })
    expect(hook.result.current[0]).toBe(20)
  })

  test('keeps a write to another key made while its updater runs for a key the hook has not committed', () => {
    // The updater starts from the entry read before it runs, but its result is merged into the entry as it
    // stands afterwards, as a setter of the committed key does; merging into the earlier read would put
    // back the value `b` held before the updater wrote it.
    const { hook, readStored } = mountRoundTripHook('silent')
    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    act(() => {
      hook.result.current[1](20)
    })

    const setterForB = hook.result.current[1]

    act(() => {
      keptSetter(previous => {
        setterForB(40)

        return previous + 1
      })
    })

    expect(readStored()).toEqual({ a: 11, b: 40 })
    expect(hook.result.current[0]).toBe(40)
  })

  test('throws for an entry it cannot read before calling the updater, logging nothing and leaving it', () => {
    // A write for a key the hook has not committed fails as a write does: the setter throws once, and
    // nothing is derived, logged or stored. Swallowing the failure, or resolving the value first, which
    // logs the entry and calls the updater on a fallback, would each break part of that.
    const { fakeStorage, stored } = createFakeSyncStorage({ [entryKey]: JSON.stringify({ a: 1, b: 2 }) })
    const [useRoundTripState] = createPersistedState('roundTrip', fakeStorage)
    const hook = renderHook(({ itemKey }) => useRoundTripState<number>(itemKey, 0), {
      initialProps: { itemKey: 'a' },
    })
    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    stored[entryKey] = '{not json'

    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const updater = jest.fn((previous: number) => previous + 1)
    let thrown: unknown

    try {
      act(() => {
        keptSetter(updater)
      })
    } catch (err) {
      thrown = err
    } finally {
      consoleError.mockRestore()
    }

    expect(thrown).toBeInstanceOf(SyntaxError)
    expect(updater).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    expect(stored[entryKey]).toBe('{not json')
  })

  test('falls back to its own initial value once storage no longer holds its key', () => {
    // The value this setter last applied belongs to a visit the hook has left; storage, which no longer
    // holds `a`, is the truth, so the updater starts from the initial value given with `a`, not from 5.
    const { fakeStorage, stored } = createFakeSyncStorage()
    const [useRoundTripState] = createPersistedState('roundTripRemoved', fakeStorage)
    const entry = 'persisted_state_hook:roundTripRemoved'
    const hook = renderHook(({ itemKey }) => useRoundTripState<number>(itemKey, 0), {
      initialProps: { itemKey: 'a' },
    })
    const keptSetter = hook.result.current[1]

    act(() => {
      keptSetter(5)
    })

    hook.rerender({ itemKey: 'b' })

    stored[entry] = JSON.stringify({})

    act(() => {
      keptSetter(previous => previous + 1)
    })

    expect(JSON.parse(stored[entry])).toEqual({ a: 1 })
  })

  test('falls back to the initial value given with its own key when storage holds nothing for it', () => {
    const { fakeStorage, stored } = createFakeSyncStorage()
    const [useRoundTripState] = createPersistedState('roundTripInitial', fakeStorage)
    const hook = renderHook(({ itemKey, initialValue }) => useRoundTripState<number>(itemKey, initialValue), {
      initialProps: { itemKey: 'a', initialValue: 100 },
    })
    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b', initialValue: 200 })

    act(() => {
      keptSetter(previous => previous + 1)
    })

    // The initial value passed now belongs to `b`; `a` was given 100.
    expect(JSON.parse(stored['persisted_state_hook:roundTripInitial'])).toEqual({ a: 101 })
    expect(hook.result.current[0]).toBe(200)
  })
})

describe('an updater given to an unmounted or hidden component', () => {
  const entryKey = 'persisted_state_hook:stopped'
  const [useStoppedState, clear] = createPersistedState('stopped', storage)
  const readStored = (): unknown => JSON.parse(localStorage.__STORE__[entryKey])

  beforeEach(() => {
    cleanup()
    localStorage.setItem(entryKey, JSON.stringify({ a: 1 }))
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  test("starts from another hook's write once its component has unmounted", () => {
    // Fails if the updater starts from the value its hook holds: the 10 is lost, and storage holds 2.
    const { result, unmount } = renderHook(() => useStoppedState('a', 0))
    const other = renderHook(() => useStoppedState('a', 0))

    unmount()
    act(() => other.result.current[1](10))
    result.current[1](previous => previous + 1)

    expect(readStored()).toEqual({ a: 11 })
  })

  test("starts from another hook's write while <Activity> hides it, and until it listens again", () => {
    // The layout effect runs again as the component is shown, before the hook listens. The 21 fails if the hook
    // counts as shown by then: the 20 is lost, and storage holds 12.
    let setCount: UsePersistedState<number>[1] = () => undefined
    const Counter = () => {
      const [, setOwnCount] = useStoppedState('a', 0)

      setCount = setOwnCount

      useLayoutEffect(() => {
        setOwnCount(previous => previous + 1)
      }, [setOwnCount])

      return null
    }
    const view = (mode: 'visible' | 'hidden') => (
      <React.Activity mode={mode}>
        <Counter />
      </React.Activity>
    )
    const { rerender } = render(view('visible'))
    const other = renderHook(() => useStoppedState('a', 0))

    rerender(view('hidden'))
    act(() => other.result.current[1](10))
    act(() => setCount(previous => previous + 1))

    expect(readStored()).toEqual({ a: 11 })

    act(() => other.result.current[1](20))
    rerender(view('visible'))

    expect(readStored()).toEqual({ a: 21 })

    // Fails if a hook shown again still counts as hidden: it then follows a write nobody reported to it.
    localStorage.setItem(entryKey, JSON.stringify({ a: 99 }))
    act(() => setCount(previous => previous + 1))

    expect(readStored()).toEqual({ a: 22 })
  })

  test.each([
    ['a plain', 5],
    ['a functional', () => 5],
  ])('starts from %s initial value once the entry was cleared', (_, initialValue) => {
    // Fails if an absent item counts as unchanged: the cleared 1 comes back, and storage holds 2.
    const { result, unmount } = renderHook(() => useStoppedState<unknown>('a', initialValue))

    unmount()
    clear()
    result.current[1]((previous: unknown) => Number(previous) + 1)

    expect(readStored()).toEqual({ a: 6 })
  })

  test.each<[string, React.SetStateAction<number>, number]>([
    ['a plain value', 20, 21],
    ["an earlier updater's result", previous => previous + 1, 12],
  ])('starts from %s that could not be stored', (_, newState, stored) => {
    // Fails if the hook forgets that the failed set has read the 10: the next updater starts from it, and stores 11.
    const { result, unmount } = renderHook(() => useStoppedState('a', 0))

    unmount()
    storage.set({ [entryKey]: JSON.stringify({ a: 10 }) })
    jest.spyOn(storage, 'set').mockImplementationOnce(() => {
      throw new Error('quota exceeded')
    })

    expect(() => result.current[1](newState)).toThrow('quota exceeded')

    result.current[1](previous => previous + 1)

    expect(readStored()).toEqual({ a: stored })
  })

  test('is not called for an entry its hook cannot read, where a plain value is still kept', () => {
    // Fails if a plain value waits for a read as well, or if the hook forgets the reported 2: storage then holds 3.
    const { result, unmount } = renderHook(() => useStoppedState('a', 0))
    const updater = jest.fn(previous => previous + 1)
    const consoleError = jest.spyOn(console, 'error')

    act(() => storage.set({ [entryKey]: JSON.stringify({ a: 2 }) }))
    unmount()
    localStorage.setItem(entryKey, '{')

    expect(() => result.current[1](updater)).toThrow(SyntaxError)
    expect(updater).not.toHaveBeenCalled()
    expect(() => result.current[1](7)).toThrow(SyntaxError)
    expect(consoleError).not.toHaveBeenCalled()

    localStorage.setItem(entryKey, JSON.stringify({ a: 2 }))
    result.current[1](updater)

    expect(readStored()).toEqual({ a: 8 })
  })

  test('keeps a Date set just before the updater in a layout effect under StrictMode', () => {
    // StrictMode stops and restarts the hook, and runs the layout effect again in between. Fails if that updater
    // takes the copy decoded from storage, where the Date is a string.
    const updater = jest.fn(previous => previous)
    let runs = 0

    renderHook(
      () => {
        const [, setDate] = useStoppedState<unknown>('a', null)

        useLayoutEffect(() => {
          setDate(new Date(++runs))
          setDate(updater)
        }, [setDate])
      },
      { reactStrictMode: true },
    )

    expect(updater.mock.calls).toEqual([[new Date(1)], [new Date(2)]])
  })

  test('keeps the initial value its hook made, when nothing was stored', () => {
    // Fails if the updater calls `initialValue` again: storage then holds the id 2.
    localStorage.clear()

    let lastId = 0
    const makeDraft = () => ({ id: ++lastId })
    const { result, unmount } = renderHook(() => useStoppedState<unknown>('a', makeDraft))
    const [shownDraft, setDraft] = result.current

    unmount()
    setDraft((previous: unknown) => previous)

    expect(readStored()).toEqual({ a: shownDraft })
  })
})

describe('a value another tab writes back', () => {
  const [usePersistedState] = createPersistedState('writtenBack', storage)
  const entryKey = 'persisted_state_hook:writtenBack'

  beforeEach(() => {
    cleanup()
    localStorage.clear()
  })

  test('is followed back to after the hook set a different one', () => {
    localStorage.setItem(entryKey, JSON.stringify({ a: { v: 1 } }))

    const { result } = renderHook(() => usePersistedState('a', { v: 0 }))

    expect(result.current[0]).toEqual({ v: 1 })

    act(() => {
      result.current[1]({ v: 2 })
    })

    expect(result.current[0]).toEqual({ v: 2 })

    act(() => {
      const oldValue = localStorage.getItem(entryKey)
      const newValue = JSON.stringify({ a: { v: 1 } })

      localStorage.setItem(entryKey, newValue)
      globalThis.dispatchEvent(new StorageEvent('storage', { key: entryKey, oldValue, newValue }))
    })

    // The hook mounted on exactly this item. Unless it recorded that its value has since come from
    // somewhere else, the item looks unchanged and the hook stays on the value it set.
    expect(result.current[0]).toEqual({ v: 1 })
  })
})

describe('clearing', () => {
  const [usePersistedState, clear] = createPersistedState('drafts', storage)

  beforeEach(() => {
    cleanup()
    localStorage.clear()
  })

  test('restores the initialValue the hook has now, not the one it mounted with', () => {
    const { result, rerender } = renderHook(({ initialValue }) => usePersistedState('draft', initialValue), {
      initialProps: { initialValue: 'first' },
    })

    act(() => {
      result.current[1]('edited')
    })

    rerender({ initialValue: 'second' })

    act(() => {
      clear()
    })

    // A caller whose default travels with its data — `usePersistedState('draft',
    // props.defaultDraft)` — gets the default of the record it is showing. The
    // key-change path already reads the live initialValue, so a removal reading
    // the mount-time one makes one hook answer "what is my initial value?" two
    // different ways depending on which path asked.
    expect(result.current[0]).toBe('second')
  })
})

describe('a clear in another tab', () => {
  const [usePersistedState] = createPersistedState('cross_tab', storage)

  // The HTML Standard broadcasts `clear()` with a null key, oldValue and newValue.
  // jsdom rejects the mock storage as a constructor argument, so the area is attached afterwards.
  function dispatchClearFromAnotherTab(): void {
    localStorage.clear()

    const event = new StorageEvent('storage', { key: null, oldValue: null, newValue: null })

    Object.defineProperty(event, 'storageArea', { value: localStorage })

    globalThis.dispatchEvent(event)
  }

  beforeEach(() => {
    cleanup()
    localStorage.clear()
  })

  test('resets the hook to its initial value', () => {
    const { result } = renderHook(() => usePersistedState('draft', 'initial'))

    act(() => {
      result.current[1]('edited')
    })

    act(() => {
      dispatchClearFromAnotherTab()
    })

    expect(result.current[0]).toBe('initial')
  })

  // StrictMode runs the effect's cleanup and setup again after the mount read, and a
  // key change reads in render before the effect resubscribes. Either way the last
  // listener leaves for a moment, so what the adapter knows must outlive that.
  // Seeded rather than written through the hook: a write would teach the adapter the
  // key again after the effect's second setup, and hide a loss at the first cleanup.
  test('resets a hook under StrictMode, whose effect unsubscribes and subscribes again', () => {
    localStorage.setItem('persisted_state_hook:cross_tab', JSON.stringify({ draft: 'stored' }))

    const { result } = renderHook(() => usePersistedState('draft', 'initial'), { reactStrictMode: true })

    expect(result.current[0]).toBe('stored')

    act(() => {
      dispatchClearFromAnotherTab()
    })

    expect(result.current[0]).toBe('initial')
  })

  test('resets a hook after its key changed', () => {
    localStorage.setItem('persisted_state_hook:cross_tab', JSON.stringify({ second: 'stored' }))

    const { result, rerender } = renderHook(({ itemKey }) => usePersistedState(itemKey, 'initial'), {
      initialProps: { itemKey: 'first' },
    })

    rerender({ itemKey: 'second' })

    expect(result.current[0]).toBe('stored')

    act(() => {
      dispatchClearFromAnotherTab()
    })

    expect(result.current[0]).toBe('initial')
  })

  // Nobody listened while another tab removed the entry, so no event told the
  // adapter. A hook reads its entry on mount, before it subscribes, and that read
  // is what corrects the adapter.
  test('leaves alone a hook whose entry was removed while nothing listened', () => {
    const { result, unmount } = renderHook(() => usePersistedState('draft', 'initial'))

    act(() => {
      result.current[1]('edited')
    })

    unmount()
    localStorage.removeItem('persisted_state_hook:cross_tab')

    const initialValue = jest.fn(() => 'initial')

    renderHook(() => usePersistedState('draft', initialValue))

    const callsBeforeClear = initialValue.mock.calls.length

    localStorage.setItem('another_library', 'value')

    act(() => {
      dispatchClearFromAnotherTab()
    })

    expect(initialValue).toHaveBeenCalledTimes(callsBeforeClear)
  })

  test('leaves a hook alone when its entry held nothing', () => {
    const initialValue = jest.fn(() => 'initial')

    renderHook(() => usePersistedState('untouched', initialValue))

    const callsBeforeClear = initialValue.mock.calls.length

    localStorage.setItem('another_library', 'value')

    act(() => {
      dispatchClearFromAnotherTab()
    })

    expect(initialValue).toHaveBeenCalledTimes(callsBeforeClear)
  })
})

describe('storage round-trips', () => {
  const entryKey = 'persisted_state_hook:echo'
  const [usePersistedState] = createPersistedState('echo', storage)

  beforeEach(() => {
    cleanup()
    localStorage.clear()
  })

  test('applies the storage event emitted by its own write', () => {
    const { result } = renderHook(() => usePersistedState<{ count: number }>('own', { count: 0 }))
    const applied = { count: 1 }

    act(() => {
      result.current[1](applied)
    })

    expect(result.current[0]).toEqual(applied)
    expect(result.current[0]).not.toBe(applied)
  })

  test('still applies a write made by another hook on the same key', () => {
    const { result: writer } = renderHook(() => usePersistedState('shared', 'initial'))
    const { result: reader } = renderHook(() => usePersistedState('shared', 'initial'))

    act(() => {
      writer.current[1]('from the writer')
    })

    expect(reader.current[0]).toBe('from the writer')
  })

  test('applies a later event even when its entry matches an earlier write', () => {
    const { result } = renderHook(() => usePersistedState('sticky', 'initial'))

    act(() => {
      result.current[1]('first')
    })

    const earlierEntry = localStorage.__STORE__[entryKey]

    act(() => {
      storage.set({ [entryKey]: JSON.stringify({ sticky: 'second' }) })
    })

    expect(result.current[0]).toBe('second')

    act(() => {
      storage.set({ [entryKey]: earlierEntry })
    })

    expect(result.current[0]).toBe('first')
  })

  test.each([
    ['without StrictMode', false],
    ['under StrictMode', true],
  ])('keeps the identity of a value whose key a write left unchanged (%s)', (_, reactStrictMode) => {
    localStorage.setItem(entryKey, JSON.stringify({ settings: { theme: 'dark' } }))

    const effectRuns = jest.fn()
    const { result } = renderHook(
      () => {
        const [settings] = usePersistedState('settings', { theme: 'light' })
        const [count, setCount] = usePersistedState('count', 0)

        useEffect(() => {
          effectRuns(settings)
        }, [settings])

        return { settings, count, setCount }
      },
      { reactStrictMode },
    )
    const settingsBefore = result.current.settings
    const runsBefore = effectRuns.mock.calls.length

    act(() => {
      result.current.setCount(1)
    })
    act(() => {
      result.current.setCount(2)
    })

    expect(result.current.count).toBe(2)
    // Every write on the factory rewrites the shared entry, but this key's item in
    // it did not change. Decoding it again would wake every effect keyed on it,
    // and one that writes a sibling key would never stop.
    expect(effectRuns).toHaveBeenCalledTimes(runsBefore)
    expect(result.current.settings).toBe(settingsBefore)
  })

  test('keeps the identity of a value when another tab rewrites only a sibling key', () => {
    localStorage.setItem(entryKey, JSON.stringify({ settings: { theme: 'dark' }, count: 0 }))

    const { result } = renderHook(() => usePersistedState('settings', { theme: 'light' }))
    const settingsBefore = result.current[0]
    const newValue = JSON.stringify({ settings: { theme: 'dark' }, count: 1 })

    act(() => {
      storage.set({ [entryKey]: newValue })
    })

    expect(result.current[0]).toBe(settingsBefore)

    act(() => {
      storage.set({ [entryKey]: JSON.stringify({ settings: { theme: 'light' }, count: 1 }) })
    })

    expect(result.current[0]).toEqual({ theme: 'light' })
  })

  test('applies the stored null again after the caller sets NaN a second time', () => {
    const { result } = renderHook(() => usePersistedState<number | null>('nan', 0))

    act(() => {
      result.current[1](Number.NaN)
    })

    expect(result.current[0]).toBeNull()

    act(() => {
      result.current[1](Number.NaN)
    })

    // The item stored is the same `null` both times, but the hook holds the NaN
    // the caller gave it, so the event has to be applied again.
    expect(result.current[0]).toBeNull()
  })
})

describe('foreign entries under the factory key', () => {
  const entryKey = 'persisted_state_hook:foreign'
  const [usePersistedState] = createPersistedState('foreign', storage)

  beforeEach(() => {
    cleanup()
    localStorage.clear()
  })

  test('reports an empty stored entry and falls back to the initial value', () => {
    localStorage.setItem(entryKey, '')
    const getItem = localStorage.getItem as jest.Mock
    const defaultGetItem = getItem.getMockImplementation()

    // jest-localstorage-mock treats an empty string as absent, unlike Web Storage.
    getItem.mockImplementation(key => (key in localStorage.__STORE__ ? localStorage.__STORE__[key] : null))
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const { result } = renderHook(() => usePersistedState('foo', 'initial'))

      expect(result.current[0]).toBe('initial')
      expect(consoleError).toHaveBeenCalledWith(
        "use-persisted-state: Can't parse value from storage",
        expect.any(SyntaxError),
      )
    } finally {
      consoleError.mockRestore()
      getItem.mockImplementation(defaultGetItem)
    }
  })

  test('does not read an inherited constructor as a persisted value', () => {
    localStorage.setItem(entryKey, '{}')

    const { result } = renderHook(() => usePersistedState('constructor', 'initial'))

    expect(result.current[0]).toBe('initial')
  })

  // `constructor` is an inherited data property; `__proto__` is an accessor on
  // `Object.prototype`, so it breaks under assignment where `constructor` does not.
  test('round-trips a __proto__ key without touching the prototype', () => {
    localStorage.setItem(entryKey, '{"alpha":"kept"}')

    const { result } = renderHook(() => usePersistedState('__proto__', 'initial'))

    expect(result.current[0]).toBe('initial')

    act(() => {
      result.current[1]('written')
    })

    expect(localStorage.__STORE__[entryKey]).toBe('{"alpha":"kept","__proto__":"written"}')

    const { result: reader } = renderHook(() => usePersistedState('__proto__', 'fresh initial'))

    expect(reader.current[0]).toBe('written')
  })

  test('reports a non-object JSON entry and mounts on its initial value', () => {
    localStorage.setItem(entryKey, '5')
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const { result } = renderHook(() => usePersistedState('foo', 'initial'))

      expect(result.current[0]).toBe('initial')
      expect(consoleError).toHaveBeenCalledWith(
        "use-persisted-state: Can't parse value from storage",
        expect.any(TypeError),
      )
    } finally {
      consoleError.mockRestore()
    }
  })
})

describe('setter identity', () => {
  const [usePersistedState] = createPersistedState('identity', storage)

  beforeEach(() => {
    cleanup()
    localStorage.clear()
  })

  test('survives a re-render but follows a changed key', () => {
    const { result, rerender } = renderHook(({ itemKey }) => usePersistedState(itemKey, 'value'), {
      initialProps: { itemKey: 'foo' },
    })
    const setterAfterMount = result.current[1]

    rerender({ itemKey: 'foo' })

    expect(result.current[1]).toBe(setterAfterMount)

    // Holding the setter across a key change would keep writing under the old
    // key, so stability must not be bought with an empty dependency list.
    rerender({ itemKey: 'bar' })

    expect(result.current[1]).not.toBe(setterAfterMount)
  })

  test('survives a write made through it', () => {
    const { result } = renderHook(() => usePersistedState('written', 'initial'))
    const setterBeforeWrite = result.current[1]

    act(() => {
      result.current[1]('written value')
    })

    // The write has to have happened, or the identity below holds for the wrong
    // reason.
    expect(result.current[0]).toBe('written value')

    // This is what the ref behind the setter is for. Resolving updates against
    // the state instead would put it in the dependencies, and every write would
    // hand consumers a new setter - the memoised children they pass it to would
    // re-render on each one.
    expect(result.current[1]).toBe(setterBeforeWrite)
  })
})

describe('setting the value a hook already holds', () => {
  beforeEach(() => {
    cleanup()
  })

  // NaN is the value `===` would call changed, so it is what tells `Object.is` apart from it.
  test.each([
    ['a number', 3],
    ['NaN', Number.NaN],
  ])('leaves children, effects, the value and the setter as they were (%s)', (_, heldValue) => {
    // Silent, so no report of the write follows it: storage keeps NaN as `null`, and a reported write
    // would move the hook to that `null` as a change of its own.
    const [usePersistedState] = createPersistedState('unchanged', createFakeSyncStorage().fakeStorage)
    let childRenders = 0
    let effectRuns = 0
    let returned: UsePersistedState<number> | undefined
    const Child = memo(({ shownValue }: { shownValue: number }) => {
      childRenders += 1

      return <span>{String(shownValue)}</span>
    })
    const Holder = () => {
      const state = usePersistedState('held', heldValue)

      returned = state

      useEffect(() => {
        effectRuns += 1
      })

      return <Child shownValue={state[0]} />
    }

    render(<Holder />)

    const before = { childRenders, effectRuns, returned }

    act(() => {
      returned?.[1](heldValue)
    })

    // The component itself may be called once to find that nothing changed; nothing it renders or runs
    // may see a change, and what it returns keeps its identity.
    expect({ childRenders, effectRuns }).toEqual({ childRenders: before.childRenders, effectRuns: before.effectRuns })
    expect(returned?.[0]).toBe(before.returned?.[0])
    expect(returned?.[1]).toBe(before.returned?.[1])

    act(() => {
      returned?.[1](4)
    })

    // A real change has to move the counters, or the assertions above hold for a tree that never renders
    // again at all.
    expect(effectRuns).toBeGreaterThan(before.effectRuns)
    expect(childRenders).toBeGreaterThan(before.childRenders)
  })

  test('shows the last of several values set in one batch, even when it is the one shown', () => {
    const [usePersistedState] = createPersistedState('batched', createFakeSyncStorage().fakeStorage)
    const { result } = renderHook(() => usePersistedState('batched', 3))

    act(() => {
      result.current[1](4)
      result.current[1](3)
    })

    // The second set equals what the hook rendered, not what it was last given; comparing it with the
    // rendered value would skip it and leave 4 on screen.
    expect(result.current[0]).toBe(3)
  })
})

describe('a read that fails as the hook subscribes', () => {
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
    const [useThrowingState] = createPersistedState('throwing', throwingStorage)
    const Consumer = () => {
      useThrowingState('foo', 'initial')

      return null
    }
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const { unmount } = render(
        <Boundary>
          <Consumer />
        </Boundary>,
      )

      unmount()
    } finally {
      consoleError.mockRestore()
    }

    expect(reads).toBeGreaterThan(1)
    // The failure surfaces to the component tree rather than being swallowed.
    expect(caughtErrors).toEqual([new Error('backend unavailable')])
    // An effect that throws never hands React its cleanup, so a listener added
    // before the failing read would stay registered for good.
    expect(listeners.size).toBe(0)
  })
})

describe('storage access', () => {
  test('does not read the storage again on re-renders', () => {
    const get = jest.fn((): { [key: string]: string } => ({}))
    const spyStorage: StorageAdapter = {
      get,
      set: jest.fn(),
      remove: jest.fn(),
      onChanged: {
        addListener: jest.fn(),
        removeListener: jest.fn(),
        hasListener: jest.fn(() => false),
      },
    }
    const [useSpiedPersistedState] = createPersistedState('reads', spyStorage)
    const { rerender } = renderHook(() => useSpiedPersistedState('foo', 'bar'))

    // One read for the first render and one as it subscribes, for a change that
    // landed in between and reached no listener. Neither belongs to a re-render.
    expect(get).toHaveBeenCalledTimes(2)

    rerender()
    rerender()
    rerender()

    expect(get).toHaveBeenCalledTimes(2)
  })
})

describe('concurrent writers on one factory', () => {
  test('keeps both keys when two hooks write in the same tick', () => {
    const entryKey = 'persisted_state_hook:syncConcurrent'
    const entries = new Map<string, string>()

    const memoryStorage: StorageAdapter = {
      get: keys => {
        const key = Array.isArray(keys) ? keys[0] : keys
        const value = entries.get(key)

        return value === undefined ? {} : { [key]: value }
      },
      set: items => {
        for (const [key, value] of Object.entries(items)) entries.set(key, value)
      },
      remove: keys => {
        for (const key of Array.isArray(keys) ? keys : [keys]) entries.delete(key)
      },
      onChanged: {
        addListener: () => undefined,
        removeListener: () => undefined,
        hasListener: () => false,
      },
    }

    const [useConcurrentState] = createPersistedState('syncConcurrent', memoryStorage)
    const alpha = renderHook(() => useConcurrentState<string>('alpha', 'initial'))
    const beta = renderHook(() => useConcurrentState<string>('beta', 'initial'))

    act(() => {
      alpha.result.current[1]('one')
      beta.result.current[1]('two')
    })

    // The asynchronous factory loses one of these: its setter awaits between reading the entry
    // and writing it back, so a second writer starts from a snapshot taken before the first one
    // landed. Here the read, the merge and the write run with nothing in between. Keeping that
    // difference as a case rather than as a measurement is what stops it being rediscovered.
    expect(JSON.parse(entries.get(entryKey) ?? '{}')).toEqual({ alpha: 'one', beta: 'two' })
  })
})

describe('write failures', () => {
  const entryKey = 'persisted_state_hook:writeFailures'

  beforeEach(() => {
    cleanup()
  })

  test.each([
    ['an empty shared entry', '', SyntaxError],
    ['an unreadable entry', '{"alpha":"one"', SyntaxError],
    ['a non-object entry', 'null', TypeError],
  ])('throws for %s without replacing its bytes', (_name, persistedEntry, ErrorType) => {
    const { fakeStorage, set, stored } = createFakeSyncStorage({ [entryKey]: persistedEntry })
    const [useWriteFailureState] = createPersistedState('writeFailures', fakeStorage)
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const { result } = renderHook(() => useWriteFailureState('gamma', 'initial'))
      let thrownBySetter: unknown

      consoleError.mockClear()

      act(() => {
        try {
          result.current[1]('requested')
        } catch (error) {
          thrownBySetter = error
        }
      })

      expect(thrownBySetter).toBeInstanceOf(ErrorType)
      expect(result.current[0]).toBe('requested')
      expect(stored[entryKey]).toBe(persistedEntry)
      expect(set).not.toHaveBeenCalled()
      expect(consoleError).not.toHaveBeenCalled()
    } finally {
      consoleError.mockRestore()
    }
  })

  test('throws on serialization failure without replacing the entry', () => {
    const persistedEntry = '{"alpha":"one"}'
    const { fakeStorage, set, stored } = createFakeSyncStorage({ [entryKey]: persistedEntry })
    const [useWriteFailureState] = createPersistedState('writeFailures', fakeStorage)
    const { result } = renderHook(() => useWriteFailureState<object>('gamma', {}))
    const circular: { self?: unknown } = {}
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    let thrownBySetter: unknown

    try {
      circular.self = circular

      act(() => {
        try {
          result.current[1](circular)
        } catch (error) {
          thrownBySetter = error
        }
      })

      expect(thrownBySetter).toBeInstanceOf(TypeError)
      expect(result.current[0]).toBe(circular)
      expect(stored[entryKey]).toBe(persistedEntry)
      expect(set).not.toHaveBeenCalled()
      expect(consoleError).not.toHaveBeenCalled()
    } finally {
      consoleError.mockRestore()
    }
  })

  test('propagates a write-time backend get failure unchanged', () => {
    const failure = new Error('get failed')
    const { fakeStorage, get, set } = createFakeSyncStorage()
    const [useWriteFailureState] = createPersistedState('writeFailures', fakeStorage)
    const { result } = renderHook(() => useWriteFailureState('gamma', 'initial'))
    let thrownBySetter: unknown

    get.mockImplementationOnce(() => {
      throw failure
    })

    act(() => {
      try {
        result.current[1]('requested')
      } catch (error) {
        thrownBySetter = error
      }
    })

    expect(thrownBySetter).toBe(failure)
    expect(result.current[0]).toBe('requested')
    expect(set).not.toHaveBeenCalled()
  })

  test('propagates a backend set failure unchanged', () => {
    const failure = new Error('set failed')
    const { fakeStorage, set } = createFakeSyncStorage()
    const [useWriteFailureState] = createPersistedState('writeFailures', fakeStorage)
    const { result } = renderHook(() => useWriteFailureState('gamma', 'initial'))
    let thrownBySetter: unknown

    set.mockImplementationOnce(() => {
      throw failure
    })

    act(() => {
      try {
        result.current[1]('requested')
      } catch (error) {
        thrownBySetter = error
      }
    })

    expect(thrownBySetter).toBe(failure)
    expect(result.current[0]).toBe('requested')
  })

  test('propagates a backend remove failure unchanged', () => {
    const failure = new Error('remove failed')
    const { fakeStorage, remove } = createFakeSyncStorage()
    const [, clearFailedEntry] = createPersistedState('writeFailures', fakeStorage)
    let thrownByClear: unknown

    remove.mockImplementationOnce(() => {
      throw failure
    })

    try {
      clearFailedEntry()
    } catch (error) {
      thrownByClear = error
    }

    expect(thrownByClear).toBe(failure)
  })
})
