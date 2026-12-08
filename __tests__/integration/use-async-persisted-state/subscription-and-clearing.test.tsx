import { clearPersistedState, useAsyncPersistedState } from '../../../src'
import React from 'react'
import { renderHook, act, render, screen } from '@testing-library/react'
import type { AsyncPersistedStateDefinition } from '../../../src/@types/hook'
import { STRICT_MODES, flushPendingWork } from '../../helpers/render-harness'
import { startWrite } from '../../helpers/outcomes'
import { setupAsync, visit } from './fixtures'

const ShownNumber = ({ definition }: { definition: AsyncPersistedStateDefinition }) => {
  const [value] = useAsyncPersistedState<number>(definition, 'k', 0)

  return <div role="status">{String(value)}</div>
}

describe('clearing', () => {
  test('is not undone by a write already on its way to storage', async () => {
    const { entryKey, stored, definition } = setupAsync()
    const { result } = renderHook(() => useAsyncPersistedState<string>(definition, 'draft', 'initial'))

    await act(async () => {
      // Requested while a write is still in flight, which is what the button doing it competes
      // with in practice. Outside the chain the removal runs first and the write lands after it,
      // putting back what was asked to be gone - and "clear this data" is the one request that
      // must not half happen.
      const write = result.current[1]('typed just before')
      const cleared = clearPersistedState(definition)

      await Promise.all([write, cleared])
    })

    expect(stored[entryKey]).toBeUndefined()
  })
})

describe('subscription lifecycle', () => {
  test.each(STRICT_MODES)(
    'holds one listener per hook and removes it on key change and unmount (%s)',
    async (_, reactStrictMode) => {
      const { entryKey, listenerCount, writeExternally, definition } = setupAsync()
      const { result, rerender, unmount } = renderHook(
        ({ itemKey }) => useAsyncPersistedState<string>(definition, itemKey, 'initial'),
        {
          initialProps: { itemKey: 'first' },
          reactStrictMode,
        },
      )

      await flushPendingWork()

      expect(listenerCount()).toBe(1)

      await visit({ rerender }, 'second')

      expect(listenerCount()).toBe(1)

      // The listener that is left is the one for the new key.
      await act(async () => {
        writeExternally({ [entryKey]: JSON.stringify({ first: 'one', second: 'two' }) })
      })

      expect(result.current[0]).toBe('two')

      unmount()

      expect(listenerCount()).toBe(0)
    },
  )
})

describe('a report still being checked when its visit ends', () => {
  test('does not apply after <Activity> hides the hook and shows it again', async () => {
    // A check keeps the run it started in; the record's run at settle time would be the new, open one.
    const { entryKey, heldRead, holdReads, heldReadCount, releaseAllBut, writeExternally, definition } = setupAsync(
      { k: 1 },
      { ownChanges: 'unreported' },
    )
    const tree = (mode: 'visible' | 'hidden') => (
      <React.Activity mode={mode}>
        <ShownNumber definition={definition} />
      </React.Activity>
    )
    const { rerender } = render(tree('visible'))

    await flushPendingWork()

    holdReads()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ k: 2 }) })
    })

    await flushPendingWork()

    expect(heldReadCount()).toBe(1)

    const checkBeforeHide = heldRead(0)

    rerender(tree('hidden'))

    await flushPendingWork()

    // Hidden, the hook has no subscription, so this change reaches it only through the load on showing.
    writeExternally({ [entryKey]: JSON.stringify({ k: 3 }) })

    rerender(tree('visible'))

    await flushPendingWork()

    await act(async () => {
      releaseAllBut(checkBeforeHide)
    })

    expect(screen.getByRole('status').textContent).toBe('3')

    await act(async () => {
      checkBeforeHide.release()
    })

    expect(screen.getByRole('status').textContent).toBe('3')
  })
})

describe('a report checked while an updater waits for storage', () => {
  test.each([
    [
      'applies if the updater throws',
      (): number => {
        throw new Error('updater failed')
      },
      20,
      expect.any(Error),
    ],
    ['gives way to the value the updater takes', (previous: number) => previous + 1, 21, undefined],
  ])('%s', async (_, updater, expected, outcome) => {
    const { entryKey, heldReadCount, holdReads, readEntry, releaseReads, writeExternally, definition } = setupAsync(
      { a: 10 },
      { ownChanges: 'unreported' },
    )

    holdReads()

    const hook = renderHook(() => useAsyncPersistedState<number>(definition, 'a', 0))

    await flushPendingWork()

    act(() => {
      writeExternally({ [entryKey]: JSON.stringify({ a: 20 }) })
    })

    await flushPendingWork()

    const settled = startWrite(() => hook.result.current[1](updater)).catch((err: unknown) => err)

    await flushPendingWork()

    // Held: the load, the report check and the updater's read; released together below.
    expect(heldReadCount()).toBe(3)

    await act(async () => {
      releaseReads()
      await settled
    })

    expect(await settled).toEqual(outcome)
    expect(readEntry()).toEqual({ a: expected })
    expect(hook.result.current[0]).toBe(expected)
  })
})

describe('a removal another writer makes', () => {
  test('resets the hook to the initial value it is given now, not the one its key started with', async () => {
    const { entryKey, remove, definition } = setupAsync({ k: 'stored' })
    const { result, rerender } = renderHook(
      ({ initialValue }) => useAsyncPersistedState(definition, 'k', initialValue),
      {
        initialProps: { initialValue: 'first' },
      },
    )

    await flushPendingWork()

    expect(result.current[0]).toBe('stored')

    rerender({ initialValue: 'second' })

    await act(async () => {
      await remove(entryKey)
    })

    expect(result.current[0]).toBe('second')
  })
})
