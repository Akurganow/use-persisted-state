/** Expects each rendered hook to show `value`. */
export function expectEveryHookToShow(
  hooks: readonly { result: { current: readonly [unknown, unknown] } }[],
  value: unknown,
): void {
  expect(hooks.map(hook => hook.result.current[0])).toEqual(Array(hooks.length).fill(value))
}
