---
name: git
description: Safe git workflows — writing commits and messages, branches, resolving merge and rebase conflicts, undoing mistakes and recovering lost work, reading history and blame. Use for any git task or question about the repository's history.
---

# Git

## Ground rules

- Only commit, push, create branches, merge, rebase or change history when the user asked for it.
- Before anything that rewrites or discards (`reset --hard`, `checkout -- .`, `clean -fd`, `rebase`, `push --force`,
  `branch -D`, `stash drop`), show what would be lost and ask first. Prefer reversible alternatives:
  `git stash`, a backup branch (`git branch backup/<name>`), `git revert`, `push --force-with-lease`.
- Never commit secrets (.env, keys, credentials) or large generated files. Check `git status` and `git diff --staged`
  before every commit.
- Commands run non-interactively: never use `-i` (interactive rebase/add) or commands that open an editor; pass
  messages with `-m` and use `GIT_EDITOR=true` or `--no-edit` where needed.

## Looking around

- State: `git status -sb`, `git branch -vv`, `git stash list`.
- History: `git log --oneline --graph -20`, `git log -p -- <file>`, `git log -S "text"` (when a string appeared or
  disappeared), `git blame -L 10,30 <file>`, `git show <commit>`.
- Changes: `git diff` (unstaged), `git diff --staged`, `git diff main...HEAD` (this branch's changes).

## Committing

- Stage deliberately: `git add <paths>` rather than `git add -A` when unrelated changes are present.
- Message: a short imperative subject (≤ 72 characters, e.g. "Fix race in session cache refresh"), a blank line, then
  why the change was made if it isn't obvious. Follow the project's convention if it has one (look at `git log`:
  Conventional Commits like `fix(auth): …`, ticket prefixes, …).
- One logical change per commit.

## Conflicts

1. `git status` lists the conflicted files. Read each conflict with its surrounding code; understand what both sides
   intended (`git log --merge -p -- <file>` shows the commits involved).
2. Resolve by combining both intents — not by blindly taking one side. Remove all conflict markers.
3. Build and run the tests, then `git add <file>` and continue (`git merge --continue` / `git rebase --continue`), or
   abort with `git merge --abort` / `git rebase --abort` if it goes wrong.

## Undoing and recovering

Read [reference/recovery.md](reference/recovery.md) for the right command for each situation (undo the last commit,
unstage, discard a file's changes, recover a deleted branch or a lost commit with the reflog, revert a pushed commit).
