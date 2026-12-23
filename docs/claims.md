# Published claims

What `@plq/use-persisted-state` promises its consumers. Each claim names its owner: the document or
file that holds the detail. A section with one owner names it under the heading; elsewhere a bullet
links its own. Where this list and an owner disagree, the owner is right and this list is the
defect. A change to an owner that changes a claim updates this list in the same change.

## Supported environments

- **React >= 19**, with no React DOM peer — `peerDependencies` in [`package.json`](../package.json).
  CI exercises only the React version in `package-lock.json`.
- **Node >= 24** — `engines` in [`package.json`](../package.json). CI runs the version in
  [`.node-version`](../.node-version) and, on Linux only, Node 26.
- **Browsers and extension environments** that provide the storage the chosen adapter wraps — see
  [storage adapters](../README.md#storage-adapters). Like React 19, the package names no minimum
  browser versions: it expects a modern browser and uses current built-ins such as `Object.hasOwn`
  without polyfills. CI runs the unit and integration suites in jsdom, the functional suite in Node, and
  the end-to-end suite in Chromium, Firefox and WebKit.
- **Server-side rendering** needs precautions — see
  [server-side rendering](../README.md#server-side-rendering). The library targets browsers.

## Supported entry points

Owner: [packaging](packaging.md).

- The package root, `@plq/use-persisted-state`.
- The four storage adapters under `@plq/use-persisted-state/storages/`: `local-storage`,
  `session-storage`, `browser-storage` and `chrome-storage`.

Each resolves under CommonJS and ES module resolution, with types for both; `npm run check:package`
checks this in CI. The legacy `./lib/*` paths stay resolvable as a compatibility obligation, except
`./lib/utils/use-isomorphic-layout-effect`, which 3.0.0 deleted. The `./src/*` paths resolve too, with
the same exception, for compatibility only, and that is not a promise.

## Storage behaviour

Owners: [How values are stored](../README.md#how-values-are-stored) for consumers, and the
[storage API](storage-api.md) for adapter authors.

- **One entry per definition.** A definition keeps all of its keys in one storage entry,
  `persisted_state_hook:<name>`.
- **Strings, unencrypted** — see [SECURITY.md](../SECURITY.md).
- **Nothing is sent** — see [PRIVACY.md](../PRIVACY.md).
- **Components stay in sync.** Hooks on the same definition and key follow each other; the
  `local-storage` adapter also follows other browser tabs.
- **Synchronous and asynchronous backends.** On an asynchronous one a hook renders its initial value
  first and takes the stored value once it has loaded.
- **An entry the library cannot read is not rebuilt.** One case is excepted: in extension storage
  the bundled adapters report a non-string value as absent, and the next write replaces it — see
  [An entry the library cannot read](../README.md#an-entry-the-library-cannot-read).
- **Values follow `JSON.stringify`**, so a few do not survive it — see
  [Values JSON cannot carry](../README.md#values-json-cannot-carry).

## Versioning

Owner: [project overview](../.agents/rules/project-overview.md#versioning).

Public API changes follow semver. The owner says which observable changes are breaking and which
ship as a patch.

## Dependencies

Owner: `dependencies` in [`package.json`](../package.json).

One runtime dependency, [`@plq/is`](https://www.npmjs.com/package/@plq/is).
