import React, { Profiler, Suspense, memo, startTransition, useEffect, useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'

import createPersistedState from '../src'
import storage from '../src/storages/local-storage'
import type { UsePersistedState } from '../src/@types/hook'
import { STRICT_MODES, Suspender, createSuspenseGate } from './helpers/render-harness'

const entryKey = 'persisted_state_hook:component-tree'
const [usePersistedState] = createPersistedState('component-tree', storage)

type CountSetter = UsePersistedState<number>[1]

const Reader = ({ itemKey }: { itemKey: string }) => {
  const [count] = usePersistedState(itemKey, 0)

  return <span data-testid="reader">{count}</span>
}

// `WriteButton` has to keep the setter as the whole of its props for the memo check below, so it reports its
// commits here, reset in `beforeEach`, rather than through a prop that `MemoParent` would only pass along.
let writeButtonCommits = 0
const WriteButton = memo(({ onWrite }: { onWrite: CountSetter }) => (
  <Profiler
    id="child"
    onRender={() => {
      writeButtonCommits += 1
    }}
  >
    <button type="button" data-testid="writer" onClick={() => onWrite(previous => previous + 1)}>
      write
    </button>
  </Profiler>
))
const MemoParent = () => {
  const [count, setCount] = usePersistedState('memo', 0)
  const [unrelated, setUnrelated] = useState(0)

  return (
    <>
      <span data-testid="value">{count}</span>
      <button type="button" data-testid="unrelated" onClick={() => setUnrelated(unrelated + 1)}>
        {unrelated}
      </button>
      <WriteButton onWrite={setCount} />
    </>
  )
}
const ButtonWriter = () => {
  const [, setCount] = usePersistedState('shared', 0)

  return (
    <button type="button" data-testid="writer" onClick={() => setCount(previous => previous + 1)}>
      write
    </button>
  )
}
const ValueConsumer = ({ itemKey }: { itemKey: string }) => {
  const [value] = usePersistedState(itemKey, 'initial')

  return <span data-testid="value">{value}</span>
}
const TickParent = () => {
  const [tick, setTick] = useState(0)

  return (
    <>
      <button type="button" data-testid="tick" onClick={() => setTick(tick + 1)}>
        {tick}
      </button>
      <ValueConsumer itemKey="reads" />
    </>
  )
}
const KeyedButton = ({ itemKey }: { itemKey: string }) => {
  const [count, setCount] = usePersistedState(itemKey, 0)

  return (
    <button type="button" data-testid="value" onClick={() => setCount(previous => previous + 1)}>
      {count}
    </button>
  )
}
const KeySwapParent = () => {
  const [itemKey, setItemKey] = useState('alpha')

  return (
    <>
      <button type="button" data-testid="swap" onClick={() => setItemKey('beta')}>
        swap
      </button>
      <KeyedButton itemKey={itemKey} />
    </>
  )
}

/**
 * These mount one tree per test on purpose. Two `render` calls produce two React
 * roots that only share `document.body`, so anything they appear to agree on was
 * carried by a storage event rather than by React, and a break in the tree would
 * not show.
 */
describe('a tree holding the hook', () => {
  beforeEach(() => {
    localStorage.clear()
    writeButtonCommits = 0
  })

  test('leaves a memoized child alone when the setter is the prop it receives', () => {
    render(<MemoParent />)

    expect(writeButtonCommits).toBe(1)

    fireEvent.click(screen.getByTestId('unrelated'))
    fireEvent.click(screen.getByTestId('writer'))

    expect(screen.getByTestId('value')).toHaveTextContent('1')
    expect(screen.getByTestId('unrelated')).toHaveTextContent('1')

    // The setter is the whole of the child's props, so a new identity of it costs
    // a render of a subtree that displays none of the state that changed.
    expect(writeButtonCommits).toBe(1)
  })

  test('shows one consumer the value its sibling wrote', () => {
    render(
      <>
        <ButtonWriter />
        <Reader itemKey="shared" />
      </>,
    )

    expect(screen.getByTestId('reader')).toHaveTextContent('0')

    fireEvent.click(screen.getByTestId('writer'))

    expect(screen.getByTestId('reader')).toHaveTextContent('1')
  })

  test('does not read the storage again when the tree re-renders around it', () => {
    const getItem = localStorage.getItem as jest.Mock

    render(<TickParent />)

    const readsAfterMount = getItem.mock.calls.length

    // The counter has to be shown moving at least once, or the assertion at the
    // end is satisfied by a metric that never records anything.
    expect(readsAfterMount).toBeGreaterThan(0)

    fireEvent.click(screen.getByTestId('tick'))
    fireEvent.click(screen.getByTestId('tick'))

    expect(screen.getByTestId('tick')).toHaveTextContent('2')
    expect(getItem.mock.calls.length).toBe(readsAfterMount)
  })

  /**
   * StrictMode is reached through `render`'s own option rather than a
   * `StrictMode` wrapper element. A wrapper double-invokes the render but not the
   * effects, so a subscription test written that way passes whether or not the
   * hook unsubscribes.
   */
  describe('under StrictMode', () => {
    test('re-reads a changed key intact, though the render that does it runs twice', () => {
      localStorage.setItem(entryKey, JSON.stringify({ alpha: 5, beta: 50 }))

      render(<KeySwapParent />, { reactStrictMode: true })

      expect(screen.getByTestId('value')).toHaveTextContent('5')

      fireEvent.click(screen.getByTestId('value'))

      expect(screen.getByTestId('value')).toHaveTextContent('6')

      // StrictMode renders the key change twice. This checks the value shown after
      // the key change and after the next write to `beta`, and what that write
      // stores. React 18 also throws the first pass away with its state updates,
      // which is where a key change recorded during render used to show the previous
      // key's value; that part is verified only on a React 18 run.
      fireEvent.click(screen.getByTestId('swap'))

      expect(screen.getByTestId('value')).toHaveTextContent('50')

      fireEvent.click(screen.getByTestId('value'))

      expect(screen.getByTestId('value')).toHaveTextContent('51')
      expect(JSON.parse(localStorage.__STORE__[entryKey])).toEqual({ alpha: 6, beta: 51 })
    })

    test('leaves one subscription behind, not the one the discarded mount made', () => {
      const addListener = jest.spyOn(storage.onChanged, 'addListener')

      const { unmount } = render(<ValueConsumer itemKey="subscription" />, { reactStrictMode: true })
      const registered = addListener.mock.calls.map(([listener]) => listener)
      const stillRegistered = () => registered.filter(listener => storage.onChanged.hasListener(listener))

      // Without the second mount a hook that never unsubscribes leaves exactly one
      // listener too, so the count below would hold for the wrong reason.
      expect(registered).toHaveLength(2)
      expect(stillRegistered()).toHaveLength(1)

      unmount()

      expect(stillRegistered()).toHaveLength(0)
    })
  })
})

/**
 * A transition that suspends keeps the committed tree on screen and throws away
 * the render it was preparing. Whatever that render recorded outside React state
 * survives it, describing a key that never committed.
 *
 * Mounts `Consumer` on `alpha` and starts a transition to `beta` that `gate`
 * holds back until it settles.
 */
async function holdBackKeyChange(
  Consumer: (props: { itemKey: string }) => React.ReactNode,
  gate: Promise<unknown>,
): Promise<void> {
  const suspenseGate = createSuspenseGate(gate)
  let setItemKey: (itemKey: string) => void = () => undefined
  // Counts the renders that reach the suspender; each suspends, as the gate has not settled by then.
  let suspendedRenders = 0
  const CountedSuspender = () => {
    suspendedRenders += 1

    return <Suspender gate={suspenseGate} />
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

  await act(async () => {
    startTransition(() => setItemKey('beta'))
  })

  // The transition has to have rendered `beta` and been held back, or nothing
  // after this is about a render React discarded.
  expect(suspendedRenders).toBeGreaterThan(0)
  expect(screen.queryByTestId('fallback')).toBeNull()
}

describe('a key change in a render React discards', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  test('leaves the committed key to derive and write from its own value', async () => {
    localStorage.setItem(entryKey, JSON.stringify({ alpha: 5, beta: 50 }))

    await holdBackKeyChange(KeyedButton, new Promise<never>(() => undefined))

    expect(screen.getByTestId('value')).toHaveTextContent('5')

    fireEvent.click(screen.getByTestId('value'))

    expect(screen.getByTestId('value')).toHaveTextContent('6')
    expect(JSON.parse(localStorage.__STORE__[entryKey])).toEqual({ alpha: 6, beta: 50 })
  })

  test('reads the new key once the transition it was held back by commits', async () => {
    localStorage.setItem(entryKey, JSON.stringify({ alpha: 5, beta: 50 }))

    let settle: () => void = () => undefined
    const settles = new Promise<void>(resolve => {
      settle = resolve
    })

    await holdBackKeyChange(({ itemKey }) => {
      const [count] = usePersistedState(itemKey, 0)

      return <span data-testid="value">{count}</span>
    }, settles)

    expect(screen.getByTestId('value')).toHaveTextContent('5')

    // The retry starts again from the committed tree, so it must find the key
    // change still pending, not marked as handled by the render it replaces.
    await act(async () => {
      settle()
    })

    expect(screen.getByTestId('value')).toHaveTextContent('50')
  })
})

const MountEffectWriter = () => {
  const [, setCount] = usePersistedState('gap', 0)

  useEffect(() => {
    setCount(5)
  }, [setCount])

  return null
}
const OtherTab = () => {
  useEffect(() => {
    const newValue = JSON.stringify({ gap: 7 })

    localStorage.setItem(entryKey, newValue)
    globalThis.dispatchEvent(new StorageEvent('storage', { key: entryKey, oldValue: null, newValue }))
  }, [])

  return null
}
const Remover = () => {
  useEffect(() => {
    storage.remove(entryKey)
  }, [])

  return null
}
const SettingsRecorder = ({
  initialValue,
  onSettingsSeen,
}: {
  initialValue: unknown
  onSettingsSeen: (settings: unknown) => void
}) => {
  const [settings] = usePersistedState('settings', initialValue)

  useEffect(() => {
    onSettingsSeen(settings)
  }, [settings, onSettingsSeen])

  return null
}
const ThemeConsumer = ({ onSettingsSeen }: { onSettingsSeen: (settings: { theme: string }) => void }) => {
  const [settings] = usePersistedState('settings', { theme: 'light' })

  useEffect(() => {
    onSettingsSeen(settings)
  }, [settings, onSettingsSeen])

  return <span data-testid="theme">{settings.theme}</span>
}

/**
 * A component's passive effects run before its later siblings subscribe, so a
 * write made from one lands while those siblings have read the storage during
 * render but are not listening yet. React's guidance for a subscription made in
 * an effect is to check the store again as it subscribes; these cases fail when
 * that check is missing.
 */
describe('a change landing between a render and its subscription', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  test.each(STRICT_MODES)('shows a value a sibling wrote from its mount effect (%s)', (_, reactStrictMode) => {
    render(
      <>
        <MountEffectWriter />
        <Reader itemKey="gap" />
      </>,
      { reactStrictMode },
    )

    expect(JSON.parse(localStorage.__STORE__[entryKey])).toEqual({ gap: 5 })
    expect(screen.getByTestId('reader')).toHaveTextContent('5')
  })

  test('shows a value another tab wrote before it subscribed', () => {
    render(
      <>
        <OtherTab />
        <Reader itemKey="gap" />
      </>,
    )

    expect(screen.getByTestId('reader')).toHaveTextContent('7')
  })

  test('resets to the initial value when the entry was removed before it subscribed', () => {
    localStorage.setItem(entryKey, JSON.stringify({ gap: 3 }))

    render(
      <>
        <Remover />
        <Reader itemKey="gap" />
      </>,
    )

    expect(localStorage.__STORE__[entryKey]).toBeUndefined()
    expect(screen.getByTestId('reader')).toHaveTextContent('0')
  })

  test.each(STRICT_MODES)('keeps its initial value when the entry was absent all along (%s)', (_, reactStrictMode) => {
    // Functional, as the existing removal cases pass it: each call makes a new object.
    const initialValue = jest.fn(() => ({ theme: 'light' }))
    const seenByEffect: unknown[] = []
    const onSettingsSeen = (settings: unknown): void => {
      seenByEffect.push(settings)
    }

    render(<SettingsRecorder initialValue={initialValue} onSettingsSeen={onSettingsSeen} />, { reactStrictMode })

    expect(seenByEffect[0]).toEqual({ theme: 'light' })
    // Absence at subscription proves nothing was removed. Resetting anyway
    // would call the functional initial value again for a new, equal object.
    expect(new Set(seenByEffect).size).toBe(1)
  })

  test.each(STRICT_MODES)(
    'keeps the value it rendered when nothing changed before it subscribed (%s)',
    (_, reactStrictMode) => {
      localStorage.setItem(entryKey, JSON.stringify({ settings: { theme: 'dark' } }))

      const seenByEffect: { theme: string }[] = []
      const onSettingsSeen = (settings: { theme: string }): void => {
        seenByEffect.push(settings)
      }

      render(<ThemeConsumer onSettingsSeen={onSettingsSeen} />, { reactStrictMode })

      expect(screen.getByTestId('theme')).toHaveTextContent('dark')
      // StrictMode runs the effect a second time on purpose, for the same value.
      // Checking the storage as it subscribes must not hand back a new object
      // decoded from an unchanged entry, which would run the effect again.
      expect(new Set(seenByEffect).size).toBe(1)
    },
  )
})
