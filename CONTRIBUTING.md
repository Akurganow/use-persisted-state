# Contributing to @plq/use-persisted-state

Thank you for considering a contribution! This document explains how to set up the project, run
the checks, and get a change merged.

By participating you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Getting started

### Prerequisites

- **Node.js** — the version used for development is pinned in [`.node-version`](.node-version).
  `fnm` reads that file. `nvm` does not, so pass the version to `nvm install`. The library itself
  supports Node >= 24.
- **npm** — the repository uses `package-lock.json`, so install with `npm ci`.

### Setup

```sh
git clone https://github.com/Akurganow/use-persisted-state.git
cd use-persisted-state
npm ci
```

`npm ci` also installs a pre-commit hook through [lefthook](https://lefthook.dev). The hook runs
`npm run lint` and `npm run lint:duplicates` and stops the commit when either fails. Both check the files in the
working tree, so a change you have not staged can stop the commit too. If you installed with `--ignore-scripts`,
install the hook with `npx lefthook install`.

The end-to-end tests need the browsers Playwright drives.

Install them, and again after an upgrade of `@playwright/test`:

```sh
npx playwright install chromium firefox webkit
```

On Linux, add `--with-deps` to install their system libraries too.

## Project layout

| Path | Purpose |
| --- | --- |
| `src/index.ts` | Public entry point |
| `src/define-persisted-state.ts` | `definePersistedState`, which detects the backend kind once |
| `src/use-persisted-state.ts` | `usePersistedState`, the hook for a synchronous definition |
| `src/use-async-persisted-state.ts` | `useAsyncPersistedState`, the hook for an asynchronous definition |
| `src/clear-persisted-state.ts` | `clearPersistedState` |
| `src/storages/` | Bundled storage adapters |
| `src/utils/` | Internal helpers |
| `src/@types/` | Public type definitions |
| `__tests__/` | Test suite: Vitest in `unit/`, `integration/` and `functional/`, Playwright in `e2e/` |
| `demo/` | Vite example app (not published) |
| `docs/` | Documentation. For users: [hooks](docs/hooks.md), [storage adapters](docs/storage-adapters.md), [storage format](docs/storage-format.md), [storage API](docs/storage-api.md) and [migration](docs/migrating-to-v4.md). For maintainers: [packaging](docs/packaging.md) and the [published claims](docs/claims.md) |
| `.agents/rules/` | Agent rules — see [agent configuration](.agents/rules/agent-configuration.md) |
| `lib/` | Build output produced by `tsc` — never edit it by hand |
| `esm/`, `storages/` | Hand-written wrappers over `lib/` — see [packaging](docs/packaging.md) |
| `scripts/` | Package checks run by `npm run check:package` |
| `biome-plugins/` | Lint plugins that catch defects reviews kept finding, with their fixtures — see [Lint plugins](#lint-plugins) |

The supported API is the package root and the documented storage adapter entry points. The old
adapter paths under `./lib/storages/` remain resolvable. Changes to them require the
[packaging verification](docs/packaging.md#the-gate). Observable behaviour — what the hook returns,
when it re-renders, what lands in storage — affects consumers even when the type signature is
untouched.

## Development commands

| Task | Command |
| --- | --- |
| Run tests | `npm test` |
| Run one kind of test | `npm run test:unit`, `npm run test:integration` or `npm run test:functional` |
| Run the end-to-end tests | `npm run test:e2e` (needs the browsers from Setup) |
| Run tests in watch mode | `npm run test:watch` |
| Type-check the tests | `npm run typecheck` |
| Lint (Biome) | `npm run lint` |
| Lint and apply safe fixes | `npm run lint:fix` |
| Find copied code (jscpd) | `npm run lint:duplicates` |
| Build the library | `npm run build` |
| Build in watch mode | `npm run build:watch` |
| Check what would be published | `npm run check:package` (needs `npm run build` first) |
| Run the demo app | `npm run demo` |

### Lint plugins

`npm run lint` runs the GritQL plugins in `biome-plugins/` as lint rules. A pattern sees syntax only: it cannot
read the file path or types. To limit a plugin to some paths, list them in its `includes` in `biome.json`. Biome
has no test runner for plugins, so each plugin has a fixture that `npm run lint` checks. To add a plugin:

1. Write `biome-plugins/<plugin-name>.grit`. The file name is the rule name in `lint/plugin/<plugin-name>`.
   `npx biome inspect file <path>` prints the syntax tree of a file, which names the nodes a pattern can match.
   Group an alternation in a regex, as in `r"(?:chrome|browser)"`. Without the group, a longer name such as
   `chromeVersion` matches too.
2. Start each diagnostic message with `<plugin-name>:`. Biome's diagnostic header shows only `plugin`.
3. Register the plugin under `plugins` in `biome.json`. If you limit it with `includes`, add the fixture's path
   to that `includes` list too.
4. Write `biome-plugins/fixtures/<plugin-name>.ts` with a part that fires and a part that stays quiet.
   Biome lints the fixture but nothing compiles or runs it.
5. Put `// biome-ignore lint/plugin/<plugin-name>: <reason>` above each line that should fire.

If the plugin stops firing on a suppressed line, Biome reports the suppression as unused. That report is a
warning, and `npm run lint` runs `biome check --error-on-warnings`, so the warning fails it. Any other Biome
warning fails `npm run lint` too, including a warning that a Biome upgrade adds. `npm run lint:fix` reports the
warning and exits 0. If the plugin fires on the quiet part, its own error fails `npm run lint`.

An unused suppression in a fixture means that the plugin did not fire on that line. Check these, from the configuration to the pattern:

1. The plugin is registered under `plugins` in `biome.json`.
2. The plugin's `includes`, if it has one, lists the fixture.
3. The name after `lint/plugin/` matches the plugin's file name.
4. The pattern still matches the line.

### Duplicate check

`npm run lint:duplicates` runs [jscpd](https://github.com/kucherenko/jscpd) over the whole repository and
fails on any clone it finds. A clone is code of 5 or more lines and 50 or more tokens that appears in two or
more places. These are jscpd's default sizes.

To fix a clone, move the shared code into one place: a utility in `src/utils/`, or a test helper where
[the testing rule](.agents/rules/testing.md#where-a-test-goes) puts shared fixtures. Move only code that
expresses one policy and changes together, as [DRY](.agents/rules/code-design-best-practices.md#dry) in the
design rules says. A test helper sets up or acts, and the test asserts: a helper holds no `expect` and no
value that the test checks. A helper may return what it observed, so the test can assert it.

`.jscpd.json` holds the configuration. These stay out of the check:

- `package-lock.json` and `CHANGELOG.md`, because npm and release-it write them.
- Test code that repeats other test code, between `// jscpd:ignore-start` and `// jscpd:ignore-end`. This
  covers a test or a test component whose setup, steps, assertions or table of cases repeat another's. It
  applies only when a helper for them would break the helper rule in the paragraph above. One example is
  a test that ends the way an earlier test ends. Each copy keeps its own code, so a test reads without a
  jump to a helper.

Add an exception only with the maintainer's agreement, and write its reason in the list above.

One copy of repeated test code stays unmarked, so the check still sees it, and every other copy gets the
markers. The first of these rules that fits picks the unmarked copy:

1. In one file, the first copy stays unmarked.
2. Across files, the copy in the file whose path sorts first stays unmarked.

A comment above each pair of markers names the unmarked copy. It quotes the test title or names the component.
It adds the file when the copy is in another file. Keep the quoted title on one line, so `git grep` finds it.

When you rename the unmarked copy, `git grep` its old name and update the comments. When you delete it, the
rules above pick a new unmarked copy among the rest. Move the markers off that copy, and update the comments.

## Testing

Tests live in `__tests__/`. Vitest with React Testing Library runs the kinds in
`unit/`, `integration/` and `functional/`. The Playwright tests in `e2e/` run the built package in real browsers.
[The testing rule](.agents/rules/testing.md#where-a-test-goes) says where a new test goes.
In the unit and integration kinds, web storage is jsdom's own. In the unit kind, extension storage is the fake in
`__tests__/helpers/webextension-storage-fake.ts`.

Guidelines:

- Add or update tests for every behaviour change, and make sure each test can actually fail for
  the reason it claims to check.
- Cover both the synchronous and the asynchronous storage paths — they are separate
  implementations with separate failure modes.
- Drive hooks with `renderHook`; wrap state updates and async work in `act`.
- Clean up between cases: some adapters keep module-level listener registries, so state can leak
  across tests.

## Commit convention

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/),
and here that is load-bearing rather than cosmetic: the release tooling
(`release-it` with `@release-it/conventional-changelog`) derives the released version and the
changelog directly from commit messages. **A wrong type ships a wrong version to everyone who
installs the package.**

```
<type>: <summary in present tense, not capitalised, no trailing period>
```

| Type | Effect on the release |
| --- | --- |
| `fix:`, `perf:`, `revert:` | patch |
| `feat:` | minor |
| `BREAKING CHANGE:` in the body/footer | major |
| `chore:`, `docs:`, `test:`, `refactor:`, `build:`, `ci:` | no release |

Use `feat:` for feature commits. The current release configuration also accepts the non-standard
`feature:` compatibility alias as minor, pending a separate policy decision.

Use the body to explain **why** the change was made. The diff already shows what changed.

## Branches

| Branch | What it holds | npm dist-tag |
| --- | --- | --- |
| `main` | The released version. Every push to it can release. | `latest` |
| `dev` | Fixes and features for the next release of the current major version | none |
| `next` | The next major version. Every push to it can release a prerelease such as `4.0.0-next.0`. | `next` |
| `prev` | Fixes for the previous major version | `prev` |

One pull request takes the work on `dev` to `main` for a release, and the work on `next` for a new major
version. Merge it with a merge commit, so the release sees each commit. After each release from `main`, merge
`main` into `next` with a merge commit too. Until then, the prereleases from `next` can get a version that is
too low.

A new major version changes what the branches hold, not their names. When 4.0.0 is released, `dev` moves to
version 4, `next` to version 5 and `prev` to version 3. Version 2 then gets no more fixes. Update
the [Versions](README.md#versions) table in the same release.

## Proposing a change

1. **Open an issue first** for new features or behaviour changes, so the approach can be discussed
   before you invest time in an implementation. Small fixes can go straight to a pull request.
2. **Fork and branch.** Branch off `dev`, or off `next` for a breaking change. For a fix of the previous major
   version, branch off `prev` and follow the `CONTRIBUTING.md` of that branch, because its checks differ.
   Use a lowercase, descriptive name — for example, `fix-null-round-trip`, not `patch-2`.
3. **Make the change.** Keep pull requests focused on a single concern. Do not add runtime
   dependencies — the package deliberately has exactly one (`@plq/is`) and is chosen for being
   small. Do not edit `lib/` (build output) or `CHANGELOG.md` (generated on release), and do not
   bump the version in `package.json` — releases handle both.
4. **Verify locally:** `npm run lint`, `npm run lint:duplicates`, `npm run typecheck`, `npm test` and
   `npm run build` must all pass. CI runs those five on Linux, macOS and Windows for every pull request, and
   `npm run check:package` on the build output. For published-path or compatibility changes, run
   `npm run build` followed by `npm run check:package` in clean checkouts of both the base and changed
   revisions; `tsc` does not remove stale ignored `lib/` files. Add an explicit
   `scripts/smoke-consumer.mjs` case for every compatibility or deep-import specifier affected.
5. **Open the pull request** against the branch you started from and fill in the template. Keep
   the title in the Conventional Commits format, because a release takes its version from the
   highest type among the commits since the last stable release.
6. **Update documentation** (README, `docs/`) when the public API or observable behaviour changes.

## Releases

Releases are cut automatically. Every push to `main` runs the GitHub Actions **Release** workflow,
which runs `release-it`: the version and changelog are derived from the conventional commit history.
It bumps the version in `package.json`, writes `CHANGELOG.md`, commits both back to `main`, tags
them, publishes to npm and opens a GitHub release. Merging a pull request into `main` is therefore
what publishes it, which is why the [commit types](#commit-convention) matter. Contributors never need to
publish anything — and should never edit the version or the changelog by hand, since the release owns both.

A push to `prev` releases version 2 in the same way, under the npm dist-tag `prev`, so `latest` stays
on the version from `main`. No breaking change can ship there, because 3.0.0 exists.

A push to `next` releases a prerelease under the npm dist-tag `next`. To install it, run
`npm install @plq/use-persisted-state@next`. The same commit types earn it. The first one takes the version
that the commits since the last stable release earn, such as `4.0.0-next.0`. Each later one raises the last
number, unless its commits earn a higher version, which then starts at `next.0`. The release from `main`
counts from the last stable version and drops the suffix.

A push whose commits earn no version — dependency bumps, documentation, CI — finishes green having
done nothing, and its log reads `No new version to release`. The line above it renders a changelog
heading containing `null`, as in `## [null](compare/v1.0.0...vnull)`. That is the changelog plugin
formatting a heading before the run decides there is no version; nothing is written and nothing is
published. It is noise in the log, not a symptom.

The workflow can also be started by hand from the Actions tab. With `dry-run` it prints what a release would
do and runs none of the checks. With `retry-current` it finishes a release whose tag was pushed but whose npm
version or GitHub release is missing. A retry builds the current head of the branch, so run it before other
changes land. Start it on `main`, on `next` for a prerelease, or on `prev` for version 2. The `npm`
environment refuses any other ref.

## Reporting bugs and security issues

- Bugs and feature requests: use the [issue templates](https://github.com/Akurganow/use-persisted-state/issues/new/choose).
- Security vulnerabilities: **do not open a public issue** — see [SECURITY.md](SECURITY.md).
