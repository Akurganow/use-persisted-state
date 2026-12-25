/** What both hooks promise, on a storage that reports its own writes and on one that does not. */
import React, { Activity, StrictMode, useEffect, useLayoutEffect } from 'react'
import { act, render, renderHook, screen } from '@testing-library/react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { clearPersistedState } from '../../src'
import { errorOf, STORAGES, type Subject, settle, setupKind, useSubject } from '../helpers/storage-backend'

const increment = (value: number): number => value + 1

async function mount(subject: Subject, firstKey = 'a', initialValue: unknown = 0) {
  const { result, rerender, unmount } = renderHook(
    (props: { name: string; subject: Subject }) => useSubject<unknown>(props.subject, props.name, initialValue),
    { initialProps: { name: firstKey, subject } },
  )

  await settle()

  return {
    unmount,
    value: () => result.current[0],
    setter: () => result.current[1],
    moveTo: async (name: string, nextSubject = subject) => {
      rerender({ name, subject: nextSubject })
      await settle()
    },
    /** Sets each value in one batch. */
    set: async (...values: unknown[]) => {
      act(() => {
        for (const value of values) void result.current[1](value)
      })
      await settle()
    },
  }
}

interface CounterProps {
  readonly subject: Subject
  readonly name?: string
  readonly onRender?: (name: string, value: number) => void
}

function Counter({ subject, name = 'a', onRender }: CounterProps) {
  const [value, setValue] = useSubject(subject, name, 0)

  onRender?.(name, value)

  return (
    <button type="button" onClick={() => void setValue(increment)}>
      {value}
    </button>
  )
}

function CountedVisit({ subject }: { subject: Subject }) {
  const [visits, setVisits] = useSubject(subject, 'a', 0)

  useEffect(() => {
    void setVisits(increment)
  }, [setVisits])

  return <output>{visits}</output>
}

function ClampedToThree({ subject }: { subject: Subject }) {
  const [value, setValue] = useSubject(subject, 'a', 0)

  if (value > 3) void setValue(3)

  return <output>{value}</output>
}

function RunInLayoutEffect({ action }: { action: () => void }) {
  useLayoutEffect(action, [action])

  return null
}

const shown = (role: 'button' | 'status'): string | null => screen.getByRole(role).textContent

describe.each(STORAGES)('with %s', (_name, kind, isReporting) => {
  const setup = (text?: string) => setupKind(kind, isReporting, text)

  describe('a value', () => {
    test('is shown and stored, and its setter stays the same function', async () => {
      const { subject, text } = setup()
      const hook = await mount(subject)
      const setter = hook.setter()

      await hook.set(1)
      await hook.set(increment)

      expect(hook.value()).toBe(2)
      expect(text()).toBe('{"a":2}')
      expect(hook.setter()).toBe(setter)
    })

    test.each([[0], [false], [''], [null], [[]], [{ list: [1, 'two', { three: null }] }]])(
      '%j reads back as it was set',
      async value => {
        const { subject, text } = setup()

        await (await mount(subject, 'a', 'initial')).set(value)

        expect((await mount(setup(text()).subject, 'a', 'initial')).value()).toEqual(value)
      },
    )

    const callback = () => 'called'

    test.each([
      ['undefined', undefined, undefined],
      // Set through an updater, because a setter calls a function it is given.
      ['a function', () => callback, callback],
    ])('%s is shown until the entry is removed, and leaves the entry without the key', async (_kind, update, value) => {
      const { subject, text, changeElsewhere } = setup('{"a":1,"b":2}')
      const hook = await mount(subject)

      await hook.set(update)
      expect(hook.value()).toBe(value)
      expect(text()).toBe('{"b":2}')

      await changeElsewhere('{"b":3}')
      expect(hook.value()).toBe(value)

      await changeElsewhere(undefined)
      expect(hook.value()).toBe(0)
    })

    test('is the initial value until something is stored under the key itself', async () => {
      const { subject } = setup('{"b":1}')

      expect((await mount(subject, 'a', 'initial')).value()).toBe('initial')
      expect((await mount(subject, 'a', () => 'lazy')).value()).toBe('lazy')
      expect((await mount(subject, 'constructor', 'initial')).value()).toBe('initial')
    })

    test('stays the same object while its data is the same', async () => {
      const { subject, changeElsewhere } = setup('{"a":{"n":1}}')
      const hook = await mount(subject)
      const loaded = hook.value()

      await changeElsewhere('{"a":{"n":1},"b":2}')
      expect(hook.value()).toBe(loaded)

      const given = { date: new Date(0) }

      await hook.set(given)
      await changeElsewhere(JSON.stringify({ a: given, b: 3 }))
      expect(hook.value()).toBe(given)
    })

    test('comes from the new key in the first render with it, and the old setter keeps its key', async () => {
      const { subject, entry } = setup('{"a":1,"b":2}')
      const renders: [string, number][] = []
      const recordRender = (name: string, value: number) => renders.push([name, value])
      const { rerender } = render(<Counter subject={subject} name="a" onRender={recordRender} />)

      await settle()
      rerender(<Counter subject={subject} name="b" onRender={recordRender} />)
      expect(renders.find(([name]) => name === 'b')).toEqual(['b', 2])

      const hook = await mount(subject)
      const setFirstKey = hook.setter()

      await hook.moveTo('b')
      await act(async () => setFirstKey(10))
      await settle()
      expect(hook.value()).toBe(2)

      await hook.set(increment)
      expect([hook.value(), entry()]).toEqual([3, { a: 10, b: 3 }])
    })

    test('is the first initial value given with its key, also after a clear', async () => {
      const { subject } = setup('{"b":{"stored":true}}')
      // Each render gives a different initial value, so the result shows which one the hook kept.
      const { result, rerender } = renderHook(
        ({ name, round }) => useSubject<object>(subject, name, { initialOf: name, round }),
        { initialProps: { name: 'a', round: 1 } },
      )

      await settle()

      const first = result.current

      rerender({ name: 'a', round: 2 })
      expect(result.current).toEqual(first)
      expect(result.current[0]).toBe(first[0])

      rerender({ name: 'b', round: 3 })
      rerender({ name: 'b', round: 4 })
      await settle()
      await act(async () => clearPersistedState(subject.definition))
      expect(result.current[0]).toEqual({ initialOf: 'b', round: 3 })
    })

    test('comes from the new storage when the hook gets another definition', async () => {
      const first = setup('{"a":1}')
      const second = setup('{"a":2}')
      const hook = await mount(first.subject)

      await hook.moveTo('a', second.subject)
      await hook.set(increment)

      expect([hook.value(), first.entry(), second.entry()]).toEqual([3, { a: 1 }, { a: 3 }])
      expect([first.listeners.size, second.listeners.size]).toEqual([0, 1])
    })
  })

  describe('an entry', () => {
    test('keeps the keys that hooks write together', async () => {
      const { subject, entry } = setup('{"kept":1}')
      const plain = await mount(subject, 'a')
      const inherited = await mount(subject, '__proto__')

      act(() => {
        void plain.setter()(1)
        void inherited.setter()(2)
      })
      await settle()

      expect(entry()).toEqual(JSON.parse('{"kept":1,"a":1,"__proto__":2}'))
      expect(inherited.value()).toBe(2)
    })

    test('keeps its other keys when a function is set under the key toJSON', async () => {
      const { subject, entry } = setup('{"kept":1}')
      const hook = await mount(subject, 'toJSON')

      // JSON.stringify calls a `toJSON` function, and would store its result in place of the entry.
      await hook.set(() => () => 'replaced')

      expect(entry()).toEqual({ kept: 1 })
    })

    test('gets no change that the page made to a value in place', async () => {
      const { subject, entry } = setup('{"a":{"n":1}}')
      const a = await mount(subject, 'a')
      const b = await mount(subject, 'b')

      Object.assign(a.value() as object, { n: 'changed in place' })
      await b.set(2)

      expect(entry()).toEqual({ a: { n: 1 }, b: 2 })
    })

    test.each([
      ['cut short', '{"a":1'],
      ['empty', ''],
      ['an array', '[1]'],
      ['a number', '5'],
      ['null', 'null'],
    ])('that is %s gives the initial value, is logged, and is never replaced', async (_case, unreadable) => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { subject, text } = setup(unreadable)
      const hook = await mount(subject)

      expect(hook.value()).toBe(0)
      expect(consoleError).toHaveBeenCalledTimes(1)
      expect(await errorOf(() => hook.setter()(increment))).toBeInstanceOf(Error)
      expect(hook.value()).toBe(0)
      expect(text()).toBe(unreadable)
    })

    test('that becomes unreadable gives the initial value, and takes sets again after a clear', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})

      const { subject, changeElsewhere, text, entry } = setup('{"a":1}')
      const hook = await mount(subject)

      await changeElsewhere('{"a":1')
      expect(hook.value()).toBe(0)

      await act(async () => clearPersistedState(subject.definition))
      expect(text()).toBeUndefined()

      await hook.set(increment)
      expect([hook.value(), entry()]).toEqual([1, { a: 1 }])
    })

    test('that no hook has read is removed by a clear', async () => {
      const { subject, text } = setup('{"a":1}')

      await clearPersistedState(subject.definition)

      expect(text()).toBeUndefined()
    })
  })

  describe('hooks of one key', () => {
    test('show one value, also through a second definition of the name', async () => {
      const { subject, define, entry } = setup('{"a":1}')
      const first = await mount(subject)
      const second = await mount(define())

      await first.set(10)
      await second.set(increment)

      expect([first.value(), second.value(), entry()]).toEqual([11, 11, { a: 11 }])
    })

    test('show a change made before they subscribe, which nothing reported', async () => {
      const { subject, changeSilently } = setup('{"a":1}')
      const change = () => changeSilently('{"a":2}')

      render(
        <>
          <Counter subject={subject} />
          <RunInLayoutEffect action={change} />
        </>,
      )
      await settle()

      expect(shown('button')).toBe('2')
    })

    test('show an unreported change once another hook mounts', async () => {
      const { subject, changeSilently } = setup('{"a":1}')
      const hook = await mount(subject)

      changeSilently('{"a":2}')
      await mount(subject)

      expect(hook.value()).toBe(2)
    })

    test('show the change of another tab, and the initial value after a removal of the key or the entry', async () => {
      const { subject, changeElsewhere } = setup('{"a":1}')
      const hook = await mount(subject)

      await changeElsewhere('{"b":1}')
      expect(hook.value()).toBe(0)

      await changeElsewhere('{"a":2}')
      expect(hook.value()).toBe(2)

      await changeElsewhere(undefined)
      expect(hook.value()).toBe(0)
    })

    test('follow storage until the last of them unmounts', async () => {
      const { subject, listeners, changeElsewhere } = setup('{"a":1}')
      const first = await mount(subject)
      const second = await mount(subject)

      first.unmount()
      await changeElsewhere('{"a":2}')
      expect(second.value()).toBe(2)

      second.unmount()
      expect(listeners.size).toBe(0)
    })

    test('show what changed while <Activity> hid them', async () => {
      const { subject, changeElsewhere } = setup('{"a":1}')
      const view = (mode: 'visible' | 'hidden') => (
        <Activity mode={mode}>
          <Counter subject={subject} />
        </Activity>
      )
      const { rerender } = render(view('visible'))

      await settle()
      rerender(view('hidden'))
      await changeElsewhere('{"a":2}')
      rerender(view('visible'))
      await settle()

      expect(shown('button')).toBe('2')
    })

    test('show their initial values after a clear, which removes the entry', async () => {
      const { subject, text } = setup('{"a":1,"b":2}')
      const a = await mount(subject, 'a')
      const b = await mount(subject, 'b', 'initial')

      act(() => {
        void clearPersistedState(subject.definition)
      })
      await settle()

      expect([text(), a.value(), b.value()]).toEqual([undefined, 0, 'initial'])
    })
  })

  describe('an updater', () => {
    test('starts from the latest value', async () => {
      const { subject, entry, changeElsewhere, changeSilently } = setup('{"a":1}')
      const hook = await mount(subject)

      await hook.set(increment, increment, 10, increment)
      expect(entry()).toEqual({ a: 11 })

      await changeElsewhere('{"a":50}')
      await hook.set(increment)
      expect([hook.value(), entry()]).toEqual([51, { a: 51 }])

      changeSilently('{"a":70}')
      await hook.set(increment)
      expect([hook.value(), entry()]).toEqual([71, { a: 71 }])
    })

    test.each([
      ['a value', 5],
      ['a function', () => 5],
    ])('starts from the initial value of its own hook, given as %s, when nothing is stored', async (_form, initial) => {
      const hook = await mount(setup().subject, 'a', initial)

      await hook.set(increment)

      expect(hook.value()).toBe(6)
    })

    test('that sets another key keeps both keys', async () => {
      const { subject, entry } = setup('{"a":1}')
      const a = await mount(subject, 'a')
      const b = await mount(subject, 'b')
      const incrementBoth = (value: number) => {
        void b.setter()(5)

        return value + 1
      }

      await a.set(incrementBoth)

      expect([a.value(), b.value(), entry()]).toEqual([2, 5, { a: 2, b: 5 }])
    })

    test('starts from the stored value when an effect of the first commit calls the setter', async () => {
      const { subject, entry } = setup('{"a":1}')

      render(<CountedVisit subject={subject} />)
      await settle()

      expect([shown('status'), entry()]).toEqual(['2', { a: 2 }])
    })
  })

  describe('a set', () => {
    test('that fails reports the error, and the hook shows what storage holds', async () => {
      const { subject, failNextWrite, entry } = setup('{"a":{"n":1}}')
      const hook = await mount(subject)
      const held = hook.value()
      const noSpace = new Error('no space')

      failNextWrite(noSpace)
      expect(await errorOf(() => hook.setter()({ n: 2 }))).toBe(noSpace)
      expect(hook.value()).toBe(held)

      await hook.set({ n: 3 })
      expect([hook.value(), entry()]).toEqual([{ n: 3 }, { a: { n: 3 } }])
    })

    test('that lands and then fails reports the error, and the hook shows the stored value', async () => {
      const { subject, failNextWrite } = setup('{"a":1}')
      const hook = await mount(subject)
      const brokenListener = new Error('broken listener')

      failNextWrite(brokenListener, { hasLanded: true })

      expect(await errorOf(() => hook.setter()(2))).toBe(brokenListener)
      expect(hook.value()).toBe(2)
    })

    test('that cannot read the entry reports it, and leaves the entry as it is', async () => {
      const { subject, failNextRead, entry } = setup('{"a":1}')
      const hook = await mount(subject)
      const unreadable = new Error('read failed')

      failNextRead(unreadable)

      expect(await errorOf(() => hook.setter()(2))).toBe(unreadable)
      expect([hook.value(), entry()]).toEqual([1, { a: 1 }])
    })

    test('after its hook has unmounted starts from what storage holds', async () => {
      const { subject, changeSilently, entry } = setup('{"a":1}')
      const hook = await mount(subject)

      hook.unmount()
      changeSilently('{"a":5}')
      await act(async () => hook.setter()(increment))
      await settle()

      expect(entry()).toEqual({ a: 6 })
    })

    test('of a value that cannot be stored, or an updater that throws, reports it and changes nothing', async () => {
      const { subject, entry } = setup('{"a":1}')
      const hook = await mount(subject)
      const circular: { self?: unknown } = {}
      const broken = new Error('broken updater')

      circular.self = circular

      expect(await errorOf(() => hook.setter()(circular))).toBeInstanceOf(TypeError)
      expect(
        await errorOf(() =>
          hook.setter()(() => {
            throw broken
          }),
        ),
      ).toBe(broken)
      expect([hook.value(), entry()]).toEqual([1, { a: 1 }])
    })

    test('while rendering settles on the value it sets', async () => {
      const { subject, entry } = setup('{"a":9}')

      render(<ClampedToThree subject={subject} />)
      await settle()

      expect([shown('status'), entry()]).toEqual(['3', { a: 3 }])
    })

    test('increments once under StrictMode', async () => {
      const { subject, entry } = setup('{"a":1}')

      render(<Counter subject={subject} />, { wrapper: StrictMode })

      await settle()
      act(() => screen.getByRole('button').click())
      await settle()
      expect([shown('button'), entry()]).toEqual(['2', { a: 2 }])
    })
  })

  test('hydrates a server page without an error, then shows the stored value', async () => {
    const { subject } = setup('{"a":7}')
    const container = document.createElement('div')
    const errors: unknown[] = []

    container.innerHTML = renderToString(<Counter subject={subject} />)
    expect(container.textContent).toBe('0')

    const root = await act(async () =>
      hydrateRoot(container, <Counter subject={subject} />, { onRecoverableError: error => errors.push(error) }),
    )
    await settle()

    const hydrated = container.textContent

    act(() => root.unmount())
    expect([hydrated, errors]).toEqual(['7', []])
  })
})
