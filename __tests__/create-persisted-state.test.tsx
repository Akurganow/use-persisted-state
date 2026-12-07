import { clearPersistedState, definePersistedState, usePersistedState } from '../src'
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
import { renderHook, render, act, screen } from '@testing-library/react'
import type { Storage as StorageAdapter, StorageChangeListener } from '../src/@types/storage'
import type { PersistedStateDefinition, UsePersistedState } from '../src/@types/hook'
import {
  STRICT_MODES,
  type SuspenseGate,
  Suspender,
  createSuspenseGate,
  renderWithHeldBackKeyChange,
} from './helpers/render-harness'
import { catchThrown } from './helpers/outcomes'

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

/** A definition on a fresh silent fake, seeded with `item` when given; a fresh fake lets every case share one name. */
function setupSync(item?: object) {
  const entryKey = 'persisted_state_hook:fixture'
  const fake = createFakeSyncStorage(item ? { [entryKey]: JSON.stringify(item) } : {})
  const definition = definePersistedState('fixture', fake.fakeStorage)

  return { ...fake, entryKey, definition, readEntry: (): unknown => JSON.parse(fake.stored[entryKey]) }
}

// Cases on the shipped localStorage adapter share one store, so each starts from an empty one.
beforeEach(() => {
  localStorage.clear()
})

describe('hook defined correctly', () => {
  const definition = definePersistedState('test', storage)

  beforeEach(() => {
    clearPersistedState(definition)
  })

  test('localstorage called correctly', () => {
    const { result } = renderHook(() => usePersistedState(definition, 'foo', 'bar'))
    const expected = JSON.stringify({ foo: 'baz' })

    act(() => {
      result.current[1]('baz')
    })

    expect(localStorage.setItem).toHaveBeenLastCalledWith('persisted_state_hook:test', expected)
    expect(localStorage.__STORE__['persisted_state_hook:test']).toEqual(expected)
  })
})

describe('a web storage with no backing area', () => {
  const unbackedStorage = createStorage(undefined as unknown as Storage)
  const definition = definePersistedState('test', unbackedStorage)

  test('keeps the value the hook sets', () => {
    const { result } = renderHook(() => usePersistedState(definition, 'foo', 'bar'))

    act(() => {
      result.current[1]('baz')
    })

    expect(result.current[0]).toBe('baz')
  })
})

describe('reference initial values', () => {
  const definition = definePersistedState('loop', storage)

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

      return usePersistedState(definition, 'inlineObject', { count: 0 })
    })

    expect(result.current[0]).toEqual({ count: 1 })
  })
})

describe('functional updates', () => {
  const definition = definePersistedState('updates', storage)

  test('persists every functional update queued in one batch', () => {
    const { result } = renderHook(() => usePersistedState(definition, 'count', 0))

    act(() => {
      result.current[1](previous => previous + 1)
      result.current[1](previous => previous + 1)
    })

    expect(result.current[0]).toBe(2)
    expect(JSON.parse(localStorage.__STORE__['persisted_state_hook:updates'])).toEqual({ count: 2 })
  })
})

const ShownRecorder = ({ itemKey, value, shown }: { itemKey: string; value: number; shown: string[] }) => {
  useLayoutEffect(() => {
    shown.push(`${itemKey}=${value}`)
  }, [itemKey, value, shown])

  return null
}
const FirstRenderParent = ({
  definition,
  itemKey,
  shown,
}: {
  definition: PersistedStateDefinition
  itemKey: string
  shown: string[]
}) => {
  const [value] = usePersistedState<number>(definition, itemKey, 0)

  return <ShownRecorder itemKey={itemKey} value={value} shown={shown} />
}

describe('changing key', () => {
  const localStorageDefinition = definePersistedState('keys', storage)

  test('follows the key it is given and writes under it', () => {
    localStorage.setItem('persisted_state_hook:keys', JSON.stringify({ alpha: 'ALPHA', beta: 'BETA' }))

    const { result, rerender } = renderHook(({ itemKey }) => usePersistedState(localStorageDefinition, itemKey, ''), {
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
        const [record] = usePersistedState(localStorageDefinition, itemKey, { name: '' })
        const [, setCount] = usePersistedState(localStorageDefinition, 'count', 0)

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
    const { definition, readEntry } = setupSync({ a: 10, b: 20 })
    const rendered: number[] = []
    const { result, rerender } = renderHook(
      ({ itemKey }) => {
        const state = usePersistedState<number>(definition, itemKey, 0)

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
    expect(readEntry()).toEqual({ a: 11, b: 20 })
    expect(result.current[0]).toBe(20)
    expect(rendered.filter(value => value !== 20)).toEqual([])
  })

  test('shows the new key stored value from the first render with that key', () => {
    const { definition } = setupSync({ a: 1, b: 2 })
    const shown: string[] = []
    const { rerender } = render(<FirstRenderParent definition={definition} itemKey="a" shown={shown} />)

    rerender(<FirstRenderParent definition={definition} itemKey="b" shown={shown} />)

    expect(shown).toEqual(['a=1', 'b=2'])
  })
})

/**
 * A write to the committed key while a key change is held back has to land exactly as it would with
 * nothing held back, not by way of a fresh read of the key that only happens to show the same number.
 */
describe('a write while a key change is held back', () => {
  test('keeps the setter, the subscription, the storage reads and the caller value of a plain write', async () => {
    // Silent, so the write is never reported back and the hook keeps the caller's own object.
    const { fakeStorage, get, definition } = setupSync({ alpha: { n: 5 }, beta: { n: 50 } })
    const addListener = jest.spyOn(fakeStorage.onChanged, 'addListener')
    let shownValue: { n: number } | undefined
    let committedSetter: UsePersistedState<{ n: number }>[1] = () => undefined
    let alphaRenderReads = 0
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const readsBeforeHook = get.mock.calls.length
      const [value, setValue] = usePersistedState(definition, itemKey, { n: 0 })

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
    const { entryKey, stored, readEntry, definition } = setupSync({ alpha: 5, beta: 50 })
    let committedSetter: UsePersistedState<number>[1] = () => undefined
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const [count, setCount] = usePersistedState(definition, itemKey, 0)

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
    expect(readEntry()).toEqual({ alpha: 6, beta: 50 })
  })

  test('keeps the value it set when the write throws', async () => {
    const { set, readEntry, definition } = setupSync({ alpha: 5, beta: 50 })
    let committedSetter: UsePersistedState<number>[1] = () => undefined
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const [count, setCount] = usePersistedState(definition, itemKey, 0)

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
    expect(readEntry()).toEqual({ alpha: 5, beta: 50 })
    expect(screen.getByTestId('value')).toHaveTextContent('6')
  })
})

const PendingTransitionHolder = ({
  definition,
  gate,
  onRender,
}: {
  definition: PersistedStateDefinition
  gate: SuspenseGate
  onRender: (rendered: {
    setItemKey: (itemKey: string) => void
    setIsSuspended: (isSuspended: boolean) => void
    setValue: UsePersistedState<{ n: number }>[1]
    shownValue: { n: number }
  }) => void
}) => {
  const [itemKey, setKey] = useState('a')
  const [isSuspended, setSuspended] = useState(false)
  const [value, setPersisted] = usePersistedState(definition, itemKey, { n: 0 })

  onRender({ setItemKey: setKey, setIsSuspended: setSuspended, setValue: setPersisted, shownValue: value })

  return (
    <>
      <span data-testid="value">{value.n}</span>
      <Suspense fallback={null}>{isSuspended && <Suspender gate={gate} />}</Suspense>
    </>
  )
}
const UrgentRenderHolder = ({
  definition,
  gate,
  onRender,
}: {
  definition: PersistedStateDefinition
  gate: SuspenseGate
  onRender: (rendered: {
    setItemKey: (itemKey: string) => void
    setIsSuspended: (isSuspended: boolean) => void
    setTick: (tick: number) => void
    setValue: UsePersistedState<number>[1]
  }) => void
}) => {
  const [itemKey, setKey] = useState('a')
  const [isSuspended, setSuspended] = useState(false)
  const [tick, setTickState] = useState(0)
  const [value, setPersisted] = usePersistedState(definition, itemKey, 0)

  onRender({ setItemKey: setKey, setIsSuspended: setSuspended, setTick: setTickState, setValue: setPersisted })

  return (
    <>
      <span data-testid="value">{`${value}|${tick}`}</span>
      <Suspense fallback={null}>{isSuspended && <Suspender gate={gate} />}</Suspense>
    </>
  )
}

/**
 * React keeps an update made during render only while nothing of lower priority is pending; otherwise it
 * replays later updates on a state that predates it. A key change made while this hook still has a
 * transition update pending is the case that tells a key change committed as an ordinary update apart.
 */
describe('a key change made while a transition update is still pending', () => {
  test('keeps the setter, the subscription, the caller value and the optimistic value of the new key', async () => {
    const { fakeStorage, set, definition } = setupSync({ a: { n: 1 }, b: { n: 3 } })
    const addListener = jest.spyOn(fakeStorage.onChanged, 'addListener')
    const gate = createSuspenseGate(new Promise<never>(() => undefined))
    let setItemKey: (itemKey: string) => void = () => undefined
    let setIsSuspended: (isSuspended: boolean) => void = () => undefined
    let setValue: UsePersistedState<{ n: number }>[1] = () => undefined
    let shownValue: { n: number } | undefined

    render(
      <PendingTransitionHolder
        definition={definition}
        gate={gate}
        onRender={rendered => {
          setItemKey = rendered.setItemKey
          setIsSuspended = rendered.setIsSuspended
          setValue = rendered.setValue
          shownValue = rendered.shownValue
        }}
      />,
    )

    // A write to `a` that a held-back transition keeps pending for good.
    await act(async () => {
      startTransition(() => {
        setIsSuspended(true)
        setValue({ n: 9 })
      })
    })

    // Without the never-settling gate the transition commits and shows 9 instead of the stored 1, and the rest of this
    // test is no longer about a pending update.
    expect(screen.getByTestId('value')).toHaveTextContent('1')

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
    const { definition } = setupSync({ a: 1, b: 3 })
    const gate = createSuspenseGate(new Promise<never>(() => undefined))
    let setItemKey: (itemKey: string) => void = () => undefined
    let setIsSuspended: (isSuspended: boolean) => void = () => undefined
    let setTick: (tick: number) => void = () => undefined
    let setValue: UsePersistedState<number>[1] = () => undefined

    render(
      <UrgentRenderHolder
        definition={definition}
        gate={gate}
        onRender={rendered => {
          setItemKey = rendered.setItemKey
          setIsSuspended = rendered.setIsSuspended
          setTick = rendered.setTick
          setValue = rendered.setValue
        }}
      />,
    )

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

const TransitionValueHolder = ({
  definition,
  gate,
  onRender,
}: {
  definition: PersistedStateDefinition
  gate: SuspenseGate
  onRender: (rendered: {
    setValue: UsePersistedState<number>[1]
    setIsSuspended: (isSuspended: boolean) => void
  }) => void
}) => {
  const [value, setPersisted] = usePersistedState(definition, 'count', 0)
  const [isSuspended, setSuspended] = useState(false)

  onRender({ setValue: setPersisted, setIsSuspended: setSuspended })

  return (
    <>
      <span data-testid="value">{value}</span>
      <Suspense fallback={null}>{isSuspended && <Suspender gate={gate} />}</Suspense>
    </>
  )
}

describe('a value a transition set but never committed', () => {
  test('does not keep an urgent update to that same value from showing', async () => {
    const { definition } = setupSync()
    const gate = createSuspenseGate(new Promise<never>(() => undefined))
    let setValue: UsePersistedState<number>[1] = () => undefined
    let setIsSuspended: (isSuspended: boolean) => void = () => undefined

    render(
      <TransitionValueHolder
        definition={definition}
        gate={gate}
        onRender={rendered => {
          setValue = rendered.setValue
          setIsSuspended = rendered.setIsSuspended
        }}
      />,
    )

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
    const { readEntry, definition } = setupSync()
    const gate = createSuspenseGate(new Promise<never>(() => undefined))
    let setValue: UsePersistedState<number>[1] = () => undefined
    let setIsSuspended: (isSuspended: boolean) => void = () => undefined

    render(
      <TransitionValueHolder
        definition={definition}
        gate={gate}
        onRender={rendered => {
          setValue = rendered.setValue
          setIsSuspended = rendered.setIsSuspended
        }}
      />,
    )

    await act(async () => {
      startTransition(() => {
        setIsSuspended(true)
        setValue(5)
      })
    })

    expect(screen.getByTestId('value')).toHaveTextContent('0')
    expect(readEntry()).toEqual({ count: 5 })

    await act(async () => {
      setValue(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ count: 6 })
    expect(screen.getByTestId('value')).toHaveTextContent('6')
  })
})

const SilentWriteChild = ({
  entryKey,
  stored,
  itemKey,
  setCount,
}: {
  entryKey: string
  stored: { [key: string]: string }
  itemKey: string
  setCount: UsePersistedState<number>[1]
}) => {
  useLayoutEffect(() => {
    if (itemKey !== 'b') return

    stored[entryKey] = JSON.stringify({ a: 1, b: 50 })
    setCount(previous => previous + 1)
  }, [entryKey, stored, itemKey, setCount])

  return null
}
const SilentWriteHolder = ({
  definition,
  entryKey,
  stored,
  itemKey,
}: {
  definition: PersistedStateDefinition
  entryKey: string
  stored: { [key: string]: string }
  itemKey: string
}) => {
  const [count, setCount] = usePersistedState(definition, itemKey, 0)

  return (
    <>
      <span data-testid="value">{count}</span>
      <SilentWriteChild entryKey={entryKey} stored={stored} itemKey={itemKey} setCount={setCount} />
    </>
  )
}
const UndefinedSettingChild = ({
  itemKey,
  setValue,
}: {
  itemKey: string
  setValue: UsePersistedState<number | undefined>[1]
}) => {
  useLayoutEffect(() => {
    if (itemKey === 'b') setValue(undefined)
  }, [itemKey, setValue])

  return null
}
const UndefinedSettingHolder = ({
  definition,
  itemKey,
  onRender,
}: {
  definition: PersistedStateDefinition
  itemKey: string
  onRender: (rendered: { value: number | undefined; setValue: UsePersistedState<number | undefined>[1] }) => void
}) => {
  const [value, setValue] = usePersistedState<number | undefined>(definition, itemKey, 0)

  onRender({ value, setValue })

  return <UndefinedSettingChild itemKey={itemKey} setValue={setValue} />
}

type KeptSetterCallerKind = 'child' | 'earlier sibling' | 'later sibling'

interface KeptSetterProps {
  definition: PersistedStateDefinition
  caller: KeptSetterCallerKind
  entryKey: string
  stored: { [key: string]: string }
  keptSetter: { current: UsePersistedState<number>[1] | undefined }
  itemKey: string
  shouldCall: boolean
}

const CallKept = ({
  entryKey,
  stored,
  keptSetter,
  shouldCall,
}: Pick<KeptSetterProps, 'entryKey' | 'stored' | 'keptSetter' | 'shouldCall'>) => {
  useLayoutEffect(() => {
    if (!shouldCall) return

    stored[entryKey] = JSON.stringify({ a: 50, b: 10 })
    keptSetter.current?.(previous => previous + 1)
  }, [entryKey, stored, keptSetter, shouldCall])

  return null
}
const KeptSetterHolder = ({
  definition,
  caller,
  entryKey,
  stored,
  keptSetter,
  itemKey,
  shouldCall,
}: KeptSetterProps) => {
  const [count, setCount] = usePersistedState(definition, itemKey, 0)

  keptSetter.current ??= setCount

  return (
    <>
      <span data-testid="value">{count}</span>
      {caller === 'child' && (
        <CallKept entryKey={entryKey} stored={stored} keptSetter={keptSetter} shouldCall={shouldCall} />
      )}
    </>
  )
}
const Siblings = (props: KeptSetterProps) => (
  <>
    {props.caller === 'earlier sibling' && <CallKept {...props} />}
    <KeptSetterHolder {...props} />
    {props.caller === 'later sibling' && <CallKept {...props} />}
  </>
)
const LeavingKeyChild = ({ itemKey, setCount }: { itemKey: string; setCount: UsePersistedState<number>[1] }) => {
  useLayoutEffect(() => {
    if (itemKey === 'b') setCount(previous => previous + 1)
  }, [itemKey, setCount])

  return null
}
const LeavingKeyHolder = ({ definition, itemKey }: { definition: PersistedStateDefinition; itemKey: string }) => {
  const [, setCount] = usePersistedState(definition, itemKey, 0)
  const [keptSetCount] = useState(() => setCount)

  return <LeavingKeyChild itemKey={itemKey} setCount={keptSetCount} />
}

/**
 * Layout effects run children first: a child's layout effect runs before the hook's own, which commits
 * the key change into its state, and an ancestor's after it. Whatever a setter does there, the hook reads
 * the entry again as it subscribes, still within the commit, so these cases tell the paths apart by where
 * an updater starts: another writer moves the key on silently first, and an updater for the key the
 * commit shows starts from the value shown, while one for another key starts from storage.
 */
describe('a setter called from a layout effect in the commit that changes the key', () => {
  test('derives what the new setter sets from a child from the value shown, before the key committed', () => {
    const { entryKey, stored, readEntry, definition } = setupSync({ a: 1, b: 10 })
    const { rerender } = render(
      <SilentWriteHolder definition={definition} entryKey={entryKey} stored={stored} itemKey="a" />,
    )

    rerender(<SilentWriteHolder definition={definition} entryKey={entryKey} stored={stored} itemKey="b" />)

    // The setter belongs to the visit of `b` being committed, which shows 10.
    expect(readEntry()).toEqual({ a: 1, b: 11 })
    expect(screen.getByTestId('value')).toHaveTextContent('11')
  })

  test('carries a value the new setter set from a child into the state, where reading the entry cannot', () => {
    // A value set in the commit that changes the key is what the hook shows for the new key. `undefined`
    // never reaches storage, so reading the entry again as the hook subscribes cannot supply it; a key
    // commit that carried the render's read instead would show 10 here.
    const { readEntry, definition } = setupSync({ a: 1, b: 10 })
    let shownValue: number | undefined = -1
    let setter: UsePersistedState<number | undefined>[1] = () => undefined
    const keepRendered = (rendered: {
      value: number | undefined
      setValue: UsePersistedState<number | undefined>[1]
    }) => {
      shownValue = rendered.value
      setter = rendered.setValue
    }
    const { rerender } = render(<UndefinedSettingHolder definition={definition} itemKey="a" onRender={keepRendered} />)

    rerender(<UndefinedSettingHolder definition={definition} itemKey="b" onRender={keepRendered} />)

    expect(shownValue).toBeUndefined()

    act(() => {
      setter(previous => (previous ?? 100) + 1)
    })

    expect(readEntry()).toEqual({ a: 1, b: 101 })
    expect(shownValue).toBe(101)
  })

  // Mounts on `a`, moves to `b` and back to `a`, where `caller` moves `a` on silently and then calls the
  // setter the first visit of `a` returned, from its layout effect.
  const callKeptSetterOnReturn = (caller: KeptSetterCallerKind) => {
    const fixture = setupSync({ a: 1, b: 10 })
    const { entryKey, stored, definition } = fixture
    const keptSetter: KeptSetterProps['keptSetter'] = { current: undefined }
    const scenario = { definition, caller, entryKey, stored, keptSetter }
    const { rerender } = render(<Siblings {...scenario} itemKey="a" shouldCall={false} />)

    rerender(<Siblings {...scenario} itemKey="b" shouldCall={false} />)
    rerender(<Siblings {...scenario} itemKey="a" shouldCall />)

    return fixture
  }

  test.each([
    ['a child', 'child' as const],
    ['an earlier sibling', 'earlier sibling' as const],
    ['a later sibling', 'later sibling' as const],
  ])('derives what a setter kept from an earlier visit sets from %s from the value shown', (_, caller) => {
    const { readEntry } = callKeptSetterOnReturn(caller)

    expect(readEntry()).toEqual({ a: 2, b: 10 })
    expect(screen.getByTestId('value')).toHaveTextContent('2')
  })

  test('starts what a setter kept for the key being left sets from a child from storage', () => {
    const { entryKey, stored, readEntry, definition } = setupSync({ a: 10, b: 20 })
    const { rerender } = render(<LeavingKeyHolder definition={definition} itemKey="a" />)

    stored[entryKey] = JSON.stringify({ a: 30, b: 20 })
    rerender(<LeavingKeyHolder definition={definition} itemKey="b" />)

    // The hook shows `b` from this commit on, so the setter for `a` acts for a key it does not show.
    expect(readEntry()).toEqual({ a: 31, b: 20 })
  })
})

const LateReportHolder = ({ definition, itemKey }: { definition: PersistedStateDefinition; itemKey: string }) => {
  const [count] = usePersistedState(definition, itemKey, 0)

  return <span data-testid="value">{count}</span>
}
const ReportForA = ({ entryKey, itemKey }: { entryKey: string; itemKey: string }) => {
  useLayoutEffect(() => {
    if (itemKey !== 'b') return

    const oldValue = localStorage.getItem(entryKey)
    const newValue = JSON.stringify({ ...JSON.parse(oldValue ?? '{}'), a: 99 })

    localStorage.setItem(entryKey, newValue)
    globalThis.dispatchEvent(new StorageEvent('storage', { key: entryKey, oldValue, newValue }))
  }, [entryKey, itemKey])

  return null
}
const Tree = ({
  definition,
  entryKey,
  itemKey,
}: {
  definition: PersistedStateDefinition
  entryKey: string
  itemKey: string
}) => (
  <>
    <LateReportHolder definition={definition} itemKey={itemKey} />
    <ReportForA entryKey={entryKey} itemKey={itemKey} />
  </>
)

/**
 * Between the commit that changes the key and the passive effect that moves the subscription, the
 * previous key's listener is still registered and can deliver a report.
 */
describe("a report from the previous key's subscription after the key changed", () => {
  const entryKey = 'persisted_state_hook:lateReport'

  // A report about `a` must not reach `b`. With `b` stored, the hook's read as it subscribes to `b` would put
  // the stored value back over a stray report, so only the case with nothing stored for `b` shows a report
  // that leaked: a lingering listener applying it to the record committed for `b`.
  test.each([
    ['stored', { a: 1, b: 10 }, '10'],
    ['not stored', { a: 1 }, '0'],
  ])('does not replace what the new key shows (b %s)', (_, entry, shownForB) => {
    localStorage.setItem(entryKey, JSON.stringify(entry))

    const definition = definePersistedState('lateReport', storage)
    const { rerender } = render(<Tree definition={definition} entryKey={entryKey} itemKey="a" />)

    rerender(<Tree definition={definition} entryKey={entryKey} itemKey="b" />)

    // The report is about `a`, a key this hook has left; `b` keeps what it holds.
    expect(screen.getByTestId('value')).toHaveTextContent(shownForB)
  })
})

const CountedPager = ({
  definition,
  list,
  onRender,
}: {
  definition: PersistedStateDefinition
  list: string
  onRender: () => void
}) => {
  onRender()

  const [page, setPage] = usePersistedState(definition, `page:${list}`, 1)

  if (page > 3) setPage(3)

  return <span data-testid="value">{page}</span>
}
const ClampedPageChild = ({ page, committed }: { page: number; committed: number[] }) => {
  useEffect(() => {
    committed.push(page)
  }, [page, committed])

  return null
}
const ClampingPager = ({
  definition,
  list,
  committed,
}: {
  definition: PersistedStateDefinition
  list: string
  committed: number[]
}) => {
  const [page, setPage] = usePersistedState(definition, `page:${list}`, 1)

  if (page > 3) setPage(3)

  return <ClampedPageChild page={page} committed={committed} />
}
const DraftChild = ({ itemKey, draft, committed }: { itemKey: string; draft: string; committed: string[] }) => {
  useEffect(() => {
    committed.push(`${itemKey}=${draft}`)
  }, [itemKey, draft, committed])

  return null
}
const Editor = ({
  definition,
  itemKey,
  committed,
}: {
  definition: PersistedStateDefinition
  itemKey: string
  committed: string[]
}) => {
  const [previousKey, setPreviousKey] = useState(itemKey)
  const [draft, setDraft] = usePersistedState(definition, `draft:${itemKey}`, '')

  if (previousKey !== itemKey) {
    setPreviousKey(itemKey)
    setDraft('')
  }

  return <DraftChild itemKey={itemKey} draft={draft} committed={committed} />
}
const HeldBackPager = ({
  definition,
  gate,
  onRender,
}: {
  definition: PersistedStateDefinition
  gate: SuspenseGate
  onRender: (rendered: { setList: (list: string) => void; setTick: (tick: number) => void }) => void
}) => {
  const [list, setListState] = useState('a')
  const [tick, setTickState] = useState(0)
  const [page, setPage] = usePersistedState(definition, `page:${list}`, 1)

  onRender({ setList: setListState, setTick: setTickState })

  if (page > 3) setPage(3)

  return (
    <>
      <span data-testid="value">{`${page}|${tick}`}</span>
      <Suspense fallback={<span data-testid="fallback" />}>{list === 'b' && <Suspender gate={gate} />}</Suspense>
    </>
  )
}

/**
 * React's pattern of adjusting state while rendering calls a setter during the render that changes the
 * key. The hook shows the new key from that render on, so the value set there has to be what it shows.
 */
describe('a setter called while rendering the key change', () => {
  test('shows the value it sets, so a clamp in render settles in one write', () => {
    // Showing the new key's read instead, while the change is pending, keeps the clamp's condition true
    // and the component re-rendering until React gives up.
    const { set, readEntry, definition } = setupSync({ 'page:b': 9 })
    let renders = 0
    const countRender = (): void => {
      renders += 1
    }
    const { rerender } = render(<CountedPager definition={definition} list="a" onRender={countRender} />)

    renders = 0
    set.mockClear()

    rerender(<CountedPager definition={definition} list="b" onRender={countRender} />)

    expect(screen.getByTestId('value')).toHaveTextContent('3')
    expect(readEntry()).toEqual({ 'page:b': 3 })
    expect(set).toHaveBeenCalledTimes(1)
    expect(renders).toBeLessThanOrEqual(4)
  })

  test('commits only the clamped value, though nothing else in the component updates', () => {
    // The setter's dispatch is what makes React run the render again: the reducer drops the value, as the
    // state still holds the previous key, but the render that follows shows it from the record. Without
    // that dispatch the render commits the stored 9 first; the clamp test above cannot tell, as another
    // update in its own render would re-run it anyway.
    const { definition } = setupSync({ 'page:b': 9 })
    const committed: number[] = []
    const { rerender } = render(<ClampingPager definition={definition} list="a" committed={committed} />)

    committed.length = 0

    rerender(<ClampingPager definition={definition} list="b" committed={committed} />)

    expect(committed).toEqual([3])
  })

  test('commits only the value set while rendering, not the read it replaced', () => {
    // A guard on the previous key resets the draft as the key changes; no commit may show the new key's
    // stored draft first.
    const { definition } = setupSync({ 'draft:b': 'old b draft' })
    const committed: string[] = []
    const { rerender } = render(<Editor definition={definition} itemKey="a" committed={committed} />)

    committed.length = 0

    rerender(<Editor definition={definition} itemKey="b" committed={committed} />)

    expect(committed).toEqual(['b='])
  })

  test('keeps the clamped value of a key change a transition holds back out of urgent renders', async () => {
    // The record shown while a key change is pending belongs to the render that carries the change, so an
    // urgent render, which shows the committed key, never shows what a setter set on it.
    const { readEntry, definition } = setupSync({ 'page:a': 1, 'page:b': 9 })
    let settle: () => void = () => undefined
    const gate = createSuspenseGate(
      new Promise<void>(resolve => {
        settle = resolve
      }),
    )
    let setList: (list: string) => void = () => undefined
    let setTick: (tick: number) => void = () => undefined

    render(
      <HeldBackPager
        definition={definition}
        gate={gate}
        onRender={rendered => {
          setList = rendered.setList
          setTick = rendered.setTick
        }}
      />,
    )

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
    expect(readEntry()).toEqual({ 'page:a': 1, 'page:b': 3 })
  })
})

describe('a setter that escaped a render React discarded', () => {
  test('writes its own key but does not change what the committed key shows', async () => {
    // A consumer that keeps the setter of a held-back `beta` render can call it while `alpha` is shown. It
    // is taken for a pending visit (#992), so its value reaches the reducer, which drops it for any key but
    // the one it holds; without that, `alpha` would show 99.
    const { readEntry, definition } = setupSync({ alpha: 5, beta: 50 })
    let escapedSetter: UsePersistedState<number>[1] | undefined
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const [count, setCount] = usePersistedState(definition, itemKey, 0)

      if (itemKey === 'beta') escapedSetter = setCount

      return <span data-testid="value">{count}</span>
    })

    await holdBackKeyChange()

    expect(escapedSetter).toBeDefined()

    act(() => {
      escapedSetter?.(99)
    })

    expect(readEntry()).toEqual({ alpha: 5, beta: 99 })
    expect(screen.getByTestId('value')).toHaveTextContent('5')
  })
})

const SetterRecordingHolder = ({
  definition,
  itemKey,
  settersForB,
}: {
  definition: PersistedStateDefinition
  itemKey: string
  settersForB: Set<UsePersistedState<number>[1]>
}) => {
  const [value, setValue] = usePersistedState(definition, itemKey, 0)

  if (itemKey === 'b') settersForB.add(setValue)

  return <span data-testid="value">{value}</span>
}

describe('the commits a key change costs', () => {
  test('are one to mount and two to change the key, with the record and its setter kept', () => {
    // The key change is committed by one update from the hook's layout effect, which is dispatched only
    // while the state is behind the key: dispatching it on every commit would add a commit to each mount and
    // each key change. That update carries the record the render showed, the very object, so the setter
    // returned by the first render with the new key is the one kept after the commit and the subscription
    // stays put.
    const { fakeStorage, definition } = setupSync({ a: 1, b: 2 })
    const addListener = jest.spyOn(fakeStorage.onChanged, 'addListener')
    let commits = 0
    const settersForB = new Set<UsePersistedState<number>[1]>()
    const tree = (itemKey: string) => (
      <Profiler
        id="holder"
        onRender={() => {
          commits += 1
        }}
      >
        <SetterRecordingHolder definition={definition} itemKey={itemKey} settersForB={settersForB} />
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

const KeyRedirectHolder = ({
  definition,
  itemKey,
  onSetter,
}: {
  definition: PersistedStateDefinition
  itemKey: string
  onSetter: (setter: UsePersistedState<number>[1]) => void
}) => {
  const [value, setValue] = usePersistedState(definition, itemKey, 0)

  onSetter(setValue)

  return <span data-testid="value">{`${itemKey}:${value}`}</span>
}
const RedirectingParent = ({
  definition,
  requestedKey,
  onSetter,
}: {
  definition: PersistedStateDefinition
  requestedKey: string
  onSetter: (setter: UsePersistedState<number>[1]) => void
}) => {
  const [redirectedKey, setRedirectedKey] = useState<string>()
  const itemKey = redirectedKey ?? requestedKey

  useLayoutEffect(() => {
    if (itemKey === 'b') setRedirectedKey('c')
  }, [itemKey])

  return <KeyRedirectHolder definition={definition} itemKey={itemKey} onSetter={onSetter} />
}

describe('a key change made before the state caught up with the previous one', () => {
  test('is committed, so the setter for the newest key changes what the hook shows', () => {
    // The parent's layout effect turns `b` into `c` in the commit that brought `b`, after the hook's own
    // layout effect dispatched `b`. The state is behind the key on both renders, so only the record the
    // render shows tells the hook's effect that `c` still has to be committed.
    const { readEntry, definition } = setupSync({ a: 1, b: 2, c: 3 })
    let setter: UsePersistedState<number>[1] = () => undefined
    const keepSetter = (kept: UsePersistedState<number>[1]): void => {
      setter = kept
    }
    const { rerender } = render(<RedirectingParent definition={definition} requestedKey="a" onSetter={keepSetter} />)

    rerender(<RedirectingParent definition={definition} requestedKey="b" onSetter={keepSetter} />)

    expect(screen.getByTestId('value')).toHaveTextContent('c:3')

    act(() => {
      setter(30)
    })

    expect(readEntry()).toEqual({ a: 1, b: 2, c: 30 })
    expect(screen.getByTestId('value')).toHaveTextContent('c:30')
  })
})

describe('a setter kept while the key changes and changes back', () => {
  const entryKey = 'persisted_state_hook:roundTrip'

  // Mounts a hook on `a` over either backend; only the silent one exposes its entries for other writers.
  const mountRoundTripHook = (backend: 'silent' | 'localStorage') => {
    const entry = JSON.stringify({ a: 10 })
    const fake = createFakeSyncStorage({ [entryKey]: entry })

    if (backend === 'localStorage') localStorage.setItem(entryKey, entry)

    const definition = definePersistedState('roundTrip', backend === 'silent' ? fake.fakeStorage : storage)
    const readStored = (): unknown =>
      JSON.parse((backend === 'silent' ? fake.stored : localStorage.__STORE__)[entryKey])
    const hook = renderHook(({ itemKey }) => usePersistedState<number>(definition, itemKey, 0), {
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

  test('falls back to the initial value given with its own key when storage holds nothing for it', () => {
    const { readEntry, definition } = setupSync()
    const hook = renderHook(
      ({ itemKey, initialValue }) => usePersistedState<number>(definition, itemKey, initialValue),
      {
        initialProps: { itemKey: 'a', initialValue: 100 },
      },
    )
    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b', initialValue: 200 })

    act(() => {
      keptSetter(previous => previous + 1)
    })

    // The initial value passed now belongs to `b`; `a` was given 100.
    expect(readEntry()).toEqual({ a: 101 })
    expect(hook.result.current[0]).toBe(200)
  })

  test('throws for an entry it cannot read before calling the updater, logging nothing and leaving it', () => {
    const { hook, silentEntries } = mountRoundTripHook('silent')
    const keptSetter = hook.result.current[1]
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const updater = jest.fn((previous: number) => previous + 1)

    hook.rerender({ itemKey: 'b' })
    silentEntries[entryKey] = '{not json'

    const thrown = catchThrown(() =>
      act(() => {
        keptSetter(updater)
      }),
    )

    expect(thrown).toBeInstanceOf(Error)
    expect(updater).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    expect(silentEntries[entryKey]).toBe('{not json')
  })
})

describe('a lazy initial value of a key the hook has left', () => {
  // The public type takes `T`, but the hook resolves a function initial value, as `useState` does.
  const initialValueFor = (itemKey: string, initializeA: () => number): number =>
    (itemKey === 'a' ? initializeA : 0) as unknown as number

  test('is resolved as the base of an updater when the key holds nothing', () => {
    const { readEntry, definition } = setupSync()
    const initializeA = jest.fn(() => 1)
    const hook = renderHook(
      ({ itemKey }) => usePersistedState<number>(definition, itemKey, initialValueFor(itemKey, initializeA)),
      {
        initialProps: { itemKey: 'a' },
      },
    )
    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })
    initializeA.mockClear()

    act(() => {
      keptSetter(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ a: 2 })
  })
})

describe('a value another tab writes back', () => {
  const definition = definePersistedState('writtenBack', storage)
  const entryKey = 'persisted_state_hook:writtenBack'

  test('is followed back to after the hook set a different one', () => {
    localStorage.setItem(entryKey, JSON.stringify({ a: { v: 1 } }))

    const { result } = renderHook(() => usePersistedState(definition, 'a', { v: 0 }))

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
  const definition = definePersistedState('drafts', storage)

  test('restores the initialValue the hook has now, not the one it mounted with', () => {
    const { result, rerender } = renderHook(
      ({ initialValue }) => usePersistedState(definition, 'draft', initialValue),
      {
        initialProps: { initialValue: 'first' },
      },
    )

    act(() => {
      result.current[1]('edited')
    })

    rerender({ initialValue: 'second' })

    act(() => {
      clearPersistedState(definition)
    })

    // A caller whose default travels with its data — `usePersistedState(definition, 'draft',
    // props.defaultDraft)` — gets the default of the record it is showing. The
    // key-change path already reads the live initialValue, so a removal reading
    // the mount-time one makes one hook answer "what is my initial value?" two
    // different ways depending on which path asked.
    expect(result.current[0]).toBe('second')
  })
})

describe('a clear in another tab', () => {
  const definition = definePersistedState('cross_tab', storage)

  // The HTML Standard broadcasts `clear()` with a null key, oldValue and newValue.
  // jsdom rejects the mock storage as a constructor argument, so the area is attached afterwards.
  function dispatchClearFromAnotherTab(): void {
    localStorage.clear()

    const event = new StorageEvent('storage', { key: null, oldValue: null, newValue: null })

    Object.defineProperty(event, 'storageArea', { value: localStorage })

    globalThis.dispatchEvent(event)
  }

  test('resets the hook to its initial value', () => {
    const { result } = renderHook(() => usePersistedState(definition, 'draft', 'initial'))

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

    const { result } = renderHook(() => usePersistedState(definition, 'draft', 'initial'), { reactStrictMode: true })

    expect(result.current[0]).toBe('stored')

    act(() => {
      dispatchClearFromAnotherTab()
    })

    expect(result.current[0]).toBe('initial')
  })

  test('resets a hook after its key changed', () => {
    localStorage.setItem('persisted_state_hook:cross_tab', JSON.stringify({ second: 'stored' }))

    const { result, rerender } = renderHook(({ itemKey }) => usePersistedState(definition, itemKey, 'initial'), {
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
    const { result, unmount } = renderHook(() => usePersistedState(definition, 'draft', 'initial'))

    act(() => {
      result.current[1]('edited')
    })

    unmount()
    localStorage.removeItem('persisted_state_hook:cross_tab')

    const initialValue = jest.fn(() => 'initial')

    renderHook(() => usePersistedState(definition, 'draft', initialValue))

    const callsBeforeClear = initialValue.mock.calls.length

    localStorage.setItem('another_library', 'value')

    act(() => {
      dispatchClearFromAnotherTab()
    })

    expect(initialValue).toHaveBeenCalledTimes(callsBeforeClear)
  })

  test('leaves a hook alone when its entry held nothing', () => {
    const initialValue = jest.fn(() => 'initial')

    renderHook(() => usePersistedState(definition, 'untouched', initialValue))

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
  const definition = definePersistedState('echo', storage)

  test('applies the storage event emitted by its own write', () => {
    const { result } = renderHook(() => usePersistedState<{ count: number }>(definition, 'own', { count: 0 }))
    const applied = { count: 1 }

    act(() => {
      result.current[1](applied)
    })

    expect(result.current[0]).toEqual(applied)
    expect(result.current[0]).not.toBe(applied)
  })

  test('still applies a write made by another hook on the same key', () => {
    const { result: writer } = renderHook(() => usePersistedState(definition, 'shared', 'initial'))
    const { result: reader } = renderHook(() => usePersistedState(definition, 'shared', 'initial'))

    act(() => {
      writer.current[1]('from the writer')
    })

    expect(reader.current[0]).toBe('from the writer')
  })

  test('applies a later event even when its entry matches an earlier write', () => {
    const { result } = renderHook(() => usePersistedState(definition, 'sticky', 'initial'))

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

  test.each(STRICT_MODES)(
    'keeps the identity of a value whose key a write left unchanged (%s)',
    (_, reactStrictMode) => {
      localStorage.setItem(entryKey, JSON.stringify({ settings: { theme: 'dark' } }))

      const effectRuns = jest.fn()
      const { result } = renderHook(
        () => {
          const [settings] = usePersistedState(definition, 'settings', { theme: 'light' })
          const [count, setCount] = usePersistedState(definition, 'count', 0)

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
      // Every write on the definition rewrites the shared entry, but this key's item in
      // it did not change. Decoding it again would wake every effect keyed on it,
      // and one that writes a sibling key would never stop.
      expect(effectRuns).toHaveBeenCalledTimes(runsBefore)
      expect(result.current.settings).toBe(settingsBefore)
    },
  )

  test('keeps the identity of a value when another tab rewrites only a sibling key', () => {
    localStorage.setItem(entryKey, JSON.stringify({ settings: { theme: 'dark' }, count: 0 }))

    const { result } = renderHook(() => usePersistedState(definition, 'settings', { theme: 'light' }))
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
    const { result } = renderHook(() => usePersistedState<number | null>(definition, 'nan', 0))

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

// A read that took a stored falsy value for an absent one would be corrected by the read made as the hook
// subscribes, one render later, so the value of every render has to be checked, not only the last.
describe('a stored falsy value', () => {
  test.each<[string, number | boolean, number | boolean]>([
    ['0', 0, 7],
    ['false', false, true],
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
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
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

  test('reports an empty stored entry and falls back to the initial value', () => {
    localStorage.setItem(entryKey, '')
    const getItem = localStorage.getItem as jest.Mock
    const defaultGetItem = getItem.getMockImplementation()

    // jest-localstorage-mock treats an empty string as absent, unlike Web Storage.
    getItem.mockImplementation(key => (key in localStorage.__STORE__ ? localStorage.__STORE__[key] : null))
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const { result } = renderHook(() => usePersistedState(definition, 'foo', 'initial'))

      expect(result.current[0]).toBe('initial')
      expect(consoleError).toHaveBeenCalledWith(expect.any(String), expect.any(SyntaxError))
    } finally {
      getItem.mockImplementation(defaultGetItem)
    }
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

    expect(localStorage.__STORE__[entryKey]).toBe('{"alpha":"kept","__proto__":"written"}')

    const { result: reader } = renderHook(() => usePersistedState(definition, '__proto__', 'fresh initial'))

    expect(reader.current[0]).toBe('written')
  })

  test('reports a non-object JSON entry and mounts on its initial value', () => {
    localStorage.setItem(entryKey, '5')
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    const { result } = renderHook(() => usePersistedState(definition, 'foo', 'initial'))

    expect(result.current[0]).toBe('initial')
    expect(consoleError).toHaveBeenCalledWith(expect.any(String), expect.any(TypeError))
  })
})

describe('setter identity', () => {
  const definition = definePersistedState('identity', storage)

  test('survives a re-render but follows a changed key', () => {
    const { result, rerender } = renderHook(({ itemKey }) => usePersistedState(definition, itemKey, 'value'), {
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
    const { result } = renderHook(() => usePersistedState(definition, 'written', 'initial'))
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

const CountedChild = memo(({ shownValue, onRender }: { shownValue: number; onRender: () => void }) => {
  onRender()

  return <span>{String(shownValue)}</span>
})
const HeldValueHolder = ({
  definition,
  heldValue,
  onState,
  onEffect,
  onChildRender,
}: {
  definition: PersistedStateDefinition
  heldValue: number
  onState: (state: UsePersistedState<number>) => void
  onEffect: () => void
  onChildRender: () => void
}) => {
  const state = usePersistedState(definition, 'held', heldValue)

  onState(state)

  useEffect(() => {
    onEffect()
  })

  return <CountedChild shownValue={state[0]} onRender={onChildRender} />
}

describe('setting the value a hook already holds', () => {
  // NaN is the value `===` would call changed, so it is what tells `Object.is` apart from it.
  test.each([
    ['a number', 3],
    ['NaN', Number.NaN],
  ])('leaves children, effects, the value and the setter as they were (%s)', (_, heldValue) => {
    // Silent, so no report of the write follows it: storage keeps NaN as `null`, and a reported write
    // would move the hook to that `null` as a change of its own.
    const { definition } = setupSync()
    let childRenders = 0
    let effectRuns = 0
    let returned: UsePersistedState<number> | undefined
    const countChildRender = (): void => {
      childRenders += 1
    }
    const countEffectRun = (): void => {
      effectRuns += 1
    }
    const keepState = (state: UsePersistedState<number>): void => {
      returned = state
    }

    render(
      <HeldValueHolder
        definition={definition}
        heldValue={heldValue}
        onState={keepState}
        onEffect={countEffectRun}
        onChildRender={countChildRender}
      />,
    )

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
    const { definition } = setupSync()
    const { result } = renderHook(() => usePersistedState(definition, 'batched', 3))

    act(() => {
      result.current[1](4)
      result.current[1](3)
    })

    // The second set equals what the hook rendered, not what it was last given; comparing it with the
    // rendered value would skip it and leave 4 on screen.
    expect(result.current[0]).toBe(3)
  })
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

    jest.spyOn(console, 'error').mockImplementation(() => {})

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

    const definition = definePersistedState('syncConcurrent', memoryStorage)
    const alpha = renderHook(() => usePersistedState<string>(definition, 'alpha', 'initial'))
    const beta = renderHook(() => usePersistedState<string>(definition, 'beta', 'initial'))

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
  test.each([
    ['an empty shared entry', '', SyntaxError],
    ['an unreadable entry', '{"alpha":"one"', SyntaxError],
    ['a non-object entry', 'null', TypeError],
  ])('throws for %s without replacing its bytes', (_name, persistedEntry, ErrorType) => {
    const { entryKey, set, stored, definition } = setupSync()

    stored[entryKey] = persistedEntry

    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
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
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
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
