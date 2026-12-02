import type { AsyncStorage } from '../@types/storage'
import { type Area, createListenerRegistry, toStorageChanges, toStoredItems } from '../utils/extension-storage'

const registry = createListenerRegistry()

browser.storage.onChanged.addListener((changes, area) => {
  registry.fire(toStorageChanges(changes), area)
})

// @types/chrome declares the `browser` global as `typeof chrome`, so its areas carry chrome's type name;
// the promise-returning get/set/remove this adapter calls are the same surface Firefox provides.
// Called through `storage`: from Chrome 148 `browser` is chrome's own namespace, whose torn-off
// `StorageArea` methods throw `Illegal invocation`.
const createStorage = (storage: chrome.storage.StorageArea, area: Area): AsyncStorage => ({
  get: async keys => toStoredItems(await storage.get(keys)),
  set: items => storage.set(items),
  remove: keys => storage.remove(keys),
  onChanged: registry.createOnChanged(area),
})

const local = createStorage(browser.storage.local, 'local')
const sync = createStorage(browser.storage.sync, 'sync')
const managed = createStorage(browser.storage.managed, 'managed')

export { local, sync, managed }
