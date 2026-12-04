# Published claims

What `@plq/use-persisted-state` promises its consumers. Each section names its owner: the document
or file that holds the detail. Where this list and an owner disagree, the owner is right and this
list is the defect.

## Supported environments

Owner: `peerDependencies` and `engines` in [`package.json`](../package.json). CI exercises one point
of each range, named below.

- **React and React DOM >= 16.8.** CI exercises React 19 only.
- **Node >= 16.** CI runs only the version in [`.node-version`](../.node-version).
- **Browsers and extension environments** that provide the storage the chosen adapter wraps. What
  each adapter needs is in [storage adapters](../README.md#storage-adapters). CI runs no browser:
  the suite uses jsdom and mocked storage.
- **Server-side rendering** needs the precautions in
  [server-side rendering](../README.md#server-side-rendering); the library targets browsers.

## Supported entry points

Owner: [packaging](packaging.md).

- The package root, `@plq/use-persisted-state`.
- The four storage adapters under `@plq/use-persisted-state/storages/`: `local-storage`,
  `session-storage`, `browser-storage` and `chrome-storage`.

Each resolves under CommonJS and ES module resolution, with types for both; `npm run check:package`
checks this in CI. The `./lib/*` paths that older READMEs documented stay resolvable as a
compatibility obligation. The `./src/*` paths resolve too, and that is not a promise.

## Storage behaviour

Owners: [How values are stored](../README.md#how-values-are-stored) for consumers, and the
[storage API](storage-api.md) for adapter authors.

- **One entry per factory.** A factory keeps all of its keys in one storage entry,
  `persisted_state_hook:<name>`.
- **Strings, unencrypted** — see [SECURITY.md](../SECURITY.md).
- **Nothing is sent** — see [PRIVACY.md](../PRIVACY.md).
- **Components stay in sync.** Hooks on the same factory and key follow each other; the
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

Public API changes follow semver. A change consumers can observe — what the hook returns, when it
re-renders, what lands in storage — is breaking even when the types are untouched.

## Dependencies

Owner: [project overview](../.agents/rules/project-overview.md#project-overview).

One runtime dependency, [`@plq/is`](https://www.npmjs.com/package/@plq/is).
