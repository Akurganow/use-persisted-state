import { vi } from 'vitest'

// Fires: a spy restored by hand.
export function restoreByHand(): void {
  const spy = vi.spyOn(globalThis, 'setTimeout')

  // biome-ignore lint/plugin/no-manual-mock-restore: fires on a manual restore
  spy.mockRestore()
}

// Quiet: the spy is left for restoreMocks to restore after the test.
export function leaveToConfig(): number {
  const spy = vi.spyOn(globalThis, 'setTimeout')

  return spy.mock.calls.length
}
