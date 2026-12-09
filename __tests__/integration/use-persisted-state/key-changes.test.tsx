import { definePersistedState, usePersistedState } from '../../../src'
import storage from '../../../src/storages/local-storage'
import React, { Profiler, useEffect, useLayoutEffect, useState } from 'react'
import { renderHook, render, act, screen } from '@testing-library/react'
import type { PersistedStateDefinition, UsePersistedState } from '../../../src/@types/hook'
import { LayoutSetter } from '../../helpers/layout-setter'
import { catchThrown } from '../../helpers/outcomes'
import { createFakeSyncStorage, setupSync } from './fixtures'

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
    expect(JSON.parse(localStorage.getItem('persisted_state_hook:keys') as string)).toEqual({
      alpha: 'ALPHA',
      beta: 'BETA-edited',
    })
  })

  test('keeps the identity of the new key value when a sibling key is written after the change', () => {
    localStorage.setItem(
      'persisted_state_hook:keys',
      JSON.stringify({ alpha: { name: 'ALPHA' }, beta: { name: 'BETA' } }),
    )

    const effectRuns = vi.fn()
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
    const addListener = vi.spyOn(fakeStorage.onChanged, 'addListener')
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

    expect(screen.getByTestId('value').textContent).toBe('2')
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

    expect(screen.getByTestId('value').textContent).toBe('c:3')

    act(() => {
      setter(30)
    })

    expect(readEntry()).toEqual({ a: 1, b: 2, c: 30 })
    expect(screen.getByTestId('value').textContent).toBe('c:30')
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
      JSON.parse((backend === 'silent' ? fake.stored[entryKey] : localStorage.getItem(entryKey)) as string)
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
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const updater = vi.fn((previous: number) => previous + 1)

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
    const initializeA = vi.fn(() => 1)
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

type Item = { n: number }

const LayoutSetterParent = ({
  definition,
  itemKey,
  value,
  onRender,
  onError,
}: {
  definition: PersistedStateDefinition
  itemKey: string
  value: Item
  onRender: (shown: Item) => void
  onError: (error: unknown) => void
}) => {
  const [shown, setValue] = usePersistedState<Item>(definition, itemKey, { n: 0 })

  onRender(shown)

  return <LayoutSetter itemKey={itemKey} atKey="b" setValue={setValue} value={value} onError={onError} />
}

describe('a value set in a layout effect of the commit that changes the key', () => {
  const seed = { a: { n: 1 }, b: { n: 2 } }

  function mountOnAThenChangeToB(
    definition: PersistedStateDefinition,
    value: Item,
  ): { shown: () => Item | undefined; errors: unknown[] } {
    let shown: Item | undefined
    const errors: unknown[] = []
    const parent = (itemKey: string) => (
      <LayoutSetterParent
        definition={definition}
        itemKey={itemKey}
        value={value}
        onRender={rendered => {
          shown = rendered
        }}
        onError={error => errors.push(error)}
      />
    )
    const { rerender } = render(parent('a'))

    rerender(parent('b'))

    return { shown: () => shown, errors }
  }

  test('comes back as a copy decoded from storage, not as the object passed', () => {
    const { readEntry, definition } = setupSync(seed)
    const passed = { n: 102 }
    const { shown, errors } = mountOnAThenChangeToB(definition, passed)

    // The read made as the hook subscribes covers the set made before the subscription, and decodes the stored item.
    expect(shown()).toEqual({ n: 102 })
    expect(shown()).not.toBe(passed)
    expect(errors).toEqual([])
    expect(readEntry()).toEqual({ a: { n: 1 }, b: { n: 102 } })
  })

  test('shows what the key held before the set when the write throws', () => {
    const { set, readEntry, definition } = setupSync(seed)
    const failure = new Error('quota exceeded')

    set.mockImplementationOnce(() => {
      throw failure
    })

    const { shown, errors } = mountOnAThenChangeToB(definition, { n: 102 })

    expect(errors).toEqual([failure])
    expect(shown()).toEqual({ n: 2 })
    expect(readEntry()).toEqual(seed)
  })
})
