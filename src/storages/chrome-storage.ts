import { createExtensionStorages } from '../utils/extension-storage'

// Passing no callback selects the promise form; the callback form leaves failures in `runtime.lastError`.
const { local, sync, managed } = createExtensionStorages(chrome.storage)

export { local, sync, managed }
