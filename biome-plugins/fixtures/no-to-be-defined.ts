import { expect } from 'vitest'

// Fires: toBeDefined() as the assertion.
export function assertWeakly(value: unknown): void {
  // biome-ignore lint/plugin/no-to-be-defined: fires on toBeDefined()
  expect(value).toBeDefined()
}

// Quiet: assertions that say what the value must be.
export function assertPrecisely(callback: unknown, count: unknown): void {
  expect(callback).toBeTypeOf('function')
  expect(count).toBe(1)
}
