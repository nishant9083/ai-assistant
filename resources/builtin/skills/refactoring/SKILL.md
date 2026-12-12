---
name: refactoring
description: Restructures code safely without changing its behaviour — renaming, extracting functions or modules, removing duplication, simplifying conditionals, splitting large files. Use for refactoring, cleanup, reorganizing code or reducing technical debt.
---

# Refactoring safely

Refactoring changes structure, never behaviour. Keep the two apart: if you find a bug, note it and fix it in a separate
step.

## Before you change anything

1. Read the code and everything that uses it: find_references for each function, class or export you will touch,
   grep for string uses (dynamic imports, reflection, configuration, templates, docs).
2. Make sure there is a safety net: find the tests that cover this code and run them. If coverage is thin, add
   characterization tests that pin down the current behaviour first (see the writing-tests skill).
3. Run the type checker and linter to know the starting state.

## While changing

- Work in small steps, each of which leaves the code compiling and the tests passing. Re-run the checks after each step.
- Prefer mechanical, well-known moves: rename, extract function/variable/module, inline, move, replace conditional with
  lookup or polymorphism, introduce a parameter object, remove dead code.
- Update every reference in the same step: imports, re-exports, tests, documentation, configuration.
- Keep public APIs stable unless asked. If an API must change, update all callers and say so.
- Follow the project's existing patterns; don't introduce a new architecture or library as part of a cleanup.
- Don't mix in formatting-only changes across untouched code: they hide the real change in the diff.

## After

- Run the full relevant test suite, type checker and linter.
- Re-read the diff: behaviour must be identical — same outputs, errors, side effects, ordering and performance
  characteristics.
- Summarize the moves you made and anything you noticed but deliberately left alone.
