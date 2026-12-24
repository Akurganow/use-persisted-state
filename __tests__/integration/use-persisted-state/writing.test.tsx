import { clearPersistedState, definePersistedState, usePersistedState } from '../../../src'
import storage from '../../../src/storages/local-storage'
import createStorage from '../../../src/utils/create-web-storage'
import React, { memo, useEffect, useLayoutEffect } from 'react'
import { renderHook, render, act } from '@testing-library/react'
import type { PersistedStateDefinition, UsePersistedState } from '../../../src/@types/hook'
import type { Mock } from 'vitest'
import { setupSync } from './fixtures'
import { countItemSerializations } from '../../helpers/count-item-serializations'
import { renderUnderActivity } from '../../helpers/render-harness'

describe('hook defined correctly', () => {
  const definition = definePersistedState('test', storage)

  test('localstorage called correctly', () => {
    const { result } = renderHook(() => usePersistedState(definition, 'foo', 'bar'))
    const expected = JSON.stringify({ foo: 'baz' })
    const setItem = vi.spyOn(Storage.prototype, 'setItem')

    act(() => {
      result.current[1]('baz')
    })

    expect(setItem).toHaveBeenLastCalledWith('persisted_state_hook:test', expected)
    expect(localStorage.getItem('persisted_state_hook:test')).toEqual(expected)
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

describe('functional updates', () => {
  const definition = definePersistedState('updates', storage)

  test('persists every functional update queued in one batch', () => {
    const { result } = renderHook(() => usePersistedState(definition, 'count', 0))

    act(() => {
      result.current[1](previous => previous + 1)
      result.current[1](previous => previous + 1)
    })

    expect(result.current[0]).toBe(2)
    expect(JSON.parse(localStorage.getItem('persisted_state_hook:updates') as string)).toEqual({ count: 2 })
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
  test('leaves children, effects, the value and the setter as they were', () => {
    const heldValue = 3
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

describe('concurrent writers on one factory', () => {
  test('keeps both keys when two hooks write in the same tick', () => {
    const { readEntry, definition } = setupSync()
    const alpha = renderHook(() => usePersistedState<string>(definition, 'alpha', 'initial'))
    const beta = renderHook(() => usePersistedState<string>(definition, 'beta', 'initial'))

    act(() => {
      alpha.result.current[1]('one')
      beta.result.current[1]('two')
    })

    // The asynchronous path awaits between reading the entry and writing it back, so it keeps both
    // keys only because its writes queue behind each other. Here the read, the merge and the write
    // run with nothing in between, so no queue is needed.
    expect(readEntry()).toEqual({ alpha: 'one', beta: 'two' })
  })
})

/** Hands its latest setter to `held`, so the test can call it while the tree is hidden. */
const SetterHolder = ({
  definition,
  held,
}: {
  definition: PersistedStateDefinition
  held: { setter: UsePersistedState<number>[1] }
}) => {
  const [count, setCount] = usePersistedState<number>(definition, 'a', 0)

  held.setter = setCount

  return <span>{count}</span>
}

describe('an updater given while <Activity> hides the hook', () => {
  // Each row fails if the updater starts from the value its hook holds: storage then holds 2, and the 10 is lost.
  test.each<{ hiding: string; firstMode: 'visible' | 'hidden' }>([
    { hiding: 'after the hook has listened', firstMode: 'visible' },
    { hiding: 'from its mount, before it ever listened', firstMode: 'hidden' },
  ])("starts from another hook's write of the same key, hidden $hiding", async ({ firstMode }) => {
    const { readEntry, definition } = setupSync({ a: 1 })
    const held: { setter: UsePersistedState<number>[1] } = { setter: () => undefined }
    const rerenderIn = renderUnderActivity(() => <SetterHolder definition={definition} held={held} />, firstMode)
    const other = renderHook(() => usePersistedState<number>(definition, 'a', 0))

    // Hides the hook of the row that mounted visible.
    rerenderIn('hidden')

    // For the row hidden from its mount: waits for the first microtask after the render. Until then, a hook that has
    // not listened yet starts an updater from the value it holds.
    await act(async () => undefined)

    act(() => {
      other.result.current[1](10)
      held.setter(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ a: 11 })
  })
})

describe('an updater given to an unmounted hook', () => {
  // The first row fails if the updater starts from the value the hook held, 'ann'. The second fails if the updater
  // takes a stored `null` for an absent item.
  test.each([
    { start: 'its initial value after a clear', item: { name: 'ann' }, isCleared: true, stored: 'from guest' },
    { start: 'a stored null', item: { name: null }, isCleared: false, stored: 'from null' },
  ])('starts from $start', ({ item, isCleared, stored }) => {
    const { readEntry, definition } = setupSync(item)
    const { result, unmount } = renderHook(() => usePersistedState<string | null>(definition, 'name', 'guest'))

    unmount()
    if (isCleared) clearPersistedState(definition)

    result.current[1](previous => `from ${previous}`)

    expect(readEntry()).toEqual({ name: stored })
  })
})

interface CounterProps {
  definition: PersistedStateDefinition
}

interface LayoutEffectCounterProps extends CounterProps {
  before?: (setCount: UsePersistedState<number>[1]) => void
}

const LayoutEffectCounter = ({ definition, before }: LayoutEffectCounterProps) => {
  const [, setCount] = usePersistedState(definition, 'count', 0)

  useLayoutEffect(() => {
    before?.(setCount)
    setCount(count => count + 1)
  }, [before, setCount])

  return null
}

const SetterCounter = ({ setCount }: { setCount: UsePersistedState<number>[1] }) => {
  useEffect(() => {
    setCount(count => count + 1)
  }, [setCount])

  return null
}

// Effects of children run before the provider's own, so its hook does not listen yet when the second child uses it.
const CounterProvider = ({ definition }: CounterProps) => {
  const [, setCount] = usePersistedState(definition, 'count', 0)

  return (
    <>
      <LayoutEffectCounter definition={definition} />
      <SetterCounter setCount={setCount} />
    </>
  )
}

const DateKeeper = ({ definition, onUpdate }: CounterProps & { onUpdate: (held: Date | null) => void }) => {
  const [, setDate] = usePersistedState<Date | null>(definition, 'date', null)
  const [, setCount] = usePersistedState(definition, 'count', 0)

  useLayoutEffect(() => {
    setDate(new Date(0))
    setCount(1)
    setDate(held => {
      onUpdate(held)

      return held
    })
  }, [onUpdate, setCount, setDate])

  return null
}

const TwoHooksSetWhileRendering = ({ definition }: CounterProps) => {
  const [first, setFirst] = usePersistedState(definition, 'count', 0)
  const [second, setSecond] = usePersistedState(definition, 'count', 0)

  if (first < 2) setFirst(count => count + 1)
  if (second < 2) setSecond(count => count + 1)

  return (
    <span>
      {first} {second}
    </span>
  )
}

describe('an updater given before the hook listens', () => {
  // Each row fails if the updater starts from the value its hook read while it rendered, which is 1.
  test.each<{
    start: string
    tree: (definition: PersistedStateDefinition, storageSet: Mock) => React.ReactNode
    stored: number
  }>([
    {
      start: "another hook's write in the same commit",
      tree: definition => (
        <>
          <LayoutEffectCounter definition={definition} />
          <LayoutEffectCounter definition={definition} />
        </>
      ),
      stored: 3,
    },
    {
      start: "a child's write, when a sibling uses the setter of a provider that does not listen yet",
      tree: definition => <CounterProvider definition={definition} />,
      stored: 3,
    },
    {
      start: 'its initial value after a clear',
      tree: definition => (
        <LayoutEffectCounter definition={definition} before={() => clearPersistedState(definition)} />
      ),
      stored: 1,
    },
    {
      start: "another hook's write, after a failed set through the same setter",
      tree: (definition, storageSet) => (
        <>
          <LayoutEffectCounter definition={definition} />
          <LayoutEffectCounter
            definition={definition}
            before={setCount => {
              storageSet.mockImplementationOnce(() => {
                throw new Error('quota')
              })
              expect(() => setCount(100)).toThrow('quota')
            }}
          />
        </>
      ),
      stored: 3,
    },
  ])('starts from $start', ({ tree, stored }) => {
    const { definition, readEntry, set } = setupSync({ count: 1 })

    render(tree(definition, set))

    expect(readEntry()).toEqual({ count: stored })
  })

  // Fails if the write of another key sends the updater to storage, which holds the date as a string.
  test('keeps a date that the hook set, after a write of another key', () => {
    const { definition } = setupSync()
    const onUpdate = vi.fn()

    render(<DateKeeper definition={definition} onUpdate={onUpdate} />)

    expect(onUpdate).toHaveBeenCalledExactlyOnceWith(new Date(0))
  })

  // Fails if an updater given while rendering starts from storage: each hook then starts from 0 on every render, and
  // React throws "Too many re-renders".
  test('lets two hooks of one key set while rendering, on a storage that discards writes', () => {
    const { definition, set } = setupSync()

    set.mockImplementation(() => undefined)

    const { container } = render(<TwoHooksSetWhileRendering definition={definition} />)

    expect(container.textContent).toBe('2 2')
  })
})

describe('hooks that share one entry', () => {
  const definition = definePersistedState('sharedParse', storage)
  const entryKey = 'persisted_state_hook:sharedParse'

  test('parse the entry once, however many hooks read it', () => {
    const before = JSON.stringify({ shared: 'before', sibling: 1 })
    const parse = vi.spyOn(JSON, 'parse')
    const parsesOf = (raw: string): number => parse.mock.calls.filter(([text]) => text === raw).length

    localStorage.setItem(entryKey, before)

    const hooks = Array.from({ length: 5 }, () =>
      renderHook(() => usePersistedState<string>(definition, 'shared', 'initial')),
    )

    expect(parsesOf(before)).toBe(1)

    act(() => {
      hooks[0].result.current[1]('after')
    })

    const after = localStorage.getItem(entryKey) as string

    // The write parses the entry it merges into afresh, so it never hands storage an object a hook holds.
    expect(parsesOf(before)).toBe(2)
    expect(parsesOf(after)).toBe(1)
    expect(hooks.map(hook => hook.result.current[0])).toEqual(Array(5).fill('after'))
  })

  test('serialize an item once on mount and once per change, however many hooks hold its key', () => {
    const serializeDefinition = definePersistedState('sharedSerialize', storage)
    const serializeEntryKey = 'persisted_state_hook:sharedSerialize'

    localStorage.setItem(serializeEntryKey, JSON.stringify({ shared: { marker: 'item', count: 1 } }))

    const stringify = vi.spyOn(JSON, 'stringify')
    const hooks = Array.from({ length: 3 }, () =>
      renderHook(() => usePersistedState(serializeDefinition, 'shared', { marker: 'item', count: 0 })),
    )

    expect(countItemSerializations(stringify)).toBe(1)

    stringify.mockClear()

    act(() => {
      hooks[0].result.current[1]({ marker: 'item', count: 2 })
    })

    expect(countItemSerializations(stringify)).toBe(1)
    expect(hooks.map(hook => hook.result.current[0])).toEqual(Array(3).fill({ marker: 'item', count: 2 }))
  })

  test('keep a value a hook mutates in place out of the entry a sibling writes', () => {
    const leakDefinition = definePersistedState('sharedLeak', storage)
    const leakEntryKey = 'persisted_state_hook:sharedLeak'

    localStorage.setItem(leakEntryKey, JSON.stringify({ a: { n: 1 }, b: 1 }))

    const a = renderHook(() => usePersistedState(leakDefinition, 'a', { n: 0 }))
    const b = renderHook(() => usePersistedState(leakDefinition, 'b', 0))

    a.result.current[0].n = 99

    act(() => {
      b.result.current[1](2)
    })

    expect(JSON.parse(localStorage.getItem(leakEntryKey) as string)).toEqual({ a: { n: 1 }, b: 2 })
  })

  test('hand every hook of one key the same object read from storage', () => {
    const identityDefinition = definePersistedState('sharedIdentity', storage)

    localStorage.setItem('persisted_state_hook:sharedIdentity', JSON.stringify({ shared: { count: 1 } }))

    const first = renderHook(() => usePersistedState(identityDefinition, 'shared', { count: 0 }))
    const second = renderHook(() => usePersistedState(identityDefinition, 'shared', { count: 0 }))

    expect(second.result.current[0]).toBe(first.result.current[0])
  })
})
