---
description: Where the agent rules live, what a harness directory may hold, and what counts as a rule
trigger: always
tags:
  - agents
  - rules
  - configuration
---

## Agent Configuration

`.agents/rules/` is the canon of this repository's agent rules. Every rule lives here and is edited
here.

- **A harness directory holds links to the canon, never copies.** `.claude/rules` is a symlink to
  `.agents/rules/`. A directory added for another harness links here the same way: a copy drifts
  from the canon, and no check compares the two.
- **A rule is one Markdown file in the canon.** It opens with YAML front matter that holds
  `description`, one line on what the rule covers, then `trigger: always`, then `tags`. Every rule
  applies to every task; this repository scopes none.
- **A file name is kebab-case and names what the rule covers.**
- **`LAWMAN.md` names rule files by path**, under Read first, Departments and Executor loads.
  Renaming or removing a rule changes those lines in the same change.
