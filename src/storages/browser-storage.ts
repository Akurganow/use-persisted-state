import { createExtensionStorages } from '../utils/extension-storage'

// @types/chrome declares the `browser` global as `typeof chrome`, so its areas carry chrome's type name;
// the promise-returning get/set/remove the adapter calls are the same surface Firefox provides.
const { local, sync, managed } = createExtensionStorages(browser.storage)

export { local, sync, managed }
