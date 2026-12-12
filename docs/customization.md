---
title: Customizing for your project
---

# Customizing for your project

CodePilot reads four kinds of customization, each for one project (in the workspace) or for you in every project (in
your home folder):

| What                                  | For                                                        | Run by                                         |
| ------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------- |
| [Instructions](#project-instructions) | Facts and rules the model should always follow             | Sent with every request                        |
| [Prompt commands](#prompt-commands)   | Prompts you reuse                                          | You: `/<name>`                                 |
| [Skills](#skills)                     | How to do a kind of task, with reference files and scripts | The agent, when a task matches; you: `/<name>` |
| [Custom agents](#custom-agents)       | Specialists with their own instructions, tools and model   | The agent hands them tasks; you: `/<name>`     |

You don't have to write them by hand: **`/init`**, **`/create-skill`**, **`/create-agent`** and **`/create-prompt`** ask
the agent to write one with you — see [Creating them with the agent](#creating-them-with-the-agent).

## Where customizations live

|                 | In the project (shared through the repository) | For you, in every project (`~` is your home folder) |
| --------------- | ---------------------------------------------- | --------------------------------------------------- |
| Instructions    | `AGENTS.md`, `.codepilot/rules.md`, …          | `~/.codepilot/rules.md`                             |
| Prompt commands | `.codepilot/prompts/<name>.md`                 | `~/.codepilot/prompts/<name>.md`                    |
| Skills          | `.codepilot/skills/<name>/SKILL.md`            | `~/.codepilot/skills/<name>/SKILL.md`               |
| Custom agents   | `.codepilot/agents/<name>.md`                  | `~/.codepilot/agents/<name>.md`                     |
| MCP servers     | `.codepilot/mcp.json`                          | `~/.codepilot/mcp.json`                             |

CodePilot also reads what you made for other coding agents, so one set of files can serve them all:

| From                               | Skills                                 | Agents                                 | Prompt commands                            |
| ---------------------------------- | -------------------------------------- | -------------------------------------- | ------------------------------------------ |
| Claude Code                        | `.claude/skills/`, `~/.claude/skills/` | `.claude/agents/`, `~/.claude/agents/` | `.claude/commands/`, `~/.claude/commands/` |
| GitHub Copilot                     | `.github/skills/`                      | `.github/agents/*.agent.md`            | `.github/prompts/*.prompt.md`              |
| Codex and other Agent Skills tools | `.agents/skills/`, `~/.agents/skills/` |                                        |                                            |

When two have the same name, the project's wins over yours, and `.codepilot` wins over the other tools' folders.

The agent knows where your home folder and `~/.codepilot` are. It can read files there, and change them only with your
approval — see [Tools](tools.md#your-home-folder).

## Project instructions

CodePilot adds instruction files to every request, so the model follows your conventions without being told each time.
It reads, from the workspace root:

| File                                                           | Typical use                                             |
| -------------------------------------------------------------- | ------------------------------------------------------- |
| `AGENTS.md`                                                    | The common standard for coding agents — recommended     |
| `CODEPILOT.md`                                                 | CodePilot-specific instructions                         |
| `.codepilot/rules.md`                                          | Same, kept out of the root                              |
| `CLAUDE.md`, `.github/copilot-instructions.md`, `.cursorrules` | Reused from other tools, so one file can serve them all |

plus your personal `~/.codepilot/rules.md`, which applies to every project. The empty chat view lists the files in use.
Turn this off with `ai-assistant.context.projectRules: false`.

What to write — short, concrete facts the model cannot guess:

```markdown
# Project notes

- TypeScript, strict mode. Run `npm run lint` and `npm test` before finishing.
- UI components live in `src/components`, one component per file, CSS modules.
- Use `pnpm`, never `npm install`.
- Database access only through `src/db/repo.ts`.
```

Keep it brief: everything here is sent with every request and uses part of the model's context (at most 12,000
characters are included).

## Prompt commands

Save prompts you reuse as Markdown files and run them as slash commands:

- `.codepilot/prompts/<name>.md` in the workspace (share them with your team), or
- `~/.codepilot/prompts/<name>.md` for yourself.

The file name becomes the command: `review.md` → `/review`. Optional front matter:

```markdown
---
description: Review the selected code for bugs and style issues
mode: ask
selection: true
---

Review the attached code. List bugs first, then style issues, with line references.
Focus: $ARGUMENTS
```

| Field         | Meaning                                                                         |
| ------------- | ------------------------------------------------------------------------------- |
| `description` | Shown in the `/` menu (default: the first line)                                 |
| `mode`        | `ask`, `plan` or `agent` — the mode to run in                                   |
| `agent`       | A [custom agent](#custom-agents) to run the prompt as                           |
| `selection`   | `true` attaches the editor selection (or the current file)                      |
| `$ARGUMENTS`  | Replaced by the text typed after the command; if missing, that text is appended |

A prompt file with the same name as a built-in command (`/explain`, `/fix`, `/doc`, `/refactor`, `/tests`) replaces it.
Files ending in `.md`, `.txt` or `.prompt` are read; `review.prompt.md` is `/review`.

## Skills

A skill teaches the agent how to do one kind of task in your project or your way: release the app, write a migration,
fill a PDF form, follow your API conventions. It is a folder with a `SKILL.md` and, if needed, more files the
instructions point to (reference documents, templates, scripts):

```text
.codepilot/skills/
  db-migration/
    SKILL.md
    reference/naming.md
    scripts/new_migration.py
```

```markdown
---
name: db-migration
description: Writes database migrations for this project. Use when adding or changing tables, columns or indexes.
---

# Database migrations

1. Create the file with `python scripts/new_migration.py <name>` (run it from the skill's folder).
2. …

Naming rules are in reference/naming.md.
```

Only each skill's name and description are in the agent's instructions. When a request matches a description, the
agent loads the skill with the `skill` tool, follows it, and reads its other files as it needs them — so you can have
many skills without filling the model's context. Write the description with that in mind: say what the skill does
**and when to use it**, with the words a matching request would contain.

You can also run a skill yourself: `/db-migration add a last_login column` applies it to your request.

| Field                      | Meaning                                                           |
| -------------------------- | ----------------------------------------------------------------- |
| `name`                     | The skill's name and command (default: the folder name)           |
| `description`              | What it does and when to use it — decides when the agent loads it |
| `disable-model-invocation` | `true`: only you run it, with `/<name>`; the agent doesn't see it |
| `user-invocable`           | `false`: not in the `/` menu; only the agent uses it              |

This is the Agent Skills format that Claude Code, GitHub Copilot and Codex use too, so skills written for them work in
CodePilot unchanged.

## Custom agents

A custom agent is a specialist: its own instructions, and optionally its own tools, model and mode. Use one for a job
you hand off often — reviewing changes, investigating a bug, writing tests, updating docs.

```markdown
---
name: reviewer
description: Reviews code changes for bugs, security problems and missing tests. Use after making changes, before finishing.
tools: read_file, grep, glob, list_dir, get_diagnostics
mode: ask
---

You are a careful code reviewer. Look at the changed files and the code that uses them. Report, most serious first:
bugs, security problems, missing tests. For each: the file and line, the problem, and a fix. Don't comment on style.
```

There are two ways to use it:

- **The agent delegates.** In a chat, the agent sees your agents' descriptions and can hand one a task with the
  `run_agent` tool. The custom agent starts with a fresh context, works with its own tools, and returns a report. Its
  tool calls show inside the `run_agent` card, and anything it wants to do that needs approval is asked there. Long
  investigations this way don't fill the main chat's context, which matters most for local models with small
  context windows. Custom agents can't start other agents.
- **You talk to it.** `/reviewer check the auth changes` runs that message as the reviewer: its instructions, tools and
  model, with the chat's history.

| Field             | Meaning                                                                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- |
| `name`            | Its name and command (default: the file name)                                                                         |
| `description`     | What it does and when to use it — the main agent decides from this when to delegate                                   |
| `tools`           | The tools it may use, comma-separated or as a list (default: every tool of its mode). Patterns work: `mcp__github__*` |
| `disallowedTools` | Tools it may not use                                                                                                  |
| `mode`            | `ask` (read-only), `plan` or `agent`. When the main agent delegates, it never gets more than the chat's mode          |
| `model`           | A model id to use instead of the chat's model, e.g. a small fast model for searching                                  |

Tool names: `read_file`, `list_dir`, `glob`, `grep`, `semantic_search`, `find_symbol`, `file_outline`,
`go_to_definition`, `find_references`, `call_hierarchy`, `get_diagnostics`, `edit_file`, `write_file`, `run_command`,
`web_search`, `web_fetch`, `todo_write`, `ask_user`, and MCP tools as `mcp__<server>__<tool>`. The names Claude Code and
GitHub Copilot use (`Read`, `Grep`, `Bash`, `Edit`, `search`, `runCommands`, …) are understood too, so their agent files
work as they are. Every agent can load skills.

## Built-in skills and agents

CodePilot comes with skills and agents for common kinds of work, so the agent has a method for them from the start.
They are ordinary skill and agent files, listed in the `/` menu as _built-in_.

| Skill                | For                                                                                     |
| -------------------- | --------------------------------------------------------------------------------------- |
| `debugging`          | Finding the root cause of bugs, crashes, failing tests and errors, then fixing it       |
| `writing-tests`      | Tests in the project's framework and style: what to cover, how to run them              |
| `refactoring`        | Restructuring code without changing behaviour                                           |
| `code-review`        | Checking a change for bugs, security, error handling and tests                          |
| `security`           | Finding and fixing vulnerabilities; secure coding (with a checklist by area)            |
| `performance`        | Measuring and fixing slowness and memory use (with profilers per language)              |
| `git`                | Commits, branches, conflicts, undoing mistakes and recovering work, safely              |
| `dependency-upgrade` | Upgrading libraries and frameworks with their migration guides                          |
| `documentation`      | READMEs, guides, API docs and code comments                                             |
| `data-analysis`      | Questions about CSV, JSON, Excel, SQLite or log files, answered with scripts            |
| `pdf`                | Reading text and tables, filling forms, merging, splitting, rendering and creating PDFs |
| `browser`            | A headless browser: screenshots, console errors, rendered text, user flows, HTML → PDF  |
| `office-documents`   | Reading Word, Excel and PowerPoint files, converting sheets to CSV, creating them       |
| `database`           | Inspecting schemas, safe queries, migrations; SQLite read-only by default               |
| `api-testing`        | Calling and debugging REST and GraphQL APIs with curl and scripts                       |
| `docker`             | Writing and debugging Dockerfiles and Compose setups                                    |

Some skills come with scripts the agent runs:

| Skill              | Script               | Needs                                                                      |
| ------------------ | -------------------- | -------------------------------------------------------------------------- |
| `pdf`              | `scripts/pdf.py`     | Python and `pymupdf` (or `pypdf`); `pdfplumber` optional for tables        |
| `browser`          | `scripts/browse.mjs` | Node.js and Playwright (`npm i -D playwright`); uses installed Chrome/Edge |
| `office-documents` | `scripts/office.py`  | Python only, for reading; creating files uses `python-docx`, `openpyxl` …  |
| `database`         | `scripts/sqlite.py`  | Python only                                                                |

When a package is missing, the script says what to install and the agent asks you before installing anything.

| Agent         | Does                                                                        | Tools                                              |
| ------------- | --------------------------------------------------------------------------- | -------------------------------------------------- |
| `explore`     | Finds where things are and how code works, and reports with file references | Read-only                                          |
| `reviewer`    | Reviews changes and reports problems                                        | Read-only, plus commands like `git diff` and tests |
| `debugger`    | Investigates a bug to its root cause, fixes it and verifies the fix         | All                                                |
| `test-writer` | Writes and runs tests for given code                                        | All                                                |
| `researcher`  | Answers questions from the web (docs, errors, versions) with sources        | Web and read-only                                  |

Built-in agents never get more than the chat's mode: in Ask mode, the debugger can only investigate.

- **Replace one** with your own file of the same name, e.g. `~/.codepilot/skills/git/SKILL.md` or
  `.codepilot/agents/reviewer.md`. To start from the built-in version, ask the agent to show it (`/git` or the `skill`
  tool), or copy it from the extension's `resources/builtin` folder.
- **Switch some off** with `ai-assistant.agent.disabledBuiltins`, e.g. `["researcher", "data-analysis"]`, or all of
  them with `ai-assistant.agent.builtins: false`.

Each skill and agent adds a line to every request. With a small context window (under 16K tokens) they are listed by
the first sentence of their description only.

## Creating them with the agent

These built-in commands run in Agent mode. The agent asks what you need (and whether it's for this project or for
you), looks at your project and your existing customizations, writes the file, and tells you how to use it:

| Command          | Creates                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------- |
| `/init`          | `AGENTS.md` from a look at your project: commands, layout, conventions (or improves it) |
| `/create-skill`  | A skill, e.g. `/create-skill how we release the mobile app`                             |
| `/create-agent`  | A custom agent, e.g. `/create-agent a reviewer that checks for SQL injection`           |
| `/create-prompt` | A prompt command                                                                        |

Files in `~/.codepilot` are outside your project, so you approve each change there; files in the project follow your
permission mode.

## Project settings file

`.codepilot/settings.json` holds settings meant to be shared through the repository. Currently it supports permission
rules — see [Permissions](permissions.md#sharing-rules-with-a-team).

## Command shell

Pick the shell for agent commands with `ai-assistant.commands.shell` — see [Tools](tools.md#which-shell).

## Settings per workspace

Every CodePilot setting can also be set per workspace (**Preferences: Open Workspace Settings**). For example, a heavier
model for one project:

```json
// .vscode/settings.json
{
  "ai-assistant.models.chat": "qwen3:14b",
  "ai-assistant.permissions.mode": "auto"
}
```
