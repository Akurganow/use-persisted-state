---
description: What this library is, its public API surface, commands, releases, and how scripts compile with TypeScript
trigger: always
tags:
  - overview
  - library
  - versioning
  - typescript
---

## Project Overview

`@plq/use-persisted-state` is a published npm library: a React hook that keeps state in a storage
backend. Its supported API is the package root and the documented storage adapter entry points.
The old adapter paths under `./lib/storages/` remain resolvable, as [packaging](../../docs/packaging.md) describes.

- **Runtime dependencies: `@plq/is` only.** Keep it that way — this package is chosen for being small.
- **Peer:** React >= 19.
- **Node:** >= 24 (`engines`); CI runs the version in `.node-version` and, on Linux only, Node 26.
- **Entry point** is `src/index.ts`. Storage adapters live in `src/storages/`, internal helpers in
  `src/utils/`, and public types in `src/@types/`.
- **`lib/` is build output** produced by `tsc`. Never edit it by hand.
- **`demo/`** is a Vite example app and is not published.

### Commands

| Task | Command |
| --- | --- |
| Install | `npm ci` |
| Test | `npm test` |
| Type check | `npm run typecheck` |
| Lint | `npm run lint` |
| Find copied code | `npm run lint:duplicates` |
| Build | `npm run build` |
| Check the published package | `npm run check:package` (needs `npm run build` first) |
| Demo dev server | `npm run demo` |

`typecheck` is the only gate that type-checks the test suite — Vitest strips types from each file
without checking them, so a type error in a test reaches `main` unnoticed without it. `check:package` packs
a tarball, runs the maintained public and compatibility smoke matrix, then checks the wrapper
declarations, `publint` and `attw`; see [packaging](../../docs/packaging.md).

`npm ci` installs a lefthook pre-commit hook that runs `lint` and `lint:duplicates`. The hook lives in the
clone's shared `.git`, so it runs in every worktree. In a worktree without `node_modules` it cannot find Biome
or jscpd and stops every commit, so run `npm ci --ignore-scripts` there first. That install adds no hook. CI
installs the same way.

### Versioning

Public API changes follow semver. A behaviour change that users can observe — what the hook returns,
when it re-renders, what lands in storage — is breaking even when the type signature is untouched.
Restoring an established contract is the exception: that is a patch fix even though the correction is
observable. Newly incompatible behaviour remains breaking.

Releases are cut automatically from every push to `main`, so merging a pull request into `main` is what publishes.
A push to `next` publishes too: a prerelease such as `4.0.0-next.0`, under the npm dist-tag `next`.
The version comes from the commit messages alone: only `feat`, `feature`, `fix`, `perf`, `revert` and
a declared breaking change earn one, and a push carrying nothing else ends in "No new version to
release" and a green run, so dependency updates cost a no-op rather than a version.

A release that does happen runs `release-it`, which bumps the version in `package.json`, writes
`CHANGELOG.md`, commits both, tags the commit, pushes the branch and the tag back,
publishes to npm over OIDC, and creates the GitHub release. Nobody touches the version or the
changelog by hand; the only human action is merging.

The branch `previous` holds version 2, which gets fixes. It carries its own copies of the
release files, and its versions go to npm under the dist-tag `previous`.

The release loop relies on these invariants:

- `npm.publish` stays off because release-it's npm phase precedes git push. The
  `before:github:release` hook publishes only after the release commit and tag reach origin.
- `scripts/publish-release.mjs` is idempotent. It skips an existing exact version, treats only a 404
  as absent, and fails on every other registry lookup error.
- The `checks` job of `release.yml` runs the checks and holds only `contents: read`. No
  `.release-it.js` hook runs a check, because hooks run with the publish rights.
- The `release` job publishes the `lib/` that the `checks` job built, with
  `npm publish --ignore-scripts`, so nothing rebuilds with the publish rights. No check or build
  runs with the publish rights. The split does not protect `lib/` itself, because the `checks` job's
  dependencies can still change it.
- release-it bumps the version with `npm version`, which runs the `preversion`, `version` and
  `postversion` scripts with the publish rights. `package.json` defines none of them. Do not add
  them.
- The deploy key can bypass the branch ruleset and its pushes start workflows, so the release commit on
  `main` carries `[skip ci]` to prevent a release loop. On `next` it does not, for the reason given in
  `.release-it.js`.
- The workflow stays at `.github/workflows/release.yml`, the filename bound to npm trusted publishing.
- One `.release-it.js` serves `main` and `next`, because `next` is merged into `main`. The file reads
  the branch from `GITHUB_REF_NAME`, which GitHub Actions sets, and without it expects `main`.
- A version counts from a tag, not from `package.json`: from the last stable tag on `main`, and from the
  highest tag of all branches on `next`. Whether a prerelease earns a higher version depends on the last
  stable tag in the history of `next`, so `main` is merged into `next` after each release.
- `git.requireBranch` makes release-it refuse any ref but `main` and `next`, a dry run included. It
  stops accidents only, because a branch carries its own copy of `.release-it.js`. The `npm` environment
  is the real limit: it admits the `release` job, a dry run and a retry included, only from `main`,
  `next` and `previous`.
- `git.tagMatch` makes release-it ignore a tag that does not start with `v` and a digit. Such a tag
  would hide the commits before it from `whatBump`.
- `whatBump` maps breaking notes to major, `feat` and `feature` to minor, and `fix`, `perf`, and
  `revert` to patch; other commit types do not release. Re-measure this ladder before changing it or
  upgrading its release-it plugin or preset.
- The configuration stays in `.release-it.js` because `whatBump` is a function and release-it merges
  this file with `package.json`.

When a release pushed its tag but its npm version or GitHub release is missing, run **Release** with
**retry-current** in GitHub Actions, on the branch of that release. The retry builds the current head of
that branch, so run it before other changes land. If npm lacks the tagged version, the retry publishes
the build as that version. It then creates the GitHub release, if that is missing.

### TypeScript has no stable compiler API

- **`check:package` runs the `tsc` command.** TypeScript 7 ships no stable JavaScript compiler API
  ([announcement](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)). The
  `typescript` package root exports only its version. In 7.0.2 the unstable API under
  `typescript/unstable/*` has no `transpileModule`. `scripts/smoke-consumer.mjs` compiles each ESM
  wrapper with the `tsc` command of this repository, not with the API. No other tool imports this
  repository's `typescript`: Vitest needs none, and `@arethetypeswrong/cli` carries its own
  TypeScript 5.
