import { clearPersistedState } from '../../src'
import { SYNC_ENTRY, syncDefinition } from '../helpers/sync-definition'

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
