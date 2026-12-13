---
title: Permissions
---

# Permissions

CodePilot decides, for every tool call, whether it may run, must ask you, or is blocked. Switch the mode with the
permission picker in the chat or `ai-assistant.permissions.mode`.

## Permission modes

| Mode                 | Reads & searches | File edits                 | Commands                          | Web pages                | Other (e.g. MCP)         |
| -------------------- | ---------------- | -------------------------- | --------------------------------- | ------------------------ | ------------------------ |
| **Manual** (default) | run¹             | ask                        | ask                               | ask                      | ask                      |
| **Auto**             | run              | run (inside the workspace) | run if judged safe, otherwise ask | search runs, fetch asks  | ask                      |
| **Custom**           | run              | ask unless a rule allows   | ask unless a rule allows          | ask unless a rule allows | ask unless a rule allows |

¹ Set `ai-assistant.permissions.autoAllowReads` to `false` to approve reads too in Manual mode.

### How Auto mode judges commands

1. A built-in classifier recognizes common safe commands (builds, tests, linters, `git status`/`diff`/`log`, listing
   and reading files, …) and dangerous ones (deleting files, `git push`/`reset`, installing packages, downloads,
   `sudo`, piping into a shell, …).
2. Commands it can't place are checked by a model (`ai-assistant.models.utility`, or the chat model) when
   `ai-assistant.permissions.modelClassifier` is on. When off, such commands ask.
3. Anything dangerous or uncertain asks you.

## Approving

When an action needs approval, the tool card shows what will happen — the diff of an edit, the exact command, or the
arguments — and offers:

| Button                    | Effect                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------ |
| **Allow**                 | Run this once                                                                                    |
| **Allow … for this chat** | Run this and similar actions (e.g. _commands starting with `npm test`_) for the rest of the chat |
| **Always**                | Save the rule to your workspace settings (`ai-assistant.permissions.allow`)                      |
| **Deny…**                 | Refuse, optionally telling the agent what to do instead                                          |

## Rules

Rules work in every mode and are checked first. Order: **deny** beats **ask** beats **allow**.

```json
"ai-assistant.permissions.allow": ["run_command(npm test*)", "run_command(npm run lint*)", "edit_file(src/**)"],
"ai-assistant.permissions.ask":   ["run_command(git commit*)"],
"ai-assistant.permissions.deny":  ["run_command(git push*)", "read_file(**/.env*)", "mcp__github__delete_*"]
```

| Pattern                                | Matches                                                             |
| -------------------------------------- | ------------------------------------------------------------------- |
| `read_file`                            | every call of the tool                                              |
| `edit_file(src/**)`                    | paths, as globs relative to the workspace (`**`, `*`, `?`, `{a,b}`) |
| `run_command(npm test*)`               | commands, with `*` as wildcard                                      |
| `web_fetch(https://docs.python.org/*)` | URLs                                                                |
| `mcp__github__*`                       | tool names may contain `*`                                          |
| `*`                                    | every tool                                                          |

### Sharing rules with a team

Put rules in `.codepilot/settings.json` at the workspace root; they are added to the ones in your settings:

```json
{
  "permissions": {
    "allow": ["run_command(npm test*)", "run_command(npm run build*)"],
    "deny": ["run_command(git push*)"]
  }
}
```

## Protected files

Changing these always asks, whatever the mode (an explicit rule can still allow or deny them):

- `.env` and `.env.*` files, keys and certificates (`*.pem`, `*.key`, `*.p12`, …), SSH keys
- `.git/` internals, CI workflows (`.github/workflows/`)
- `.codepilot/settings*` and `.vscode/settings.json` (they can contain permission rules)
- files or folders named `secret(s)` or `credential(s)`

Reading environment files, keys and credentials asks as well.

The agent's own [scratch folder](tools.md#scratch-folder) is the exception the other way round: reading and writing
there never asks, because it is outside your project.

## Undo

Before the agent changes a file in your project, CodePilot saves the original. Each turn that changed files ends with a checkpoint bar
listing them; **Undo** restores everything that turn changed. See [Chat](chat.md#undo).
