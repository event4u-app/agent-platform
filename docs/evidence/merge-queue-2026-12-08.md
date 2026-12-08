# Merge queue for `main`: evaluation (roadmap step 3.3)

Roadmap: `agents/roadmaps/archive/road-to-ci-that-runs-what-changed.md` (archived; the archive folder is local), step 3.3.
Question: should `main` use GitHub's merge queue, so the full platform run
happens once per merge group instead of once per push to `main`?

**Recommendation: not now.** Enabling it is a repository setting only the owner
can change; this page gives the facts for that decision and the order of steps
if the answer is yes. Nothing in this pull request turns it on.

## Facts (2026-12-08)

| # | Fact | Evidence |
|---|---|---|
| M1 | `main` has no branch protection and no ruleset: no check is required to merge, not even `Platform result`. | `gh api repos/event4u-app/agent-platform/branches/main/protection` → 404 "Branch not protected"; `…/rulesets` → `[]` |
| M2 | A merge queue only works with required checks (a ruleset or branch protection with "require merge queue" and required status checks), and the required workflows must run on the `merge_group` event. `ci.yml` has no `merge_group` trigger. | GitHub docs, "Managing a merge queue"; `.github/workflows/ci.yml` `on:` |
| M3 | 54 pull requests merged from 2026-11-30 to 2026-12-08, unevenly: 19 on 2026-12-07, 2 on 2026-12-06. | `gh pr list --state merged --limit 100` grouped by day |
| M4 | A push run on `main` takes 1.5 to 3 hours, and most of it is the macOS queue: in run 47979000451 (started 03:27 UTC) the Windows jobs started within 3 minutes, the first macOS job after 78 minutes, the last one after 97 minutes. | `gh run view 47979000451 --json jobs` |
| M5 | macOS runners were stuck for hours on 2026-12-07/08 (likely a minutes or spending limit). | the lane brief; the cancelled and multi-hour push runs of 2026-12-07 |
| M6 | A run on `main` that goes red today blocks nobody: the next pull request merges anyway, and the nightly run checks everything again. | M1; `ci.yml` schedule |

## What a merge queue would change

1. **Every merge would wait for the queue's run.** The run that gates a merge
   group is a full run (it stands in for the push to `main`), so it includes the
   macOS jobs. With M4 that is 1.5 to 3 hours per group before anything lands,
   and with M5 it can be indefinite. That makes macOS jobs *required* in
   practice, which the lane rules forbid ("never make a macOS job required").
2. **The saving is small at this volume.** Batching helps when several pull
   requests wait at once. On a 19-merge day groups of 3 to 5 would replace
   about 19 full runs by 4 to 6; on a 2-merge day it saves nothing. The
   `concurrency` change of step 1.1 already removed the larger waste (superseded
   pull request runs).
3. **It changes the safety model.** Today a red `main` is information (M6).
   With required checks it becomes a gate, which is a good thing on its own,
   but it should be decided as a gate, not arrive as a side effect of batching.

## Options

| Option | Effect | Cost |
|---|---|---|
| A. Leave as is (recommended now) | Full run per push to `main`, never cancelled. | Runner minutes on busy days. |
| B. Merge queue, Linux-only group run | The queue's run uses the pull-request platform rule (Linux unless platform-sensitive); push to `main` and the nightly run stay full. | Required checks needed (M1/M2); saves pull-request reruns of a stale base, not full runs. |
| C. Merge queue, full group run | What step 3.3 asked for. | Makes macOS gating (item 1). Not acceptable while M5 holds. |
| D. Coalesce pushes to `main` instead | `concurrency: group: ci-main, cancel-in-progress: false` for pushes: a running full run continues, and of the pushes waiting behind it only the newest runs (GitHub replaces a pending run in the same group). | No setting, no required checks; a commit in the middle is never checked alone (the later run covers it cumulatively). Reverses step 1.1's "a group of one" for pushes, so it needs the owner's yes too. |

## If the owner chooses B (or later C)

1. Add `merge_group:` to `ci.yml`'s `on:` and a `merge_group)` case in the
   `affected` step (`--base "${{ github.event.merge_group.base_sha }}"`; add
   `--all-platforms` only for C).
2. Create a ruleset on `main`: require a pull request, require the status check
   `Platform result`, require the merge queue (merge method: merge commit, to
   keep "Merge pull request #N" subjects that `scripts/selection-misses.mjs`
   reads).
3. Watch a week of queue times; revert by deleting the ruleset.

**What would change the recommendation:** macOS runners that start within
minutes again (M4/M5 gone) and more than one day a week with ten or more
merges — then option C pays for itself.
