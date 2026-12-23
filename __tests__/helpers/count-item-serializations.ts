import type { MockInstance } from 'vitest'

/**
 * Counts `JSON.stringify` calls on items marked `marker: 'item'`. The marker keeps a write's serialization of the
 * whole entry out of the count.
 */
export function countItemSerializations(stringify: MockInstance<typeof JSON.stringify>): number {
  return stringify.mock.calls.filter(([value]) => (value as { marker?: string } | undefined)?.marker === 'item').length
}
