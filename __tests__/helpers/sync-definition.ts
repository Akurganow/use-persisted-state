import { definePersistedState } from '../../src'
import syncStorage from '../../src/storages/local-storage'

export const SYNC_ENTRY = 'persisted_state_hook:sync-definition'

export const syncDefinition = definePersistedState('sync-definition', syncStorage)
