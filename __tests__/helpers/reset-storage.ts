import { resetExtensionStorage } from './webextension-storage-fake'

// jsdom keeps `localStorage` and `sessionStorage`, and the extension fake keeps its areas, for a whole test file.
// Emptying them before each test means no case depends on what an earlier one wrote to them, whatever order they
// run in. The shipped web adapters remember keys between tests, and this reset happens behind their backs. A test
// that reads the keys of a clear event therefore builds its own adapter with `createWebStorage`.
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  resetExtensionStorage()
})
