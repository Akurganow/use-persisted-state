/**
 * For a hook moved from key `a`, which held 10, to key `b`, which holds 20: expects the setter handed out for `a` to
 * have stored 11 under `a` alone, while the hook shows 20 and no render since `rendered` was emptied showed another
 * value.
 */
export function expectPreviousKeyWrittenAlone(entry: unknown, shown: unknown, rendered: readonly number[]): void {
  expect(entry).toEqual({ a: 11, b: 20 })
  expect(shown).toBe(20)
  expect(rendered.filter(value => value !== 20)).toEqual([])
}
