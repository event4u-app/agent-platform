# Git's lock calls after a mid-run swap, per git version (env-repository 5.5f, 2026-12-13)

Question (roadmap `road-to-an-environment-repository-per-project` 5.5f): does any git commit or roll back its lock
files without naming them by an absolute path, so a held folder swapped for a link while git holds a lock in it keeps
that rename or unlink on the folder git was given? 5.5f closes when one does (or when these writes stop going through
git). This file is the step's record while the roadmap line is being edited by PR #189; it moves into 5.5f's record
when that lands.

Probe: `scripts/probes/git-midrun.mjs --locks` (logic in `tests/git-midrun-probe.test.mjs`), the same nine cases as
`docs/evidence/git-midrun-2026-12-13.md`, under strace, printing only git's calls on `*.lock` paths after the swap.
Counts are distinct (call, base, path) triples, a repeat of the same call on the same path counted once.
"Commit" = rename or unlink of a lock (committing or rolling it back), "take" = opening or linking one; each by base (abs = an
absolute path, cwd = relative to the working directory, fd = relative to a directory descriptor). Workflow:
`.github/workflows/git-lock-versions.yml`, ubuntu-latest, weekly (Mondays 05:00 UTC) and on dispatch; run
49105004125 of PR #193, Node 24.

## Record

| git | how it got there | swaps | distinct lock commit calls after swap (abs / cwd / fd, all cases) | absolute lock rename/unlink after swap |
|---|---|---|---|---|
| 2.56.1 (latest release tag `v2.56.1`) | built from source | 9 / 9 | 31 / 0 / 0 | yes, git 2.56.1 |
| master `effcdde351` (reports `2.98.0-rc1`, git's built-in default: the shallow clone has no tags) | built from source | 9 / 9 | 29 / 0 / 0 | yes, git master |
| 2.56.1 (runner's git) | ubuntu-latest image | 9 / 9 | 31 / 0 / 0 | yes, git 2.56.1 |

Every lock call after the swap, in every case and both forms (held with `GIT_DIR`, and `git -C`), named its lock by an
absolute path; none was relative to the working directory or a descriptor. Held forms show `<main>/.git/./refs/...`:
git joins the absolute git directory with the `.` it was given, so even `GIT_DIR=.` ends in an absolute lock path.

Per case (latest release and runner's git, identical; master differs only in the two `worktree add` cases, which on
master take and roll back no `packed-refs.lock`, one fewer of each):

| case | commit abs / cwd / fd | take abs / cwd / fd |
|---|---|---|
| worktree-add-held | 8 / 0 / 0 | 6 / 0 / 0 |
| worktree-add-dash-C | 8 / 0 / 0 | 6 / 0 / 0 |
| worktree-add-held-gitdir | 2 / 0 / 0 | 0 / 0 / 0 |
| fetch-held | 3 / 0 / 0 | 1 / 0 / 0 |
| fetch-dash-C | 3 / 0 / 0 | 1 / 0 / 0 |
| update-ref-held | 2 / 0 / 0 | 0 / 0 / 0 |
| update-ref-dash-C | 2 / 0 / 0 | 0 / 0 / 0 |
| worktree-add-5.5e-entry | 2 / 0 / 0 | 0 / 0 / 0 |
| worktree-add-5.5e-checkout | 1 / 0 / 0 | 0 / 0 / 0 |

## Why, from git's source

`tempfile.c` (master `effcdde351`, lines 140, 166, 175, 255) builds every temporary and lock file name with
`strbuf_add_absolute_path` at creation, and `lockfile.c` takes its locks through it, so the name git later renames or
unlinks is absolute regardless of how the path was given. Read from the source (own analysis): that code path has no
option or environment variable that keeps the name relative.

## What closing 5.5f would need

- **From git:** a release whose lock files are named relative to the working directory, or kept by directory
  descriptor (`renameat`/`unlinkat` against a descriptor opened on the held folder). The weekly workflow reports it as
  `absolute lock rename/unlink after swap: no` for `latest-tag` the week such a release is tagged (and for `master`
  when the change merges). As of this record, no released git does it, so 5.5f stays open.
- **In Nexus, if one does:** require that git version for the held writes (a version check, as Nexus already
  checks for `git hook run`, git 2.36+, in `NX:src/start-choice.ts`), add this probe's `--locks` verdict as the
  pinned lock-class test in `NX:tests/task-folder-confined.test.ts`, and drop the after-the-fact swap detection's "cannot stop the one rename or
  unlink" caveat from ADR-012 § The tree add's git directory and git's lock files.
- **Without git:** the other close named by 5.5f, these writes no longer going through git (Nexus writing refs and the
  index itself), is unchanged by this measurement.
