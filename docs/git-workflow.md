# CourseCue Git workflow

Keep `main` green and releasable. One task gets one short-lived branch and
one pull request. GitHub squash-merges the PR into a single commit on main,
so the whole PR must be safe to review, release and revert as one change.

## Protect main

The repository owner should enable squash merging and protect `main` in
GitHub. Require a pull request, owner approval, passing required checks on
the current base and resolved conversations. Dismiss stale approvals after
changes. Block direct pushes, force pushes, deletion and bypasses.
Muse reviews architecture. The implementer opens the PR and stops.
The owner approves and merges.

## Start a task

Check `git status --short` and preserve unrelated work. Fetch before branching.
Use a lowercase prefix and a short hyphenated description. Choose `feat/`,
`fix/`, `docs/`, `chore/` or `test/` according to the task.

```sh
git fetch origin
git switch --no-track -c docs/agents-workflow origin/main
```

Aim for fewer than 200 substantive lines across the entire PR. If the change
needs more, stop before coding and propose a sequence of independently
releasable PRs. Land prerequisites first. Ask when scope or architecture is
unclear. Obtain approval before adding dependencies.

## Build a reviewable history

1. Give each commit one purpose. Commit dependencies before their callers.
   Keep refactors and formatting separate from behavior changes. Every
   commit must build and pass tests.
2. Commit tests with the logic they cover. A separate test commit is only
   for test infrastructure or previously untested existing behavior.
   Explain that exception in the PR.
3. Inspect `git diff`. Stage named paths or use `git add -p`. Review
   `git diff --staged` and run `git diff --staged --check`. Never blindly
   run `git add .`. Keep secrets out of commits and logs.
4. Use Conventional Commits with an imperative subject of at most 72
   characters, such as `fix(sync): preserve dismissed assignments`.
   Add a short body when the reason needs explanation. Put details in the PR.

## Refresh the base and verify

Fetch again before the PR. Run `git rev-list --left-right --count origin/main...HEAD`.
The first count is commits unique to main. If zero, skip rebase. If main
advanced, review the incoming changes and run `git rebase origin/main`
on your own task branch. Resolve conflicts, stage each resolved path and
run `git rebase --continue`. Use `git rebase --abort` if a resolution needs
a scope decision. Never rewrite a shared branch.

Verify the final commit after any rebase. Repeat verification after further
changes. Run the project checks requested for the task. For a full check,
use the [root command list](../AGENTS.md#commands). Inspect the complete PR
with `git diff origin/main...HEAD` and `git diff --check origin/main...HEAD`.
Confirm a clean working tree. Record exact commands, exit codes and output,
including warnings and failures. Redact secrets and label any redactions.

Push a new branch with `git push -u origin HEAD`. Use `git push` for subsequent
commits. Only after rebasing your own published branch, inspect the remote
tip for unexpected work and use `git push --force-with-lease`. Never use
plain `--force`. If the lease fails, stop and inspect the remote changes
with the other contributor before trying again.

## Open the PR and hand off

Target `main`. Write the title as the future Conventional Commit squash
subject. Include all five sections in the description.

- **Problem** — Who is affected and what fails or is missing?
- **Change** — What changed and which behavior or files should reviewers inspect?
- **Alternatives rejected** — What other approach did you consider and why decline it?
- **Verification** — Include exact commands and output from the final revision.
- **Risk and rollback** — What could fail, how would you notice and how can you recover?

Check the base, head, file list and rendered description. Share the link
and stop for review. If main advances during review, refresh the branch
as above and rerun verification before approval. The owner squash-merges
after approval and green checks, confirms main is green and deletes the
merged task branch. Never push to main.

## GitKraken Desktop

1. Fetch and locate `origin/main` in the graph. Create and check out the
   task branch at that commit. Confirm the branch name before editing.
2. In the working directory view, stage individual files or hunks. Inspect
   the staged patch, enter the Conventional Commit subject and commit.
3. Fetch and inspect the graph. Only if main advanced, drag the task branch
   onto `origin/main` and choose **Rebase**. Resolve conflicts and continue.
4. Run verification in the terminal. Push the task branch. For a published
   branch you rebased, confirm the safe push uses a lease or use the explicit
   terminal command above. See [GitKraken guidance](https://help.gitkraken.com/gitkraken-desktop/clean-up-agent-commits/).
5. Open a pull request from the task branch to `main`. Complete the five
   sections, inspect the GitHub diff and hand the link to the owner.

## If main goes red

Pause unrelated merges. Notify the owner with the failing check, commit
and reproduction steps. Compare with the last green revision and rerun a
suspected transient failure. Keep required checks enabled.

If a regression is confirmed, open a small recovery PR from latest main.
Revert the offending squash commit with `git revert <sha>` when safe.
If reverting would lose data or break later changes, submit a focused
forward fix with a regression test. Correct applied migrations with a new
migration. The owner reviews and squash-merges the recovery PR. Resume
other merges once main passes. Refresh affected branches and verify again.
