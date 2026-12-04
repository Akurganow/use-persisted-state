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

- **A harness reads the rules through a link to the canon, never through a copy.** `.claude/rules`
  is a symlink to `.agents/rules/`. A copy drifts from the canon, and no check compares the two.
  Other files of a harness directory, such as its local state, are not rules, and this rule does
  not cover them.
- **Every Markdown file in the canon is a rule.** A harness that reads the directory loads all of
  them, so a document that is not a rule lives elsewhere, such as `docs/`.
- **A rule opens with YAML front matter** that holds three keys:
  - `description` — one line on what the rule covers;
  - `trigger: always` — the rule is not limited to some tasks;
  - `tags` — the rule's topics.
- **A file name is kebab-case and names what the rule covers.**
- **Other files name rule files by path**, `LAWMAN.md` among them. A change that renames or removes
  a rule, or a heading that a link points at, updates every reference in the same change. No check
  finds a stale one; `git grep` for the file name, and for a renamed heading's anchor, does.
