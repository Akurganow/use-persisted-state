import { act } from '@testing-library/react'
import {
  type AsyncPersistedStateDefinition,
  type AsyncStorage,
  definePersistedState,
  type PersistedStateDefinition,
  type Storage,
  useAsyncPersistedState,
  usePersistedState,
} from '../../src'
import { createChangeListeners } from './create-change-listeners'

const ENTRY_KEY = 'persisted_state_hook:app'

const hasEntryKey = (keys: string | string[]): boolean => [keys].flat().includes(ENTRY_KEY)

const nextTask = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

/** Waits for a load and up to nine queued sets of the asynchronous storage. */
export const settle = (): Promise<void> =>
  act(async () => {
    for (let task = 0; task < 20; task += 1) await nextTask()
  })

/** One entry in memory, which a synchronous and an asynchronous storage can serve. */
function createBackend(text: string | undefined, isReporting: boolean) {
  let held = text
  let nextReadFailure: Error | undefined
  let nextWriteFailure: { readonly error: Error; readonly hasLanded: boolean } | undefined
  const { listeners, onChanged } = createChangeListeners()
  const report = (): void => {
    // Reports no values, because a hook has to show what the storage holds and not what a report says.
    for (const listener of [...listeners]) listener({ [ENTRY_KEY]: {} })
  }
  const changeAndReport = (next: string | undefined): void => {
    held = next
    report()
  }
  const write = (next: string | undefined): void => {
    const failure = nextWriteFailure

    nextWriteFailure = undefined

    if (failure && !failure.hasLanded) throw failure.error

    held = next

    if (isReporting) report()

    if (failure) throw failure.error
  }
  const read = (keys: string | string[]): { [key: string]: string } => {
    const failure = nextReadFailure

    nextReadFailure = undefined

    if (failure) throw failure

    return held !== undefined && hasEntryKey(keys) ? { [ENTRY_KEY]: held } : {}
  }

  return {
    listeners,
    onChanged,
    read,
    set: (items: { [key: string]: string }): void => {
      if (ENTRY_KEY in items) write(items[ENTRY_KEY])
    },
    remove: (keys: string | string[]): void => {
      if (hasEntryKey(keys)) write(undefined)
    },
    text: () => held,
    entry: (): unknown => JSON.parse(held ?? 'null'),
    failNextRead: (error: Error): void => {
      nextReadFailure = error
    },
    /** With `hasLanded`, the entry changes all the same, as when a listener of the storage throws. */
    failNextWrite: (error: Error, { hasLanded } = { hasLanded: false }): void => {
      nextWriteFailure = { error, hasLanded }
    },
    /** Changes the entry as other code of the page does, which nothing reports. */
    changeSilently: (next: string | undefined): void => {
      held = next
    },
    /** Changes the entry as another tab does, and reports it. */
    changeElsewhere: async (next: string | undefined): Promise<void> => {
      act(() => changeAndReport(next))
      await settle()
    },
    /** Lets another tab store and report one of `texts` during each of the next reads of `storage`. */
    changeDuringReads: (storage: AsyncStorage, texts: string[]): void => {
      const readBefore = storage.get

      vi.spyOn(storage, 'get').mockImplementation(keys => {
        const answer = readBefore(keys)
        const next = texts.shift()

        if (next !== undefined) changeAndReport(next)

        return answer
      })
    },
  }
}

type Backend = ReturnType<typeof createBackend>

const toSyncStorage = ({ read, set, remove, onChanged }: Backend): Storage => ({ get: read, set, remove, onChanged })

/** Every call takes a task. A read answers with what the entry held at the call. */
const toAsyncStorage = ({ read, set, remove, onChanged }: Backend): AsyncStorage => ({
  async get(keys) {
    const items = read(keys)

    await nextTask()

    return items
  },
  async set(items) {
    await nextTask()
    set(items)
  },
  async remove(keys) {
    await nextTask()
    remove(keys)
  },
  onChanged,
})

export function setupSync(text?: string, isReporting = true) {
  const backend = createBackend(text, isReporting)
  const storage = toSyncStorage(backend)

  return { ...backend, storage, definition: definePersistedState('app', storage) }
}

export function setupAsync(text?: string, isReporting = true) {
  const backend = createBackend(text, isReporting)
  const storage = toAsyncStorage(backend)

  return { ...backend, storage, definition: definePersistedState('app', storage) }
}

/** A definition of either kind, for a test that runs on both. */
export type Subject =
  | { readonly kind: 'sync'; readonly definition: PersistedStateDefinition }
  | { readonly kind: 'async'; readonly definition: AsyncPersistedStateDefinition }

/** Calls the hook of the subject's kind, and returns the pair that both hooks share. */
export function useSubject<T>(
  subject: Subject,
  key: string,
  initialValue: T | (() => T),
): [T, (value: T | ((previous: T) => T)) => void | Promise<void>] {
  // One subject keeps its kind, so the order of the hooks never changes between the renders of a component.
  if (subject.kind === 'sync') {
    // biome-ignore lint/correctness/useHookAtTopLevel: the kind is constant for a component.
    return usePersistedState(subject.definition, key, initialValue)
  }

  // biome-ignore lint/correctness/useHookAtTopLevel: the kind is constant for a component.
  const [value, setValue] = useAsyncPersistedState(subject.definition, key, initialValue)

  return [value, setValue]
}

/** The storages that every shared test runs on, as rows for `describe.each`. */
export const STORAGES = [
  ['a synchronous storage', 'sync', true],
  ['a synchronous storage that does not report its own writes', 'sync', false],
  ['an asynchronous storage', 'async', true],
  ['an asynchronous storage that does not report its own writes', 'async', false],
] as const

export function setupKind(kind: Subject['kind'], isReporting: boolean, text?: string) {
  const { storage, ...backend } = kind === 'sync' ? setupSync(text, isReporting) : setupAsync(text, isReporting)
  // The type of `definePersistedState` needs the kind at compile time, and here only the row of the test knows it.
  const define = () => ({ kind, definition: definePersistedState('app', storage as never) }) as Subject

  return { ...backend, define, subject: define() }
}

/** Runs `action` inside `act`, and returns the error it throws or rejects with. */
export async function errorOf(action: () => unknown): Promise<unknown> {
  let error: unknown

  await act(async () => {
    try {
      await action()
    } catch (thrown) {
      error = thrown
    }
  })

  return error
}
