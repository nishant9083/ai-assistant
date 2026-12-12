---
name: writing-tests
description: How to write good unit and integration tests in the project's existing framework and style — what to cover, how to structure tests, and how to run them. Use when adding tests, testing new or changed code, writing a regression test for a bug, or fixing flaky tests.
---

# Writing tests

## Learn the project's way first

- Find existing tests near the code: glob `**/*.test.*`, `**/*.spec.*`, `**/test_*.py`, `**/*_test.go`, `tests/`.
- Identify the framework and conventions from them and from the configuration (jest/vitest config, pytest.ini or
  pyproject.toml, `Cargo.toml`, `go.mod`): file naming and location, fixtures and helpers, how mocks are made, assertion
  style.
- Find the command that runs the tests (package.json scripts, Makefile, CI workflow) and how to run a single test file.
- Follow what exists. Don't add a new test framework or assertion library.

## Decide what to test

Test the behaviour callers rely on — the public contract — not private details:

- The main cases: typical input gives the expected output or effect.
- Boundaries: empty, one, many; zero, negative, maximum; first and last; empty strings, unicode.
- Invalid input and error paths: the right error is raised or returned, nothing is half-done.
- State and side effects: what gets written, sent or changed — and what must not be.
- For a bug: a regression test that reproduces it exactly.

## Write them well

- One behaviour per test, named for what it checks: `returns empty list when no orders match`.
- Arrange – act – assert, with only the setup this test needs. Build test data with small helpers rather than large
  shared fixtures.
- Assert on specific values, not just "no error" or "truthy".
- Keep tests independent and deterministic: no reliance on test order, real time (inject or freeze clocks), randomness
  (fix seeds), network or the developer's machine. Use temporary directories for files.
- Mock only at the boundaries you don't own (network, external services, time); prefer real objects for the code under
  test.

## Run and check

- Run the new tests and make sure they pass. Then check they can fail: break the behaviour briefly (or reason about it)
  — a test that can't fail is useless.
- Run the surrounding test file or suite to make sure nothing else broke.
- Never make a test pass by weakening its assertion or skipping it. If a test shows the code is wrong, report the bug.

## Flaky tests

Find the source of non-determinism (time, ordering, shared state, async waits, network), and remove it. Don't add
sleeps or retries to hide it.
