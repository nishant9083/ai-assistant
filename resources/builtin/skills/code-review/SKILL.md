---
name: code-review
description: A checklist for reviewing code changes — your own before finishing, or a diff, pull request or file the user asks about — for correctness, security, error handling, tests and maintainability. Use when reviewing or checking code quality, or to self-review a substantial change.
---

# Code review

## Get the change

- Your own work: `git diff` (and `git diff --staged`), or the files you changed this turn.
- A branch or pull request: `git diff main...HEAD` (use the right base branch), `git log main..HEAD --oneline`.
- Read each changed file around the change, and the callers of changed functions (find_references).

## Check, most important first

**Correctness**

- Does it do what was asked, for every input — including empty, null, very large, duplicate and concurrent ones?
- Off-by-one, inverted conditions, wrong operator, integer/float or timezone mistakes, mutation of shared data.
- Async: missing await, unhandled promise rejection, races, ordering assumptions.
- Do callers still work with the new behaviour, return type or error?

**Errors and edge cases**

- Errors are handled where they can be handled, and otherwise propagated with useful context — never silently
  swallowed.
- Resources (files, connections, locks, timers, subscriptions) are released on every path.

**Security** (load the security skill for anything touching input, auth, files, queries or secrets)

- Untrusted input reaching queries, shell commands, HTML, file paths or deserialization.
- Missing authorization checks; secrets in code, logs or error messages.

**Tests**

- New behaviour and fixed bugs are covered; tests assert real outcomes; existing tests were updated, not deleted.

**Maintainability**

- Clear names, no duplication of existing helpers, follows the project's patterns and boundaries.
- No leftover debug code, commented-out code or unexplained TODOs.

## Report findings

Most serious first. For each: severity (critical / important / minor), `file:line`, the problem with a concrete case
where it fails, and the suggested fix. Separate real problems from questions and optional suggestions. Don't pad the
review with style nits the linter would catch.
