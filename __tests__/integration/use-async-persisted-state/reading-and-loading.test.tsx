import { definePersistedState, useAsyncPersistedState } from '../../../src'
import React from 'react'
import { renderHook, act, render, screen, waitFor } from '@testing-library/react'
import type { AsyncStorage } from '../../../src/@types/storage'
import type { AsyncPersistedStateDefinition } from '../../../src/@types/hook'
import { flushPendingWork } from '../../helpers/render-harness'
import { startWrite } from '../../helpers/outcomes'
import { createFakeAsyncStorage, setupAsync } from './fixtures'

describe('reference initial values', () => {
  test('does not re-render endlessly when initialValue is an inline object and a value is already persisted', async () => {
    const { get, definition } = setupAsync({ inlineObject: { count: 1 } })

    // With the defect present the load effect re-runs on every render, so the
    // run is capped by an explicit render budget instead of hanging the runner.
    const renderBudget = 60
    let renders = 0

    const { result } = renderHook(() => {
      renders += 1

      if (renders > renderBudget) {
        throw new Error(`exceeded render budget of ${renderBudget}: infinite render loop`)
      }

      return useAsyncPersistedState(definition, 'inlineObject', { count: 0 })
    })

    await waitFor(() => expect(result.current[0]).toEqual({ count: 1 }))

    expect(get).toHaveBeenCalledTimes(1)
  })
})

// A load that took a stored falsy value for an absent one would show the initial value once it completes.
describe('a stored falsy value', () => {
  test.each<[string, number | boolean, number | boolean]>([
    ['0', 0, 7],
    ['false', false, true],
  ])('%s is shown once the load completes', async (_label, stored, initial) => {
    const { definition } = setupAsync({ flag: stored })
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'flag', initial)[0])

    await flushPendingWork()

    expect(result.current).toBe(stored)
  })
})

describe('mount order', () => {
  test('subscribes before it reads, leaving no interval a write can fall into', async () => {
    const { asyncStorage } = createFakeAsyncStorage()
    const order: string[] = []
    const tracedStorage: AsyncStorage = {
      ...asyncStorage,
      // Declared async, so the kind probe of definePersistedState calls nothing and `order` records the hook alone.
      get: async keys => {
        order.push('read')

        return asyncStorage.get(keys)
      },
      onChanged: {
        ...asyncStorage.onChanged,
        addListener: listener => {
          order.push('addListener')
          asyncStorage.onChanged.addListener(listener)
        },
      },
    }
    const definition = definePersistedState('order', tracedStorage)

    await act(async () => {
      renderHook(() => useAsyncPersistedState(definition, 'foo', 'initial'))
    })

    // Reading first leaves the interval between the read and the subscription:
    // a write landing there is in neither, and is lost. Reading last removes it,
    // because the read covers everything before the subscription began.
    expect(order).toEqual(['addListener', 'read'])
  })
})

describe('pending loads', () => {
  test('does not overwrite a value set before the initial load resolved', async () => {
    // Unreported, so no report check can restore the set value after a load replaced it; only the load's
    // own guard stands.
    const { releaseAndSettle, definition } = setupAsync(
      { foo: 'persisted' },
      { deferredReads: 1, ownChanges: 'unreported' },
    )
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'foo', 'initial'))

    await act(async () => {
      result.current[1]('set by the user')
    })
    // The set's write lands before the load settles, so a load that applied anyway would replace the set value.
    await flushPendingWork()

    await releaseAndSettle()

    expect(result.current[0]).toBe('set by the user')
  })

  test('starts an updater called before the initial load resolved from what storage holds', async () => {
    const { releaseReads, readEntry, definition } = setupAsync({ count: 5 }, { deferredReads: 1 })
    const { result } = renderHook(() => useAsyncPersistedState(definition, 'count', 0))
    const write = startWrite(() => result.current[1](previous => previous + 1))

    expect(result.current[0]).toBe(0)

    await act(async () => {
      releaseReads()
      await write
    })

    expect(result.current[0]).toBe(6)
    expect(readEntry()).toEqual({ count: 6 })
  })
})

const SetOnMount = ({ onMount }: { onMount: (value: number) => unknown }) => {
  // Child effects run before the parent's, so this set lands ahead of the parent's load.
  React.useEffect(() => {
    void onMount(42)
  }, [onMount])

  return null
}

const MountSetterParent = ({ definition }: { definition: AsyncPersistedStateDefinition }) => {
  const [value, setValue] = useAsyncPersistedState<number>(definition, 'k', 0)

  return (
    <>
      <div role="status">{value}</div>
      <SetOnMount onMount={setValue} />
    </>
  )
}

describe('a value set in the commit that starts the load', () => {
  test.each([
    ['an adapter that reports its own writes', 'immediate', false, 3],
    ['an adapter that reports its own writes, under StrictMode', 'immediate', true, 6],
    ['an adapter that does not report its own writes', 'unreported', false, 2],
    ['an adapter that does not report its own writes, under StrictMode', 'unreported', true, 4],
  ] as const)('survives the load (%s)', async (_, ownChanges, reactStrictMode, readsInAll) => {
    const { get, readEntry, holdReads, heldReadCount, releaseAndSettle, definition } = setupAsync(undefined, {
      ownChanges,
    })

    holdReads()
    render(<MountSetterParent definition={definition} />, { reactStrictMode })
    await flushPendingWork()

    // Only the write's own read is out; the load's read waits behind the write. A load that read at once would
    // be held too, so the count would be 2.
    expect(heldReadCount()).toBe(1)

    // Each load reads only after the write ahead of it lands, and reports and StrictMode add reads. Wait for the
    // exact total, then settle the last one.
    await releaseAndSettle()
    await waitFor(() => expect(get).toHaveBeenCalledTimes(readsInAll), { interval: 1 })
    await flushPendingWork()

    expect(readEntry()).toEqual({ k: 42 })
    expect(screen.getByRole('status').textContent).toBe('42')
  })
})

const ShownEntry = ({ definition }: { definition: AsyncPersistedStateDefinition }) => {
  const [value] = useAsyncPersistedState(definition, 'k', 'initial')

  return <div role="status">{value}</div>
}

describe('a hook hidden by Activity', () => {
  test('reads the entry again when it is shown, having missed changes while hidden', async () => {
    const { entryKey, listenerCount, writeExternally, definition } = setupAsync({ k: 'before' })
    const tree = (mode: 'visible' | 'hidden') => (
      <React.Activity mode={mode}>
        <ShownEntry definition={definition} />
      </React.Activity>
    )
    const { rerender } = render(tree('visible'))

    await flushPendingWork()

    expect(screen.getByRole('status', { hidden: true }).textContent).toBe('before')

    rerender(tree('hidden'))

    await flushPendingWork()

    // Hidden, the hook keeps its state but has no subscription, so this change reaches nobody.
    expect(listenerCount()).toBe(0)

    writeExternally({ [entryKey]: JSON.stringify({ k: 'while hidden' }) })

    rerender(tree('visible'))

    await flushPendingWork()

    expect(screen.getByRole('status').textContent).toBe('while hidden')
  })
})

describe('a hook shown again while its earlier load is still in flight', () => {
  test('ignores the earlier load in favour of the one started when it was shown', async () => {
    const { entryKey, get, releaseAndSettle, writeExternally, definition } = setupAsync(
      { k: 'before' },
      { deferredReads: 2 },
    )
    const tree = (mode: 'visible' | 'hidden') => (
      <React.Activity mode={mode}>
        <ShownEntry definition={definition} />
      </React.Activity>
    )
    const { rerender } = render(tree('visible'))

    await flushPendingWork()

    rerender(tree('hidden'))

    await flushPendingWork()

    writeExternally({ [entryKey]: JSON.stringify({ k: 'while hidden' }) })

    rerender(tree('visible'))

    await flushPendingWork()

    // Both loads are held: the first read what storage held before it was hidden, and it settles first.
    expect(get).toHaveBeenCalledTimes(2)

    await releaseAndSettle()

    expect(screen.getByRole('status').textContent).toBe('while hidden')
  })
})

describe('a lazy initial value', () => {
  test('runs once per key visit, not on every render', async () => {
    const { definition } = setupAsync(undefined, { ownChanges: 'unreported' })
    const initialValue = vi.fn(() => 0)
    const hook = renderHook(({ itemKey }) => useAsyncPersistedState(definition, itemKey, initialValue), {
      initialProps: { itemKey: 'a', tick: 0 },
    })

    expect(hook.result.current[0]).toBe(0)

    await flushPendingWork()

    expect(hook.result.current[0]).toBe(0)

    hook.rerender({ itemKey: 'a', tick: 1 })
    hook.rerender({ itemKey: 'a', tick: 2 })

    expect(initialValue).toHaveBeenCalledTimes(1)

    hook.rerender({ itemKey: 'b', tick: 3 })
    hook.rerender({ itemKey: 'b', tick: 4 })

    await flushPendingWork()

    expect(initialValue).toHaveBeenCalledTimes(2)
  })
})
