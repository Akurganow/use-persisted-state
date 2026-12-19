import { createExtensionStorages } from '../utils/extension-storage'

// @types/chrome declares the `browser` global as `typeof chrome`, so the namespace passes with chrome's types. The
// promise-returning `get`, `set` and `remove` that `createExtensionStorages` calls are the same surface Firefox provides.
const { local, sync, managed } = createExtensionStorages(browser.storage)

export { local, sync, managed }
