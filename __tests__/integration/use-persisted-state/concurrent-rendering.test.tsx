import { usePersistedState } from '../../../src'
import React, { Suspense, startTransition, useEffect, useLayoutEffect, useState } from 'react'
import { render, act, screen } from '@testing-library/react'
import type { PersistedStateDefinition, UsePersistedState } from '../../../src/@types/hook'
import {
  type SuspenseGate,
  Suspender,
  createSuspenseGate,
  notMountedWarnings,
  renderWithHeldBackKeyChange,
  renderWithHeldBackMount,
} from '../../helpers/render-harness'
import { setupSync } from './fixtures'

// Key changes made under a transition, during a render, in a layout effect of the committing render, or in a render
// React discards go here. One stays in key-changes.test.tsx with its describe: "a key change made before the state
// caught up with the previous one", where a parent's layout effect turns the key again.

/**
 * A write to the committed key while a key change is held back has to land exactly as it would with
 * nothing held back, not by way of a fresh read of the key that only happens to show the same number.
 */
describe('a write while a key change is held back', () => {
  test('keeps the setter, the subscription, the storage reads and the caller value of a plain write', async () => {
    // Silent, so the write is never reported back and the hook keeps the caller's own object.
    const { fakeStorage, get, definition } = setupSync({ alpha: { n: 5 }, beta: { n: 50 } })
    const addListener = vi.spyOn(fakeStorage.onChanged, 'addListener')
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

    expect(screen.getByTestId('value').textContent).toBe('6')

    const heldBackWrite = { n: 7 }
    const subscriptionsBeforeWrite = addListener.mock.calls.length

    act(() => {
      setterBeforeTransition(heldBackWrite)
    })

    // Reading the key again in place of the write shows the same number, but as a value decoded from
    // storage instead of the caller's own object, after a read a plain write does not make while
    // rendering, with a setter of a new identity, and with the subscription renewed for a key that
    // never changed.
    expect(screen.getByTestId('value').textContent).toBe('7')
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
    expect(screen.getByTestId('value').textContent).toBe('6')
    expect(readEntry()).toEqual({ alpha: 6, beta: 50 })
  })

  test('shows the value it held before the set when the write throws', async () => {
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

    // The failed write rolls back to what `alpha` held, not to what the held-back `beta` render would show.
    expect(readEntry()).toEqual({ alpha: 5, beta: 50 })
    expect(screen.getByTestId('value').textContent).toBe('5')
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
  test('keeps the setter, the subscription and the caller value of the new key, and rolls back a failed write', async () => {
    const { fakeStorage, set, definition } = setupSync({ a: { n: 1 }, b: { n: 3 } })
    const addListener = vi.spyOn(fakeStorage.onChanged, 'addListener')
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
    expect(screen.getByTestId('value').textContent).toBe('1')

    await act(async () => {
      setItemKey('b')
    })

    expect(screen.getByTestId('value').textContent).toBe('3')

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

    // A rollback puts back the object the hook held, which is `written`, not a decoded copy.
    expect(shownValue).toBe(written)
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

    expect(screen.getByTestId('value').textContent).toBe('3|0')

    const setterForB = setValue

    await act(async () => {
      startTransition(() => setterForB(7))
    })

    expect(screen.getByTestId('value').textContent).toBe('3|0')

    await act(async () => {
      setTick(1)
    })

    expect(screen.getByTestId('value').textContent).toBe('3|1')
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

    expect(screen.getByTestId('value').textContent).toBe('0')

    await act(async () => {
      setValue(5)
    })

    // The transition that set 5 may never commit, so an urgent 5 must show now, as it would with `useState`.
    expect(screen.getByTestId('value').textContent).toBe('5')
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

    expect(screen.getByTestId('value').textContent).toBe('0')
    expect(readEntry()).toEqual({ count: 5 })

    await act(async () => {
      setValue(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ count: 6 })
    expect(screen.getByTestId('value').textContent).toBe('6')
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
    expect(screen.getByTestId('value').textContent).toBe('11')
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
    expect(screen.getByTestId('value').textContent).toBe('2')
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

type Dated = { when: Date | string } | undefined

const DatedEditor = ({
  definition,
  itemKey,
  seenTypes,
}: {
  definition: PersistedStateDefinition
  itemKey: string
  seenTypes: string[]
}) => {
  const [value, setValue] = usePersistedState<Dated>(definition, itemKey, undefined)

  if (itemKey === 'b' && value === undefined) {
    setValue(() => ({ when: new Date(0) }))
    setValue(previous => {
      seenTypes.push(typeof previous?.when)

      return previous
    })
  }

  return null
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

    expect(screen.getByTestId('value').textContent).toBe('3')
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

  test('starts a second updater from the value the first set, not from a copy read back from storage', () => {
    const { definition } = setupSync({})
    const seenTypes: string[] = []
    const { rerender } = render(<DatedEditor definition={definition} itemKey="a" seenTypes={seenTypes} />)

    rerender(<DatedEditor definition={definition} itemKey="b" seenTypes={seenTypes} />)

    // A copy decoded from storage would carry the date as a string.
    expect(seenTypes).toEqual(['object'])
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
    expect(screen.getByTestId('value').textContent).toBe('1|1')

    await act(async () => {
      settle()
    })

    expect(screen.getByTestId('value').textContent).toBe('3|1')
    expect(readEntry()).toEqual({ 'page:a': 1, 'page:b': 3 })
  })
})

let setterFromHeldBackRender: UsePersistedState<number>[1] | undefined

const OtherMountCaller = ({ definition }: { definition: PersistedStateDefinition }) => {
  usePersistedState(definition, 'gamma', 0)

  useLayoutEffect(() => {
    setterFromHeldBackRender?.(previous => previous + 1)
  }, [])

  return null
}

describe('a setter that escaped a render React discarded', () => {
  beforeEach(() => {
    setterFromHeldBackRender = undefined
  })

  test('writes its own key but does not change what the committed key shows', async () => {
    // A consumer that keeps the setter of a held-back `beta` render can call it while `alpha` is shown. It
    // is taken for a pending visit, so its value reaches the reducer, which drops it for any key but the one it
    // holds; without that, `alpha` would show 99.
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
    expect(screen.getByTestId('value').textContent).toBe('5')
  })

  test("starts an updater from storage when a layout effect of another root's mount calls the kept setter", async () => {
    const { entryKey, stored, readEntry, definition } = setupSync({ alpha: 5, beta: 50 })
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const [count, setCount] = usePersistedState(definition, itemKey, 0)

      if (itemKey === 'beta') setterFromHeldBackRender = setCount

      return <span data-testid="value">{count}</span>
    })

    await holdBackKeyChange()

    // Written past the fake's reports, so only a read of storage finds 80.
    stored[entryKey] = JSON.stringify({ alpha: 5, beta: 80 })

    // Another root's mount marks its own record in this run, which must not make the kept setter count as rendering.
    act(() => {
      render(<OtherMountCaller definition={definition} />)
    })

    expect(readEntry()).toEqual({ alpha: 5, beta: 81 })
    expect(screen.getByTestId('value').textContent).toBe('5')
  })

  test('starts an updater from storage although the test runner fakes queueMicrotask', async () => {
    vi.useFakeTimers({ toFake: ['queueMicrotask'] })

    try {
      const { entryKey, stored, readEntry, definition } = setupSync({ alpha: 5, beta: 50 })
      let escapedSetter: UsePersistedState<number>[1] | undefined
      const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
        const [count, setCount] = usePersistedState(definition, itemKey, 0)

        if (itemKey === 'beta') escapedSetter = setCount

        return <span data-testid="value">{count}</span>
      })

      await holdBackKeyChange()

      stored[entryKey] = JSON.stringify({ alpha: 5, beta: 80 })

      act(() => {
        escapedSetter?.(previous => previous + 1)
      })

      expect(readEntry()).toEqual({ alpha: 5, beta: 81 })
    } finally {
      vi.useRealTimers()
    }
  })

  test('starts an updater from what storage holds, not from the read of the render React discarded', async () => {
    const { entryKey, stored, readEntry, definition } = setupSync({ alpha: 5, beta: 50 })
    let escapedSetter: UsePersistedState<number>[1] | undefined
    const { holdBackKeyChange } = renderWithHeldBackKeyChange(({ itemKey }) => {
      const [count, setCount] = usePersistedState(definition, itemKey, 0)

      if (itemKey === 'beta') escapedSetter = setCount

      return <span data-testid="value">{count}</span>
    })

    await holdBackKeyChange()

    // Written past the fake's reports, so nothing tells the discarded render, which read 50, that `beta` moved.
    stored[entryKey] = JSON.stringify({ alpha: 5, beta: 80 })

    act(() => {
      escapedSetter?.(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ alpha: 5, beta: 81 })
    expect(screen.getByTestId('value').textContent).toBe('5')
  })
})

let setterFromDiscardedMount: UsePersistedState<number>[1] | undefined

// React logs the warning once per component name, so no two tests share a component: a test that ran first would use up
// the warning, and a test asserting its absence would pass on faulty code.
const ConsumerSetAfterMount = ({ definition }: { definition: PersistedStateDefinition }) => {
  const [count, setCount] = usePersistedState(definition, 'beta', 0)

  setterFromDiscardedMount ??= setCount

  return <span data-testid="value">{count}</span>
}

const ConsumerSetBeforeMount = ({ definition }: { definition: PersistedStateDefinition }) => {
  const [count, setCount] = usePersistedState(definition, 'beta', 0)

  setterFromDiscardedMount ??= setCount

  return <span data-testid="value">{count}</span>
}

// Calls the kept setter from the layout effect of the mount that commits, during that mount's run.
const ConsumerSetInMountEffect = ({ definition }: { definition: PersistedStateDefinition }) => {
  const [count, setCount] = usePersistedState(definition, 'beta', 0)
  const keptSetter = setterFromDiscardedMount

  setterFromDiscardedMount ??= setCount

  useLayoutEffect(() => {
    keptSetter?.(previous => previous + 1)
  }, [])

  return <span data-testid="value">{count}</span>
}

const ConsumerUpdatedAfterMount = ({ definition }: { definition: PersistedStateDefinition }) => {
  const [count, setCount] = usePersistedState(definition, 'beta', 0)

  setterFromDiscardedMount ??= setCount

  return <span data-testid="value">{count}</span>
}

describe('a setter kept from a mount React discarded', () => {
  beforeEach(() => {
    setterFromDiscardedMount = undefined
  })

  test('writes without a warning that the component has not mounted, once the mount has committed', async () => {
    const consoleError = vi.spyOn(console, 'error')
    const { readEntry, definition } = setupSync({ beta: 50 })
    const { holdBackMount, commitMount } = renderWithHeldBackMount(<ConsumerSetAfterMount definition={definition} />)

    await holdBackMount()
    await commitMount()

    act(() => {
      setterFromDiscardedMount?.(77)
    })

    expect(readEntry()).toEqual({ beta: 77 })
    expect(notMountedWarnings(consoleError)).toEqual([])
  })

  test('writes without a warning that the component has not mounted, before the mount commits', async () => {
    const consoleError = vi.spyOn(console, 'error')
    const { readEntry, definition } = setupSync({ beta: 50 })
    const { holdBackMount, commitMount } = renderWithHeldBackMount(<ConsumerSetBeforeMount definition={definition} />)

    await holdBackMount()

    act(() => {
      setterFromDiscardedMount?.(77)
    })

    await commitMount()

    expect(readEntry()).toEqual({ beta: 77 })
    expect(notMountedWarnings(consoleError)).toEqual([])
  })

  test('starts an updater from storage when a layout effect of the committing mount calls the kept setter', async () => {
    const consoleError = vi.spyOn(console, 'error')
    const { entryKey, stored, readEntry, definition } = setupSync({ beta: 50 })
    const { holdBackMount, commitMount } = renderWithHeldBackMount(<ConsumerSetInMountEffect definition={definition} />)

    await holdBackMount()

    // Written past the fake's reports, so only a read of storage finds 80.
    stored[entryKey] = JSON.stringify({ beta: 80 })

    await commitMount()

    expect(readEntry()).toEqual({ beta: 81 })
    expect(notMountedWarnings(consoleError)).toEqual([])
  })

  test('starts an updater from what storage holds, not from the read of the discarded mount', async () => {
    const { entryKey, stored, readEntry, definition } = setupSync({ beta: 50 })
    const { holdBackMount, commitMount } = renderWithHeldBackMount(
      <ConsumerUpdatedAfterMount definition={definition} />,
    )

    await holdBackMount()
    await commitMount()

    // Written past the fake's reports, so only a read of storage finds 80.
    stored[entryKey] = JSON.stringify({ beta: 80 })

    act(() => {
      setterFromDiscardedMount?.(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ beta: 81 })
  })
})

const MountClampingPager = ({
  definition,
  committed,
}: {
  definition: PersistedStateDefinition
  committed: number[]
}) => {
  const [page, setPage] = usePersistedState(definition, 'page', 1)

  if (page > 3) setPage(3)

  useLayoutEffect(() => {
    committed.push(page)
  })

  return null
}

const TwiceSettingPager = ({
  definition,
  committed,
}: {
  definition: PersistedStateDefinition
  committed: number[]
}) => {
  const [page, setPage] = usePersistedState(definition, 'page', 1)
  const [hasSet, setHasSet] = useState(false)

  if (!hasSet) {
    setHasSet(true)
    setPage(3)
    setPage(previous => previous + 1)
  }

  useLayoutEffect(() => {
    committed.push(page)
  })

  return null
}

const FailingClampPager = ({
  definition,
  committed,
}: {
  definition: PersistedStateDefinition
  committed: number[]
}) => {
  const [page, setPage] = usePersistedState(definition, 'page', 1)
  const [hasTried, setHasTried] = useState(false)

  if (!hasTried && page > 3) {
    setHasTried(true)

    try {
      setPage(3)
    } catch {
      // The write fails on purpose; what matters is what the mount commits.
    }
  }

  useLayoutEffect(() => {
    committed.push(page)
  })

  return null
}

describe('a setter called while rendering the mount', () => {
  test('commits only the clamped value, not the read it replaced', () => {
    const { readEntry, definition } = setupSync({ page: 9, other: 1 })
    const committed: number[] = []

    render(<MountClampingPager definition={definition} committed={committed} />)

    expect(committed).toEqual([3])
    expect(readEntry()).toEqual({ page: 3, other: 1 })
  })

  test('commits only the last of two sets', () => {
    const { readEntry, definition } = setupSync({ page: 9 })
    const committed: number[] = []

    render(<TwiceSettingPager definition={definition} committed={committed} />)

    expect(committed).toEqual([4])
    expect(readEntry()).toEqual({ page: 4 })
  })

  test('commits the stored value when the write fails', () => {
    const { set, readEntry, definition } = setupSync({ page: 9 })
    const committed: number[] = []

    set.mockImplementationOnce(() => {
      throw new Error('quota exceeded')
    })

    render(<FailingClampPager definition={definition} committed={committed} />)

    expect(committed).toEqual([9])
    expect(readEntry()).toEqual({ page: 9 })
  })
})
