import { createExtensionStorages } from '../utils/extension-storage'

const { local, sync, managed } = createExtensionStorages(chrome.storage)

export { local, sync, managed }
