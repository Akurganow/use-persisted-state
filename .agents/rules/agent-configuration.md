---
description: Where the agent rules live, what a harness directory may hold, and what counts as a rule
trigger: always
tags:
  - agents
  - rules
  - configuration
---

## Agent Configuration

`.agents/rules/` is the canon of this repository's agent rules: every rule lives here and is edited
here.

- **A harness directory holds links to the canon, never copies.** A harness directory is one that a
  coding agent's harness reads, such as `.claude/`. `.claude/rules` is a symlink to `.agents/rules/`.
  A copy drifts from the canon, and no check compares the two.
- **A rule is one Markdown file in the canon.** It opens with YAML front matter, by the convention
  every rule here follows:
  - `description` — one line on what the rule covers;
  - `trigger: always` — every rule applies to every task, and this repository scopes none;
  - `tags` — the rule's topics.
- **A file name is kebab-case and names what the rule covers.**
- **Other files name rule files by path**, `LAWMAN.md` among them. A change that renames or removes
  a rule, or a heading that a link points at, updates every reference in the same change. No check
  finds a stale one; `git grep` for the file name does.
