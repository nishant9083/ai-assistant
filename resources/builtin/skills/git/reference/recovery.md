# Undoing things in git

Ask before any command marked **destructive**, and say what it discards.

| Situation                                           | Command                                                                                                                                              |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unstage a file (keep the changes)                   | `git restore --staged <file>`                                                                                                                        |
| Discard uncommitted changes to a file               | `git restore <file>` — **destructive**                                                                                                               |
| Fix the last commit's message (not pushed)          | `git commit --amend -m "new message"`                                                                                                                |
| Add forgotten files to the last commit (not pushed) | `git add <file> && git commit --amend --no-edit`                                                                                                     |
| Undo the last commit, keep its changes staged       | `git reset --soft HEAD~1`                                                                                                                            |
| Undo the last commit, keep changes unstaged         | `git reset HEAD~1`                                                                                                                                   |
| Throw away the last commit and its changes          | `git reset --hard HEAD~1` — **destructive**                                                                                                          |
| Undo a commit that was already pushed               | `git revert <commit>` (makes a new commit; history is kept)                                                                                          |
| Put work aside                                      | `git stash push -m "what"`; back with `git stash pop`                                                                                                |
| Recover a lost commit or deleted branch             | `git reflog` to find its hash, then `git branch rescue <hash>`                                                                                       |
| Recover a dropped stash                             | `git fsck --unreachable \| grep commit`, then `git show <hash>`                                                                                      |
| Stop a merge or rebase in progress                  | `git merge --abort` / `git rebase --abort`                                                                                                           |
| Move commits made on the wrong branch               | `git branch <right-branch>` then `git reset --hard <before>` on the wrong one — **destructive** for the wrong branch, so create the new branch first |
| Remove untracked files                              | `git clean -n` to preview, then `git clean -f` — **destructive**                                                                                     |

After a pushed history rewrite is unavoidable, use `git push --force-with-lease`, never `--force`, and only with the
user's explicit agreement.
