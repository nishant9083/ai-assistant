---
title: Customizing for your project
---

# Customizing for your project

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
| `selection`   | `true` attaches the editor selection (or the current file)                      |
| `$ARGUMENTS`  | Replaced by the text typed after the command; if missing, that text is appended |

A prompt file with the same name as a built-in command (`/explain`, `/fix`, `/doc`, `/refactor`, `/tests`) replaces it.
Files ending in `.md`, `.txt` or `.prompt` are read.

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
