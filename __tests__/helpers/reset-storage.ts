import { resetExtensionStorage } from './webextension-storage-fake'

// jsdom keeps `localStorage` and `sessionStorage`, and the extension fake keeps its areas, for a whole test file.
// Emptying them before each test means no case depends on what an earlier one wrote, whatever order they run in.
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  resetExtensionStorage()
})
