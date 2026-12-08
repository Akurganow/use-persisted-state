import { resetExtensionStorage } from './webextension-storage-fake'

// jsdom keeps `localStorage` and `sessionStorage`, and the extension fake keeps its areas, for a whole test file.
// Emptying them before each test means no case depends on what an earlier one wrote to them, whatever order they
// run in. The shipped web adapters remember keys between tests, and this reset happens behind their backs, so a
// test of a clear event builds its own adapter with `createWebStorage`.
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  resetExtensionStorage()
})
