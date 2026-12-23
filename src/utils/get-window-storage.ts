/**
 * The window's Web Storage area, or `undefined` where the adapter must stay inert: without a window, and where the
 * browser denies access to the area or has none.
 */
export default function getWindowStorage(area: 'localStorage' | 'sessionStorage'): globalThis.Storage | undefined {
  const browserWindow = globalThis.window

  // Node 26 defines `sessionStorage`, and `localStorage` when started with `--localstorage-file`, without a window.
  // On a server, one store would serve every request.
  if (browserWindow === undefined) return undefined

  try {
    // Read through `window`, not the global object, so a `window = {}` shim on a server stays inert.
    // Against its declared type, the area can be `null`, as in https://stackoverflow.com/questions/8701015.
    return browserWindow[area] ?? undefined
  } catch {
    // The getter throws a SecurityError in a sandboxed iframe or where site data is blocked. The inert adapter is the
    // documented fallback, the same one a server gets. Any throw means the page cannot use the area. A catch
    // narrowed to SecurityError would let another throw fail the import, where no consumer can catch it.
    return undefined
  }
}
