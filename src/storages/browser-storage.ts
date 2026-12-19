import { createExtensionStorages } from '../utils/extension-storage'

// @types/chrome declares the `browser` global as `typeof chrome`, so `browser.storage` type-checks as the namespace
// `createExtensionStorages` takes. The promise-returning `get`, `set` and `remove` it calls are the same surface
// Firefox provides.
const { local, sync, managed } = createExtensionStorages(browser.storage)

export { local, sync, managed }
