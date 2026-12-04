# Published claims

What `@plq/use-persisted-state` promises its consumers, one line per claim, each with the document
or file that owns it. The owner holds the detail. Where this list and an owner disagree, the owner
is right and this list is the defect.

CI proves less than the package claims. Each claim that CI does not exercise says so.

## Supported versions

- **React >= 16.8** — `peerDependencies` in [`package.json`](../package.json). CI exercises React 19
  only; no other version in the range is tested.
- **Node >= 16** — `engines` in [`package.json`](../package.json). CI runs only the version in
  [`.node-version`](../.node-version); no other version in the range is tested.
- **Browsers and extension environments** that provide the storage the chosen adapter wraps. What
  each adapter needs is in [storage adapters](../README.md#storage-adapters). CI runs no browser:
  the suite uses jsdom and mocked storage.
- **Server-side rendering** needs the precautions in
  [server-side rendering](../README.md#server-side-rendering); the library targets browsers.

## Supported entry points

- The package root, `@plq/use-persisted-state`.
- The four storage adapters under `@plq/use-persisted-state/storages/`: `local-storage`,
  `session-storage`, `browser-storage` and `chrome-storage`.

Each resolves under CommonJS and ES module resolution, with types for both; `npm run check:package`
checks this in CI. The `./lib/*` and `./src/*` paths stay resolvable, and that is not a promise.
Owner: [packaging](packaging.md).

## Storage behaviour

Owners: [How values are stored](../README.md#how-values-are-stored) for consumers, and the
[storage API](storage-api.md) for adapter authors.

- **One entry per factory.** A factory keeps all of its keys in one storage entry,
  `persisted_state_hook:<name>`, and every write replaces the whole entry.
- **Strings, unencrypted.** A backend receives `JSON.stringify` output and nothing hides it — see
  [SECURITY.md](../SECURITY.md).
- **Nothing is sent** — see [PRIVACY.md](../PRIVACY.md).
- **Components stay in sync.** Hooks on the same factory and key follow each other through the
  adapter's `onChanged` event; the `local-storage` adapter also follows other browser tabs.
- **Synchronous and asynchronous backends.** On an asynchronous one a hook renders its initial value
  first and takes the stored value once it has loaded.
- **An entry the library cannot read is not rebuilt**, as far as the adapter reports it — see
  [An entry the library cannot read](../README.md#an-entry-the-library-cannot-read).
- **Values follow `JSON.stringify`**, so a few do not survive it — see
  [Values JSON cannot carry](../README.md#values-json-cannot-carry).

## Versioning

Public API changes follow semver. A change consumers can observe — what the hook returns, when it
re-renders, what lands in storage — is breaking even when the types are untouched. Restoring an
established contract ships as a patch. Owner:
[project overview](../.agents/rules/project-overview.md#versioning).

## Dependencies

One runtime dependency, [`@plq/is`](https://www.npmjs.com/package/@plq/is). Owner:
[project overview](../.agents/rules/project-overview.md#project-overview).
