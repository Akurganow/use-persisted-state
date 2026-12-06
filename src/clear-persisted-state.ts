import type { AsyncPersistedStateDefinition, PersistedStateDefinition } from './@types/hook'

import { toInternalDefinition } from './utils/definition'

/**
 * Removes the entry that holds every key of a definition. For an asynchronous storage the removal
 * joins the queue of writes, so a write queued before it cannot restore what it removed.
 */
export default function clearPersistedState(definition: PersistedStateDefinition): void
export default function clearPersistedState(definition: AsyncPersistedStateDefinition): Promise<void>
export default function clearPersistedState(
  definition: PersistedStateDefinition | AsyncPersistedStateDefinition,
): void | Promise<void> {
  return toInternalDefinition(definition).clear()
}
