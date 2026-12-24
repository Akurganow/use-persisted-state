---
description: Conventional commits drive the released version; each git action needs its own permission
trigger: always
tags:
  - git
  - commits
  - releases
---

## Git Workflow

### Commits

Commit messages follow Conventional Commits, and here that is load-bearing rather than cosmetic:
`@release-it/conventional-changelog` derives the released version and the changelog directly from
them. A wrong type ships a wrong version to everyone who installs the package.

```
<type>: <summary in present tense, not capitalised, no trailing period>
```

| Type | Effect on the release |
| --- | --- |
| `fix:`, `perf:`, `revert:` | patch |
| `feat:` | minor |
| `BREAKING CHANGE:` in the body | none: the release fails, because 3.0.0 exists |
| `chore:`, `docs:`, `test:`, `refactor:`, `build:`, `ci:` | no release |

Use `feat:` for feature commits. The current release configuration also accepts the non-standard
`feature:` compatibility alias as minor, pending a separate policy decision.

The table is enforced by the `whatBump` in `.release-it.js`, not by the preset's default; see
[project overview](project-overview.md) before changing either.

Use the body to explain **why** the change was made and what it costs. The diff already shows what
changed; it cannot show what you rejected and why.

### Branches

Work on a branch, never directly on `previous`. Names are lowercase and descriptive of the change —
`fix-null-round-trip`, not `fix-1` or `patch-2`.

### Permission is per action

Committing, pushing, opening a pull request and releasing are four separate actions, and each one
needs its own explicit instruction, every time. Being told to commit is not permission to push. Being
told to push is not permission to open a pull request. Being asked to prepare a release is not
permission to publish one.

Anything that lands on `previous` runs the release workflow, so permission to merge is permission to
publish — there is no separate step left to withhold.

When in doubt, stop and ask. An unwanted local commit costs a moment; an unwanted push or publish is
visible to everyone and cannot be quietly undone.
