---
name: debugging
description: A systematic method for finding and fixing the root cause of bugs, crashes, failing tests, wrong output and error messages. Use when something is broken, a test or build fails, or behaviour differs from what is expected and the cause is not obvious.
---

# Debugging

Work through these steps in order. Skipping to a fix before you understand the cause is the most common way to waste
time and leave the real bug in place.

## 1. Get the facts

- The exact error message, stack trace, exit code, failing test name, and the input that triggers it.
- What was expected, what happened instead, and since when (`git log --oneline -15`, `git diff` for recent changes).
- Where it happens: which environment, which command, every time or sometimes.

## 2. Reproduce it

- Run the failing test or command yourself and see the failure. Run only that test (e.g. `npx jest path -t "name"`,
  `pytest path::test_name -x`, `go test ./pkg -run TestName`, `cargo test name`).
- If there is no test, write the smallest script that triggers it, in the scratch folder.
- If it doesn't reproduce: compare environments (versions, configuration, environment variables, data). Don't guess
  a fix for a failure you can't see; report what you tried.

## 3. Read the evidence

- Read the stack trace from the top frame that is in project code (not library code). Open that line and the
  lines before it.
- Read the whole error message: it often names the exact value, file or key that is wrong.
- Check the diagnostics (get_diagnostics) for type errors near the failure.

## 4. Isolate the cause

- Form one hypothesis at a time ("`user` is undefined because the cache returns the old shape"), and test it: read the
  code that produces the value, add a temporary log or assertion, or run a small experiment.
- Narrow down by halving: comment out or bypass half of the path, or bisect history with `git bisect` when it used to
  work.
- Follow the data backwards from where it is wrong to where it was last right.
- Typical causes: wrong assumption about input shape or null, off-by-one, async ordering (missing await, race),
  stale cache or state shared between tests, wrong configuration or environment, version mismatch, encoding or
  timezone, path differences between operating systems.

## 5. Fix the cause

- Change the code that is actually wrong, with the smallest correct change. A guard that hides the symptom (`?.`,
  `try/catch`, a retry) is only right when the situation is genuinely expected.
- Check other places with the same pattern (grep, find_references): the same bug is often repeated.

## 6. Verify

- Re-run the reproduction: it must pass now. Run the related tests and the type checker/linter.
- Add a regression test that fails without the fix, when the project has tests.
- Remove temporary logs and debugging code.

## Report

The cause (with `file:line`), the fix, how you verified it, and anything you could not verify.
