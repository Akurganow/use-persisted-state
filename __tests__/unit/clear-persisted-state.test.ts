import { act } from '@testing-library/react'

import { clearPersistedState, createPersistedState } from '../../src'
import { setupAsync } from '../helpers/fake-async-storage'
import { setupSync } from '../helpers/fake-sync-storage'
import { catchThrown } from '../helpers/outcomes'
import { SYNC_ENTRY, syncDefinition } from '../helpers/sync-definition'

describe('write failures', () => {
  test('propagates a backend remove failure unchanged', () => {
    const failure = new Error('remove failed')
    const { remove, definition } = setupSync()

    remove.mockImplementationOnce(() => {
      throw failure
    })

    expect(catchThrown(() => clearPersistedState(definition))).toBe(failure)
  })

  test('propagates a backend remove failure and recovers the queue', async () => {
    const failure = new Error('remove failed')
    const persistedEntry = '{"gamma":"kept"}'
    const { entryKey, remove, stored, definition } = setupAsync({ gamma: 'kept' })

    remove.mockRejectedValueOnce(failure)

    await act(async () => {
      await expect(clearPersistedState(definition)).rejects.toBe(failure)
    })

    expect(stored[entryKey]).toBe(persistedEntry)

    await act(async () => {
      await clearPersistedState(definition)
    })

    expect(stored[entryKey]).toBeUndefined()
  })
})

describe('createPersistedState given an asynchronous storage', () => {
  test('makes clear throw a TypeError and claims a rejection of the promise remove returned', () => {
    const rejection = Promise.reject(new Error('backend unavailable'))
    const then = vi.spyOn(rejection, 'then')
    const removingStorage = {
      get: () => ({}),
      set: () => undefined,
      remove: () => rejection,
      onChanged: { addListener: () => undefined, removeListener: () => undefined, hasListener: () => false },
    }
    const [, clear] = createPersistedState('removing', removingStorage as never)

    expect(clear).toThrow(
      expect.objectContaining({ name: 'TypeError', message: expect.stringContaining('createAsyncPersistedState') }),
    )
    expect(then).toHaveBeenCalledWith(undefined, expect.any(Function))
  })
})

describe('clearPersistedState', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  test('removes the entry of a synchronous definition and returns undefined', () => {
    localStorage.setItem(SYNC_ENTRY, JSON.stringify({ count: 3 }))

    expect(clearPersistedState(syncDefinition)).toBeUndefined()
    expect(localStorage.getItem(SYNC_ENTRY)).toBeNull()
  })

  test('throws a TypeError naming definePersistedState for a value that is not a definition', () => {
    expect(() => clearPersistedState(undefined as never)).toThrow(
      expect.objectContaining({ name: 'TypeError', message: expect.stringContaining('definePersistedState') }),
    )
    expect(() => clearPersistedState((() => undefined) as never)).toThrow(
      expect.objectContaining({ name: 'TypeError', message: expect.stringContaining('definePersistedState') }),
    )
  })
})
