import getNewItem from '../../src/utils/get-new-item'

describe('get-new-item', () => {
  test('serializes a value into an absent entry', () => {
    expect(getNewItem('key', undefined, 'value')).toBe('{"key":"value"}')
  })

  test('merges a value into an existing entry without losing sibling keys', () => {
    expect(getNewItem('key', '{"alpha":"one","key":"old"}', 'new')).toBe('{"alpha":"one","key":"new"}')
  })

  test('replaces an object stored under the key instead of merging into it', () => {
    expect(getNewItem('key', '{"key":{"a":1},"other":"kept"}', { b: 2 })).toBe('{"key":{"b":2},"other":"kept"}')
  })

  // A sibling hook's `__proto__` value belongs to whoever stored it and must survive
  // an unrelated write. Copying the entry by assignment instead of spread drops it.
  test('keeps a sibling __proto__ key through a merge', () => {
    expect(getNewItem('alpha', '{"__proto__":"kept","alpha":"one"}', 'two')).toBe('{"__proto__":"kept","alpha":"two"}')
  })

  // `JSON.stringify` serializes what an own `toJSON` function returns in place of the entry, which loses the siblings.
  // It calls any callable, async and generator functions included.
  test.each([
    ['a function', () => 0],
    ['an async function', async () => 0],
    ['a generator function', function* generate() {}],
  ])('omits %s stored under the key toJSON and keeps the sibling keys', (_kind, value) => {
    expect(getNewItem('toJSON', '{"sib":"kept","toJSON":5}', value)).toBe('{"sib":"kept"}')
  })

  test('stores a plain value under the key toJSON as an ordinary key', () => {
    expect(getNewItem('toJSON', '{"sib":"kept"}', 5)).toBe('{"sib":"kept","toJSON":5}')
  })
})
