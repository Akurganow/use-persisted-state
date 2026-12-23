// Fires: core code names a backend global.
export function readThroughGlobals(): void {
  // biome-ignore lint/plugin/no-backend-global: fires on a bare global
  localStorage.getItem('key')
  // biome-ignore lint/plugin/no-backend-global: fires on a window member
  globalThis.window.sessionStorage.clear()
  // biome-ignore lint/plugin/no-backend-global: fires on a globalThis member
  globalThis.localStorage.clear()
  // biome-ignore lint/plugin/no-backend-global: fires on an extension namespace
  chrome.storage.local.clear()
  // biome-ignore lint/plugin/no-backend-global: fires on an extension namespace
  browser.storage.sync.clear()
}

// biome-ignore lint/plugin/no-backend-global: fires on a destructured global after another property
export const { Storage: storageType, sessionStorage: destructured } = globalThis

// Quiet: core code receives the backend from an adapter and names the backend only as a string or a property.
export interface Options {
  browser: boolean
}

export function readThroughAdapter(
  storage: { getItem: (key: string) => string | null },
  options: Options,
): string | null {
  // A comment that says localStorage is not code.
  const area: 'localStorage' | 'sessionStorage' = 'localStorage'
  const defaults: Options = { browser: options.browser }

  return defaults.browser ? storage.getItem(area) : null
}

// Quiet: a longer name that contains a backend's name.
export function versionOf(chromeVersion: number): number {
  return chromeVersion
}

export function keyOf(localStorageKey: string): string {
  return localStorageKey
}
