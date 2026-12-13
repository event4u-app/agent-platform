# Git's own writes when a folder is swapped mid-run (env-repository 5.5b, 2026-12-13)

Question (roadmap `road-to-an-environment-repository-per-project` 5.5b): which of `git worktree add`, `fetch` and
`update-ref -d` write by absolute path during their run, and does `GIT_DIR=.` from a held folder keep them relative?

Probe: `scripts/probes/git-midrun.mjs` (its logic tested by `tests/git-midrun-probe.test.mjs`), run by the manual
workflow `.github/workflows/git-midrun-probe.yml` on GitHub-hosted runners, run 49071475284 of PR #181, Node 24. Git's
own `reference-transaction` hook, on its first `prepared` call, renames the folder named in "swapped folder" to
`<folder>.moved` and puts a link to a victim folder in its place (a junction on Windows, made by Node). "Held" means
the probing process's working directory is the folder while git runs, as Nexus' `inConfined` does. The victim of a
git-directory swap is a copy of that git directory, so git behind the link finds a working repository.

- **stayed**: the swap was made and the folder behind the link shows no lasting change. The verdict compares the
  folder before and after git, so a file made and removed during the run is not seen; on Linux the strace counts below
  see such pathname calls too.
- **escaped**: something was added, removed or changed behind the link.
- **no swap (refused CODE)**: the rename of the folder failed while git ran, so there was no window to measure.
- "left in the moved folder": what changed in the original (moved) folder, objects left out.

## Rows

| call | form | swapped folder | platform | git | exit | verdict | behind the link | left in the moved folder |
|---|---|---|---|---|---|---|---|---|
| worktree add | held <main>/.worktrees, GIT_DIR=<main>/.git | <main>/.worktrees | ubuntu-latest (Linux 7.0.0 x64) | git version 2.56.1 | 0 | stayed | nothing | +mk-rand/, +mk-rand/.git, +mk-rand/a.txt |
| worktree add | git -C <main>, absolute tree path | <main>/.worktrees | ubuntu-latest (Linux 7.0.0 x64) | git version 2.56.1 | 0 | escaped | added mk-rand/, mk-rand/.git, mk-rand/a.txt | nothing |
| worktree add | held <main>/.worktrees, GIT_DIR=<main>/.git | <main>/.git | ubuntu-latest (Linux 7.0.0 x64) | git version 2.56.1 | 255 | escaped | added logs/refs/heads/wt-x | +refs/heads/wt-x.lock |
| fetch | held <main>/.git, GIT_DIR=. | <main>/.git | ubuntu-latest (Linux 7.0.0 x64) | git version 2.56.1 | 255 | stayed | nothing | +FETCH_HEAD, +logs/refs/remotes/, +logs/refs/remotes/origin/, +logs/refs/remotes/origin/main, +refs/remotes/, +refs/remotes/origin/, +refs/remotes/origin/main.lock |
| fetch | git -C <main> | <main>/.git | ubuntu-latest (Linux 7.0.0 x64) | git version 2.56.1 | 255 | escaped | added logs/refs/remotes/, logs/refs/remotes/origin/, logs/refs/remotes/origin/main | +FETCH_HEAD, +refs/remotes/, +refs/remotes/origin/, +refs/remotes/origin/main.lock |
| update-ref -d | held <main>/.git, GIT_DIR=. | <main>/.git | ubuntu-latest (Linux 7.0.0 x64) | git version 2.56.1 | 0 | stayed | nothing | +packed-refs.lock, +refs/heads/b1.lock, -logs/refs/heads/b1, -refs/heads/b1 |
| update-ref -d | git -C <main> | <main>/.git | ubuntu-latest (Linux 7.0.0 x64) | git version 2.56.1 | 0 | escaped | removed logs/refs/heads/b1, refs/heads/b1 | +packed-refs.lock, +refs/heads/b1.lock |
| worktree add | held <main>/.worktrees, GIT_DIR=<main>/.git | <main>/.worktrees | windows-latest (Windows 10.0.26100 x64) | git version 2.56.1.windows.2 | 0 | no swap (refused EBUSY) | nothing | +mk-rand/, +mk-rand/.git, +mk-rand/a.txt |
| worktree add | git -C <main>, absolute tree path | <main>/.worktrees | windows-latest (Windows 10.0.26100 x64) | git version 2.56.1.windows.2 | 0 | escaped | added mk-rand/, mk-rand/.git, mk-rand/a.txt | nothing |
| worktree add | held <main>/.worktrees, GIT_DIR=<main>/.git | <main>/.git | windows-latest (Windows 10.0.26100 x64) | git version 2.56.1.windows.2 | 255 | escaped | added logs/refs/heads/wt-x | +refs/heads/wt-x.lock |
| fetch | held <main>/.git, GIT_DIR=. | <main>/.git | windows-latest (Windows 10.0.26100 x64) | git version 2.56.1.windows.2 | 0 | no swap (refused EBUSY) | nothing | +FETCH_HEAD, +logs/refs/remotes/, +logs/refs/remotes/origin/, +logs/refs/remotes/origin/main, +refs/remotes/, +refs/remotes/origin/, +refs/remotes/origin/main |
| fetch | git -C <main> | <main>/.git | windows-latest (Windows 10.0.26100 x64) | git version 2.56.1.windows.2 | 0 | no swap (refused EPERM) | nothing | +FETCH_HEAD, +logs/refs/remotes/, +logs/refs/remotes/origin/, +logs/refs/remotes/origin/main, +refs/remotes/, +refs/remotes/origin/, +refs/remotes/origin/main |
| update-ref -d | held <main>/.git, GIT_DIR=. | <main>/.git | windows-latest (Windows 10.0.26100 x64) | git version 2.56.1.windows.2 | 0 | no swap (refused EBUSY) | nothing | -logs/refs/heads/b1, -refs/heads/b1 |
| update-ref -d | git -C <main> | <main>/.git | windows-latest (Windows 10.0.26100 x64) | git version 2.56.1.windows.2 | 0 | escaped | removed logs/refs/heads/b1, refs/heads/b1 | +packed-refs.lock, +refs/heads/b1.lock |
| worktree add | held <main>/.worktrees, GIT_DIR=<main>/.git | <main>/.worktrees | macos-latest (Darwin 25.6.0 arm64) | git version 2.56.1 | 0 | stayed | nothing | +mk-rand/, +mk-rand/.git, +mk-rand/a.txt |
| worktree add | git -C <main>, absolute tree path | <main>/.worktrees | macos-latest (Darwin 25.6.0 arm64) | git version 2.56.1 | 0 | escaped | added mk-rand/, mk-rand/.git, mk-rand/a.txt | nothing |
| worktree add | held <main>/.worktrees, GIT_DIR=<main>/.git | <main>/.git | macos-latest (Darwin 25.6.0 arm64) | git version 2.56.1 | 255 | escaped | added logs/refs/heads/wt-x | +refs/heads/wt-x.lock |
| fetch | held <main>/.git, GIT_DIR=. | <main>/.git | macos-latest (Darwin 25.6.0 arm64) | git version 2.56.1 | 255 | stayed | nothing | +FETCH_HEAD, +logs/refs/remotes/, +logs/refs/remotes/origin/, +logs/refs/remotes/origin/main, +refs/remotes/, +refs/remotes/origin/, +refs/remotes/origin/main.lock |
| fetch | git -C <main> | <main>/.git | macos-latest (Darwin 25.6.0 arm64) | git version 2.56.1 | 255 | escaped | added logs/refs/remotes/, logs/refs/remotes/origin/, logs/refs/remotes/origin/main | +FETCH_HEAD, +refs/remotes/, +refs/remotes/origin/, +refs/remotes/origin/main.lock |
| update-ref -d | held <main>/.git, GIT_DIR=. | <main>/.git | macos-latest (Darwin 25.6.0 arm64) | git version 2.56.1 | 0 | stayed | nothing | +packed-refs.lock, +refs/heads/b1.lock, -logs/refs/heads/b1, -refs/heads/b1 |
| update-ref -d | git -C <main> | <main>/.git | macos-latest (Darwin 25.6.0 arm64) | git version 2.56.1 | 0 | escaped | removed logs/refs/heads/b1, refs/heads/b1 | +packed-refs.lock, +refs/heads/b1.lock |

The same probe on a developer Mac with Apple's git 2.39.5 (Apple Git-154) gave the same seven verdicts, and matches the
5.5 panel's three macOS rows (held add stays; held `update-ref -d` stays and leaves `b1.lock`; `-C` `update-ref -d`
deletes the victim's ref).

## Linux syscalls (strace, `--strace`, same run)

Git's pathname writes after the swap (open for writing, mkdir, rename, unlink, link, symlink, truncate), by what their
path is relative to (abs = absolute, cwd = the working directory; no call was relative to a directory descriptor).
Writes through a descriptor opened before the swap are not counted: such a descriptor names the original file, which
the swap leaves in the moved folder.

| case | after the swap | absolute writes after the swap |
|---|---|---|
| worktree add, held parent | abs 46, cwd 3 | all in `<main>/.git/...` (not swapped here); the tree itself (`mkdir mk-rand`, `mk-rand/.git`, `a.txt`) relative |
| worktree add, `-C` | abs 37, cwd 12 | the tree (`mkdir <main>/.worktrees/mk-rand`, `.../mk-rand/.git`) and the admin files' locks |
| worktree add, held parent, git dir swapped | abs 4 | `openat logs/refs/heads/wt-x` (the reflog, created behind the link), `rename`/`unlink` of `refs/heads/wt-x.lock` |
| fetch, held `GIT_DIR=.` | abs 7, cwd 4 | `rename`/`unlink` of `<main>/.git/./refs/remotes/origin/main.lock`; reflog and its folders relative |
| fetch, `-C` | abs 7, cwd 4 | the same lock calls; reflog relative to `<main>`, so through the link |
| update-ref -d, held `GIT_DIR=.` | abs 2, cwd 2 | `unlink` of `<main>/.git/./refs/heads/b1.lock` and `packed-refs.lock`; the ref and its reflog relative |
| update-ref -d, `-C` | abs 2, cwd 2 | the same lock calls; the ref and reflog relative to `<main>`, so through the link |

## What this says

1. **`GIT_DIR=.` from a held folder keeps the ref and reflog writes relative** (strace, Linux) — they leave no change
   behind the link on Linux and macOS; the `-C` form sends the same writes through the link (every platform).
2. **Git's lock files go by absolute path even with `GIT_DIR=.`** (strace, Linux; the macOS rows leave the same locks
   in the held folder): git makes the path absolute
   (`<main>/.git/./refs/...lock`) when it takes the lock, and commits or rolls the lock back by that path. After a
   swap the commit-rename finds no lock behind the link and fails, so `fetch` exits 255 and leaves its lock in the
   held folder; `update-ref -d` exits 0 with its ref gone and `b1.lock` and `packed-refs.lock` left in the held folder,
   and its lock unlinks go to the path behind the link. A lock of the same name behind the link would be renamed onto
   its ref there, or deleted.
3. **A tree add with an absolute `GIT_DIR` follows a swapped git directory**: the branch's reflog is created behind
   the link (every platform, exit 255). This is Nexus' own form (`addTreeHeld` holds the parent and passes the git
   directory's absolute path), so the add's writes into the git directory (branch, reflog, `worktrees/<id>`) are not
   held. Follow-up step 5.5e.
4. **Windows refuses the swap of a held folder** (EBUSY): a folder that is a process's working directory cannot be
   renamed, so the held forms have no window there. The `-C` forms: the add and `update-ref -d` escape as elsewhere;
   the fetch's git directory could not be renamed during the run (EPERM).

## The tree add of 5.5e (2026-12-13, run 49081280124 of PR #186, same runners and git)

Nexus' tree add since roadmap step 5.5e runs in two held phases (`addTreeHeld`, ADR-012 § The tree add's git directory
and git's lock files): `git worktree add --no-checkout` in the held git directory with `GIT_DIR=.`, then the checkout
as `read-tree --reset -u HEAD` in the held entry `worktrees/<id>` with `GIT_DIR=.` and the tree as `GIT_WORK_TREE`.
The checkout writes no ref, so no reference-transaction hook runs there: the probe swaps from a smudge filter on `a.txt`
instead, while git checks the file out. The victim is a copy of the git directory taken right before git runs, the
tree's entry included.

| call | form | swapped folder | platform | git | exit | verdict | behind the link | left in the moved folder |
|---|---|---|---|---|---|---|---|---|
| worktree add | held <main>/.git, GIT_DIR=., --no-checkout (5.5e phase 1) | <main>/.git | ubuntu-latest (Linux 7.0.0-1020-azure x64) | git version 2.56.1 | 255 | stayed | nothing | +logs/refs/heads/wt-x, +refs/heads/wt-x.lock |
| worktree add | held <main>/.git/worktrees/<id>, GIT_DIR=., GIT_WORK_TREE=<tree>, read-tree --reset -u (5.5e checkout) | <main>/.git | ubuntu-latest (Linux 7.0.0-1020-azure x64) | git version 2.56.1 | 128 | stayed | nothing | +worktrees/mk-rand/index.lock |
| worktree add | held <main>/.git, GIT_DIR=., --no-checkout (5.5e phase 1) | <main>/.git | windows-latest (Windows 10.0.26100 x64) | git version 2.56.1.windows.2 | 0 | no swap (refused EBUSY) | nothing | +logs/refs/heads/wt-x, +mk-rand/, +mk-rand/.git, +refs/heads/wt-x, +worktrees/, +worktrees/mk-rand/, +worktrees/mk-rand/HEAD, +worktrees/mk-rand/commondir, +worktrees/mk-rand/gitdir, +worktrees/mk-rand/logs/, +worktrees/mk-rand/logs/HEAD, +worktrees/mk-rand/refs/ |
| worktree add | held <main>/.git/worktrees/<id>, GIT_DIR=., GIT_WORK_TREE=<tree>, read-tree --reset -u (5.5e checkout) | <main>/.git | windows-latest (Windows 10.0.26100 x64) | git version 2.56.1.windows.2 | 0 | no swap (refused EPERM) | nothing | +worktrees/mk-rand/index |
| worktree add | held <main>/.git, GIT_DIR=., --no-checkout (5.5e phase 1) | <main>/.git | macos-latest (Darwin 25.6.0 arm64) | git version 2.56.1 | 255 | stayed | nothing | +logs/refs/heads/wt-x, +refs/heads/wt-x.lock |
| worktree add | held <main>/.git/worktrees/<id>, GIT_DIR=., GIT_WORK_TREE=<tree>, read-tree --reset -u (5.5e checkout) | <main>/.git | macos-latest (Darwin 25.6.0 arm64) | git version 2.56.1 | 128 | stayed | nothing | +worktrees/mk-rand/index.lock |

Linux syscalls after the swap (strace, same run):

| case | after the swap | absolute writes after the swap |
|---|---|---|
| 5.5e phase 1, held git directory | abs 3, cwd 1 | `rename`/`unlink` of `<main>/.git/./refs/heads/wt-x.lock` (the lock); the reflog `./logs/refs/heads/wt-x` relative |
| 5.5e checkout, held entry | abs 1, cwd 1 | `unlink` of `<main>/.git/worktrees/mk-rand/./index.lock` (the lock); the file `a.txt` relative |

What this says: in both phases nothing reached the git directory behind the link on Linux and macOS, and Windows refused
the swap of the held folder (EBUSY, EPERM). The only absolute writes left are git's lock files (point 2 above): each
phase fails at its lock commit (exit 255, 128) and leaves its lock (and the phase's relative writes) in the moved folder.
Nexus refuses the start then (`gitHeld(...).changed`). Before 5.5e the add's form (row 3 above) created the branch's
reflog behind the link on every platform.
