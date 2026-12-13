---
name: documentation
description: Writes and updates documentation — READMEs, guides, API references, code comments and docstrings, architecture notes, changelogs — that is accurate, concise and organized for its readers. Use when asked to document code or a project, write a README or guide, or update docs after a change.
---

# Writing documentation

## Know the reader and the facts

- Decide who reads it and what they need to do: a new user getting started, a developer calling an API, a contributor
  changing the code, an operator running it.
- Every fact must come from the code or from running it: read the code, configuration and scripts; run the commands
  you document when you can. Never document a flag, option or behaviour you haven't confirmed.
- Follow the project's existing docs: their location, tone, headings, and formatting conventions.

## README

In this order, as far as it applies: what the project is and why (two or three sentences), requirements, install,
a minimal working example, configuration, common tasks, how to develop and test, and where to get help or the license.
Commands must be copy-pasteable and in the order they're run.

## Guides and references

- Lead with the task or the answer; put background after.
- One topic per section, headings that say what's in them, short paragraphs, numbered steps for procedures, tables
  for options.
- Show real, tested examples with their expected output.
- Document defaults, limits, errors and what happens on failure.

## Code comments and docstrings

- Use the language's convention (JSDoc/TSDoc, Python docstrings in the project's style, Javadoc, rustdoc, XML docs).
- Describe what a function does, its parameters, return value, errors and side effects — the contract — not a
  line-by-line paraphrase of the code.
- Comment why something non-obvious is done (a workaround, a constraint, a performance reason), not what is obvious.

## Keep it current

When code changes, update the docs that describe it in the same change: search the docs for the changed names
(grep). Remove documentation of things that no longer exist. Add user-visible changes to the changelog if the project
keeps one.
