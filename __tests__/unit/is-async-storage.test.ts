import * as browserStorage from '../../src/storages/browser-storage'
import * as chromeStorage from '../../src/storages/chrome-storage'
import type { AsyncStorage, Storage } from '../../src/@types/storage'
import isAsyncStorage from '../../src/utils/is-async-storage'
import { createChangeListeners } from '../helpers/create-change-listeners'

type AnyStorage = Storage | AsyncStorage

const storageWith = <Get extends AnyStorage['get']>(get: Get) => ({
  get,
  set: vi.fn(),
  remove: vi.fn(),
  onChanged: createChangeListeners().onChanged,
})

describe('is-async-storage', () => {
  test('tells the kind from what get returns, after one read that writes nothing', () => {
    const synchronous = storageWith(vi.fn(() => ({})))
    const asynchronous = storageWith(vi.fn(() => Promise.resolve({})))

    expect(isAsyncStorage(synchronous as Storage)).toBe(false)
    expect(isAsyncStorage(asynchronous as AsyncStorage)).toBe(true)

    for (const { get, set, remove } of [synchronous, asynchronous]) {
      expect(get).toHaveBeenCalledExactlyOnceWith('')
      expect(set).not.toHaveBeenCalled()
      expect(remove).not.toHaveBeenCalled()
    }
  })

  test('calls no get that is declared async', () => {
    let reads = 0
    const get = async () => {
      reads += 1

      return {}
    }

    expect(isAsyncStorage(storageWith(get) as AsyncStorage)).toBe(true)
    expect(reads).toBe(0)
  })

  test('calls get as a method of its storage', () => {
    const storage = {
      ...storageWith(() => ({})),
      entries: {},
      get() {
        return Promise.resolve(this.entries)
      },
    }

    expect(isAsyncStorage(storage as AsyncStorage)).toBe(true)
  })

  test('takes a storage whose get throws as synchronous', () => {
    const throwing = storageWith(() => {
      throw new Error('storage unavailable')
    })

    // Consumers create the definition at module scope, so a throw escaping detection takes the import down. The
    // synchronous hook raises the same failure at its first read, where a component can handle it.
    expect(isAsyncStorage(throwing as Storage)).toBe(false)
  })

  test('claims the rejection of the storage it called', async () => {
    const failing = storageWith(() => Promise.reject(new Error('storage unavailable')))

    // A storage whose read fails is still an async storage.
    expect(isAsyncStorage(failing as AsyncStorage)).toBe(true)

    // Nothing asserts the rejection is claimed, because Vitest fails the run on an unhandled rejection by itself. The
    // wait holds the rejection inside this test's lifetime, so Vitest names this test as the last one before the error.
    // In a consuming application on Node, the rejection would end the process.
    await new Promise(resolve => setTimeout(resolve, 0))
  })

  test.each([
    ['chrome', chromeStorage],
    ['browser', browserStorage],
  ])('recognises the bundled %s adapters', (_name, adapters) => {
    expect([adapters.local, adapters.sync, adapters.managed].map(isAsyncStorage)).toEqual([true, true, true])
  })
})
