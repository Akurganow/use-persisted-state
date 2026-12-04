# Published claims

What `@plq/use-persisted-state` promises its consumers. Each claim is what the package holds itself
to and what a change is measured against: narrowing one is a breaking change, and widening one is a
promise from the moment it ships. The CI fence exercises less than this document claims — where it
does, the claim says so.

## Supported versions

- **React >= 16.8**, the release that added Hooks — `peerDependencies` in
  [`package.json`](../package.json). CI exercises React 19 only, so the rest of the range is a
  promise the fence does not test: a regression on an older supported React is a bug, not a
  supported-version change.
- **Node >= 16** — the `engines` field in [`package.json`](../package.json). This governs installing
  and running the package, not developing it: development uses the version pinned in
  [`.node-version`](../.node-version).
- **Browsers and extension environments** that provide the storage a chosen adapter wraps: Web
  Storage for `local-storage` and `session-storage`, `browser.storage` or `chrome.storage` for the
  extension adapters. The library targets browser environments; server-side rendering needs the
  precautions in [README.md](../README.md#server-side-rendering).

## Supported entry points

- The package root, `@plq/use-persisted-state`.
- The documented storage adapter entry points, `@plq/use-persisted-state/storages/*`.

Both resolve under CommonJS and ES module resolution with correct types for each. The legacy
`./lib/*` and compatibility `./src/*` paths remain resolvable, but being resolvable is not a
promise: the supported surface is the two entries above. The full map, and the rule it follows, is
in [packaging](packaging.md).

## Storage behaviour

- **One entry per factory.** All keys of one `createPersistedState(name, storage)` factory live in a
  single storage entry, `persisted_state_hook:<name>`, holding a JSON object with one property per
  key. Every write replaces the whole entry.
- **Strings, unencrypted.** Backends only ever see `JSON.stringify` output as plain strings; the
  library never encrypts, transforms or hides what it writes. Anything persisted is readable by any
  code on the same origin or extension context.
- **Sends nothing.** The library contains no network code and reports to no one — see
  [PRIVACY.md](../PRIVACY.md).
- **Sync across components.** Components using the same factory and key stay in sync through the
  adapter's `onChanged` event; with the `local-storage` adapter, changes propagate across browser
  tabs. The contract an adapter implements is [storage-api.md](storage-api.md).
- **Synchronous and asynchronous backends.** Both are supported, by the synchronous and the
  asynchronous factory respectively. On an asynchronous backend a hook renders its initial value
  first and updates once the stored value has loaded.
- **Unreadable entries are preserved.** An entry that will not parse, or parses to something other
  than a JSON object, is never rebuilt: the hook mounts on its initial value, a setter keeps the
  value in memory and then throws (synchronous) or rejects (asynchronous), and `clear()` removes the
  entry so writing can resume.
- **What JSON cannot carry.** `undefined` is omitted from the entry; `NaN` and the infinities are
  written and read back as `null`. This follows from `JSON.stringify` and no adapter repairs it.

## Versioning

Public API changes follow semver. A behaviour change consumers can observe — what the hook returns,
when it re-renders, what lands in storage — is breaking even when the type signature is untouched;
restoring an established contract is the exception and ships as a patch. The detailed rules are in
[project-overview](../.agents/rules/project-overview.md#versioning).

## Dependencies

The package has exactly one runtime dependency, [`@plq/is`](https://www.npmjs.com/package/@plq/is),
chosen for being small. Adding a runtime dependency is a change to this claim, not an implementation
detail.
