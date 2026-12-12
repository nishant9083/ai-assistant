---
name: dependency-upgrade
description: Upgrades libraries, frameworks, language versions or tools safely — reading changelogs and migration guides, updating code for breaking changes, and verifying. Use when asked to update, upgrade or migrate dependencies, fix a vulnerable package, or move to a new major version.
---

# Upgrading dependencies

Only change dependencies when the user asked for it.

## Plan

1. Find what is installed and what is available: `npm outdated`, `pip list --outdated`, `cargo outdated`,
   `go list -m -u all`, `dotnet list package --outdated`, `bundle outdated`, `composer outdated`. Note which upgrades
   are major versions.
2. For each major upgrade, read the release notes, changelog and migration guide (web_fetch the official ones) for every
   version in between. List the breaking changes that affect this project: grep the code for the changed APIs,
   options and imports.
3. Check peer dependencies and the required language/runtime version.
4. Order the work: one package (or one tightly coupled group, like a framework and its plugins) at a time; patch and
   minor upgrades first, majors separately.

## Upgrade

- Start from a clean working tree and a passing build and test run, so failures can be attributed.
- Use the package manager to change versions (it updates the lock file): `npm install pkg@^5`, `pnpm up`,
  `poetry add pkg@^5`, `uv add`, `cargo update -p`, `go get pkg@v5`. Don't hand-edit lock files.
- Apply the migration guide's changes; prefer official codemods when the project provides them.
- Build, type-check, lint and run the tests after each package. Read deprecation warnings: they are next version's
  breaking changes.

## Report

What was upgraded (from → to), the code changes each needed, what you verified, and anything deferred (with the reason,
e.g. a breaking change that needs a decision).
