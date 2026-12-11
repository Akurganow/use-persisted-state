import { useAsyncPersistedState } from '../../../src'
import React, { Suspense, startTransition, useLayoutEffect } from 'react'
import { renderHook, act, render, screen, waitFor } from '@testing-library/react'
import type { AsyncPersistedStateDefinition } from '../../../src/@types/hook'
import { LayoutSetter } from '../../helpers/layout-setter'
import { STRICT_MODES, type SuspenseGate, createSuspenseGate, flushPendingWork } from '../../helpers/render-harness'
import { type DeferredResolve, setupAsync, visit } from './fixtures'

/** Reads `itemKey` and, for `second`, suspends on the gate until it settles. */
const KeyedState = ({
  definition,
  gate,
  itemKey,
  initialValue,
}: {
  definition: AsyncPersistedStateDefinition
  gate: SuspenseGate
  itemKey: string
  initialValue: string
}) => {
  const [value] = useAsyncPersistedState(definition, itemKey, initialValue)

  if (itemKey === 'second' && !gate.isSettled) throw gate.promise

  return <div role="status">{`${itemKey}:${value}`}</div>
}

describe('changing key', () => {
  test('keeps the committed key initial value while a new key render is suspended', async () => {
    const { asyncStorage, entryKey, releaseAndSettle, definition } = setupAsync(
      { unrelated: 'persisted' },
      { deferredReads: 1 },
    )
    let releaseSecondRender: DeferredResolve = () => undefined
    const secondRenderGate = createSuspenseGate(
      new Promise<void>(resolve => {
        releaseSecondRender = resolve
      }),
    )
    const { rerender } = render(
      <Suspense fallback="loading">
        <KeyedState definition={definition} gate={secondRenderGate} itemKey="first" initialValue="initial-first" />
      </Suspense>,
    )

    expect(screen.getByRole('status').textContent).toBe('first:initial-first')

    act(() => {
      startTransition(() => {
        rerender(
          <Suspense fallback="loading">
            <KeyedState
              definition={definition}
              gate={secondRenderGate}
              itemKey="second"
              initialValue="initial-second"
            />
          </Suspense>,
        )
      })
    })

    expect(screen.getByRole('status').textContent).toBe('first:initial-first')

    try {
      await releaseAndSettle()

      expect(screen.getByRole('status').textContent).toBe('first:initial-first')

      await act(async () => {
        await asyncStorage.remove(entryKey)
      })
      await flushPendingWork()

      expect(screen.getByRole('status').textContent).toBe('first:initial-first')
    } finally {
      await act(async () => {
        releaseSecondRender()
      })
    }
  })

  test('ignores a load left in flight by the previous key', async () => {
    const { get, heldRead, releaseAllBut, definition } = setupAsync(
      { first: 'value-first', second: 'value-second' },
      { deferredReads: 2 },
    )
    const { result, rerender } = renderHook(({ itemKey }) => useAsyncPersistedState(definition, itemKey, 'initial'), {
      initialProps: { itemKey: 'first' },
    })

    // A load reads behind the definition's queued writes, so its `get` starts a microtask after the effect.
    await flushPendingWork()

    await visit({ rerender }, 'second')

    expect(get).toHaveBeenCalledTimes(2)

    // The abandoned key's read settles last, so a stale load that applied would be the final value.
    const staleRead = heldRead(0)

    releaseAllBut(staleRead)
    await flushPendingWork()

    expect(result.current[0]).toBe('value-second')

    staleRead.release()
    await flushPendingWork()

    expect(result.current[0]).toBe('value-second')
  })

  test('uses the new key initial value when no value is persisted', async () => {
    const { definition } = setupAsync({ first: 'persisted-first' })
    const { result, rerender } = renderHook(
      ({ itemKey, initialValue }) => useAsyncPersistedState(definition, itemKey, initialValue),
      {
        initialProps: { itemKey: 'first', initialValue: 'initial-first' },
      },
    )

    await waitFor(() => expect(result.current[0]).toBe('persisted-first'))

    rerender({ itemKey: 'second', initialValue: 'initial-second' })
    // The first render after the key change already shows the initial value, so a wait would pass before the
    // load of `second` runs. Flush instead, then assert.
    await flushPendingWork()

    expect(result.current[0]).toBe('initial-second')
  })
})

/** Records what a layout effect sees on each commit, so a render with a stale value shows up. */
const LayoutRecorder = ({ itemKey, value, shown }: { itemKey: string; value: number; shown: string[] }) => {
  useLayoutEffect(() => {
    shown.push(`${itemKey}=${value}`)
  }, [itemKey, value, shown])

  return null
}

const ShownRecorder = ({
  definition,
  itemKey,
  shown,
}: {
  definition: AsyncPersistedStateDefinition
  itemKey: string
  shown: string[]
}) => {
  const [value] = useAsyncPersistedState<number>(definition, itemKey, 0)

  return <LayoutRecorder itemKey={itemKey} value={value} shown={shown} />
}

describe('a key change before the new key has loaded', () => {
  test.each(STRICT_MODES)(
    'shows and updates the new key from its own initial value (%s)',
    async (_, reactStrictMode) => {
      // Holds back every load: StrictMode runs the mount load twice, and the key change adds one more.
      const loads = reactStrictMode ? 3 : 2
      const { get, releaseAndSettle, readEntry, definition } = setupAsync({ a: 10 }, { deferredReads: loads })
      const { result, rerender } = renderHook(({ itemKey }) => useAsyncPersistedState<number>(definition, itemKey, 0), {
        initialProps: { itemKey: 'a' },
        reactStrictMode,
      })

      await flushPendingWork()
      await releaseAndSettle()

      expect(result.current[0]).toBe(10)

      rerender({ itemKey: 'b' })

      // Nothing is known about `b` yet except its initial value.
      expect(result.current[0]).toBe(0)

      await flushPendingWork()

      expect(get).toHaveBeenCalledTimes(loads)

      // The load for `b` is held back while the updater runs.
      await act(async () => {
        await result.current[1](previous => previous + 1)
      })

      expect(result.current[0]).toBe(1)
      expect(readEntry()).toEqual({ a: 10, b: 1 })

      await releaseAndSettle()

      expect(result.current[0]).toBe(1)
    },
  )

  test('falls back to the new key initial value when its load fails', async () => {
    const { get, definition } = setupAsync({ a: 10 })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result, rerender } = renderHook(({ itemKey }) => useAsyncPersistedState<number>(definition, itemKey, 0), {
      initialProps: { itemKey: 'a' },
    })

    await flushPendingWork()

    expect(result.current[0]).toBe(10)

    get.mockRejectedValueOnce(new Error('storage unavailable'))
    await visit({ rerender }, 'b')

    expect(consoleError).toHaveBeenCalledWith(expect.any(String), expect.any(Error))
    expect(result.current[0]).toBe(0)
  })

  test('keeps a setter returned for the previous key from changing what the new key shows', async () => {
    // Unreported, so no report of the write can put the right value back afterwards and hide the defect.
    const { readEntry, definition } = setupAsync({ a: 10, b: 20 }, { ownChanges: 'unreported' })
    const rendered: number[] = []
    const { result, rerender } = renderHook(
      ({ itemKey }) => {
        const state = useAsyncPersistedState<number>(definition, itemKey, 0)

        rendered.push(state[0])

        return state
      },
      { initialProps: { itemKey: 'a' } },
    )

    await flushPendingWork()

    const setPreviousKey = result.current[1]

    await visit({ rerender }, 'b')

    expect(result.current[0]).toBe(20)

    rendered.length = 0

    await act(async () => {
      await setPreviousKey(11)
    })

    // The setter still writes the key it was handed out for; `b` is what this hook shows now, and it
    // does not even flash another value on the way.
    expect(readEntry()).toEqual({ a: 11, b: 20 })
    expect(result.current[0]).toBe(20)
    expect(rendered.filter(value => value !== 20)).toEqual([])
  })

  test('shows the new key initial value from the first render with that key', async () => {
    const { holdReads, releaseAndSettle, definition } = setupAsync({ a: 1, b: 2 }, { ownChanges: 'unreported' })
    const shown: string[] = []
    const { rerender } = render(<ShownRecorder definition={definition} shown={shown} itemKey="a" />)

    await flushPendingWork()

    holdReads()
    rerender(<ShownRecorder definition={definition} shown={shown} itemKey="b" />)

    await flushPendingWork()

    expect(shown).toEqual(['a=0', 'a=1', 'b=0'])

    await releaseAndSettle()

    expect(shown).toEqual(['a=0', 'a=1', 'b=0', 'b=2'])
  })
})

describe('a setter kept while the key changes and changes back', () => {
  const mountRoundTripHook = (item?: object, initialValue = 0) => {
    const fixture = setupAsync(item, { ownChanges: 'unreported' })
    const hook = renderHook(
      ({ itemKey }) => useAsyncPersistedState<number>(fixture.definition, itemKey, initialValue),
      {
        initialProps: { itemKey: 'a' },
      },
    )

    return { ...fixture, hook }
  }

  test('still derives from and shows its key', async () => {
    const { hook, readEntry } = mountRoundTripHook({ a: 10 })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    await visit(hook, 'b')

    await visit(hook, 'a')

    await act(async () => {
      await hook.result.current[1](15)
    })

    await act(async () => {
      await keptSetter(previous => previous + 1)
    })

    // The kept setter is from the first visit of `a`; it must start from the 15 set since.
    expect(readEntry()).toEqual({ a: 16 })
    expect(hook.result.current[0]).toBe(16)
  })

  test('derives from what storage holds for a key the hook has not committed', async () => {
    const { hook, entryKey, stored, readEntry } = mountRoundTripHook({ a: 10 })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await act(async () => {
      await hook.result.current[1](20)
    })

    // Another writer moves `a` while `b` is shown; fails if the setter starts from its record's 10.
    stored[entryKey] = JSON.stringify({ a: 30, b: 20 })

    await act(async () => {
      await keptSetter(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ a: 31, b: 20 })
    expect(hook.result.current[0]).toBe(20)
  })

  test('falls back to the initial value given with its own key once storage no longer holds it', async () => {
    // Deriving from the earlier visit's memory, which last held 5, would store a: 6.
    const { hook, entryKey, stored, readEntry } = mountRoundTripHook(undefined, 100)

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    await act(async () => {
      await keptSetter(5)
    })

    await visit(hook, 'b')

    stored[entryKey] = JSON.stringify({})

    await act(async () => {
      await keptSetter(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ a: 101 })
  })

  test('falls back to the initial value given with its own key, not the one given with the key the hook shows', async () => {
    // Fails if the setter falls back to the initial value the hook is given now: it stores a: 201. `mountRoundTripHook`
    // gives one initial value to every key, so this test renders its own hook.
    const { readEntry, definition } = setupAsync(undefined, { ownChanges: 'unreported' })
    const hook = renderHook(
      ({ itemKey, initialValue }) => useAsyncPersistedState<number>(definition, itemKey, initialValue),
      { initialProps: { itemKey: 'a', initialValue: 100 } },
    )

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b', initialValue: 200 })
    await flushPendingWork()

    await act(async () => {
      await keptSetter(previous => previous + 1)
    })

    expect(readEntry()).toEqual({ a: 101 })
  })

  test('rejects for an entry it cannot read before calling the updater, leaving the entry', async () => {
    const { hook, entryKey, stored } = mountRoundTripHook({ a: 1 })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    await visit(hook, 'b')

    stored[entryKey] = 'not json'

    const updater = vi.fn((previous: number) => previous + 1)

    await act(async () => {
      await expect(keptSetter(updater)).rejects.toBeInstanceOf(Error)
    })

    expect(updater).not.toHaveBeenCalled()
    expect(stored[entryKey]).toBe('not json')
  })

  test('lands after the writes queued before it, so neither loses the other', async () => {
    const { hook, readEntry } = mountRoundTripHook({ a: 10 })

    await flushPendingWork()

    const keptSetter = hook.result.current[1]

    hook.rerender({ itemKey: 'b' })

    await act(async () => {
      await hook.result.current[1](20)
    })

    const setterForB = hook.result.current[1]

    // Both start before either reads the entry; only the queue keeps the second read after the first write.
    await act(async () => {
      const writeForB = setterForB(40)

      await keptSetter(previous => previous + 1)
      await writeForB
    })

    expect(readEntry()).toEqual({ a: 11, b: 40 })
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
  definition: AsyncPersistedStateDefinition
  itemKey: string
  value: Item
  onRender: (shown: Item) => void
  onError: (error: unknown) => void
}) => {
  const [shown, setValue] = useAsyncPersistedState<Item>(definition, itemKey, { n: 0 })

  onRender(shown)

  return <LayoutSetter itemKey={itemKey} atKey="b" setValue={setValue} value={value} onError={onError} />
}

describe('a value set in a layout effect of the commit that changes the key', () => {
  test('comes back from the load as a copy decoded from storage, not as the object passed', async () => {
    // Silent, so no report of the write reaches the hook and the load alone brings the stored copy.
    const { readEntry, definition } = setupAsync({ a: { n: 1 }, b: { n: 2 } }, { ownChanges: 'unreported' })
    const passed = { n: 102 }
    let shown: Item | undefined
    const errors: unknown[] = []
    const parent = (itemKey: string) => (
      <LayoutSetterParent
        definition={definition}
        itemKey={itemKey}
        value={passed}
        onRender={rendered => {
          shown = rendered
        }}
        onError={error => errors.push(error)}
      />
    )
    const { rerender } = render(parent('a'))

    await flushPendingWork()
    rerender(parent('b'))

    // Until the load of `b` reads behind the write, the object passed is on screen.
    expect(shown).toBe(passed)

    await waitFor(() => {
      expect(shown).toEqual({ n: 102 })
      expect(shown).not.toBe(passed)
    })
    expect(errors).toEqual([])
    expect(readEntry()).toEqual({ a: { n: 1 }, b: { n: 102 } })
  })
})
