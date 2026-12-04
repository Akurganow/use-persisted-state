# Agent rules

[`.agents/rules`](.) is the canonical directory of this repository's agent rules. It is the single
source of truth: every rule lives here and is edited here. `.claude/rules` is a symlink to this
directory, so the same entries serve both configuration layouts — add, rename or remove a rule here
and both see it.

## What an entry may hold

An entry is a single Markdown file with a YAML frontmatter block carrying three fields:

- `description` — one line stating what the rule covers; it is what an agent reads to decide whether
  the rule applies.
- `trigger` — `always`, meaning the rule is loaded for every task rather than matched to some.
- `tags` — a short list of topics for lookup.

The body is the rule itself. It states the rule, and where the rule costs something, the reason:
an entry that only commands is replaced by the first agent that cannot see why, so the trade-off
behind it belongs in the text. An entry holds one concern — an unrelated second topic goes in its
own file — and file names are kebab-case and match what the entry covers.

An entry is normative, not aspirational: it describes how this repository works and is kept accurate
as the project changes, and a rule that no longer holds is removed rather than left as a stale
command. For the same reason an entry does not duplicate project knowledge that another document
owns — it points at the owner, as the testing entry points at the test suite's own practice.

[LAWMAN.md](../../LAWMAN.md) names which entries judge which departments of the project, so adding,
renaming or removing an entry that `LAWMAN.md` judges by is a change to both.
