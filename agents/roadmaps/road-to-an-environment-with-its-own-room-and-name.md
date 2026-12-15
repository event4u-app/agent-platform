---
complexity: structural
status: open
tree_pin: 2d89878f53
origin: analyze:inbox
relates:
  - slug: road-to-two-environments-side-by-side
    relation: depends-on
    note: "Every gate here reads that file's results: the concurrent-login row of its matrix (2.4) decides host routing; its inventory and engine spike (2.1–2.2) decide the engine tier."
  - slug: road-to-environments-that-leave-the-project-untouched
    relation: depends-on
    note: "Its floor (no file in the tree that `git status` shows) puts the wrapper of Phase 2 outside the tree; its named actions (3.1) come before any wrapper; its session separation by mounts (3.2) comes before host names."
  - slug: road-to-an-environment-every-tree-can-start
    relation: amends
    note: "Takes its Deferred row 'a host-level gateway with a name per environment' and gives it a gate that can be measured; carries the colleague tool's ideas (names, own images, a room per environment, leases) as gated phases."
  - slug: road-to-environments-wherever-they-run
    relation: consumes
    note: "The daemon tier (Phase 4) reuses that file's simulated machine (`AE:src/machine.ts`): a nested engine with its own limit already exists; this file adds no second machine manager."
  - slug: road-to-an-environment-that-says-what-it-runs
    relation: depends-on
    note: "Reservations (Phase 5) build on its honest capacity reading; leases are its Deferred row once triggered."
---

# Road to an environment with its own room and name

> **Source:** `agents/tmp.old/inbox-2026-12-j/` (round `inbox-2026-12-j`, 2026-12-13). Both
> revision chains of the round started from the colleague's Consumer instance manager (GS,
> origin in the encrypted intake note): **a name** per instance (host names through a proxy and
> a resolver), **a hand** (wrappers that send `make` and `docker compose` typed in a tree to the
> instance), **a room** (an own container engine per instance), and **an occupancy** (claim,
> release, orphan detection). Both final drafts agree: learn from all four, build none of them
> before a measurement asks for it. Plan: [`27`](../plan/27-an-environment-with-its-own-room-and-name.md).
>
> **Pin:** `main@2d89878f53`. `AE:` = `apps/agent-environment/`. GS claims were read by the
> drafts at GS `f34115e16d`; this repository cannot re-read them — marked **derived**.
>
> **Council (2026-12-13, 2 of 2 seats, `agents/runtime/council/responses/envroom-conflicts.md`,
> local):** D2 (c) named actions first, shims only on ergonomics with a counted bypass rate and a
> timebox; D3 (b) host routing only when the path profile fails the reference matrix.
>
> **Arrivals:** 2 — latest `inbox-2026-12-k` (2026-12-13); earlier: `inbox-2026-12-j`. Round `-k`
> (owner: neither change the project nor use the reference tool) removed Phase 6 (a PR to the
> reference tool, a keep-or-replace decision with its author, OQ-J2), the Deferred row that showed
> its instances in Nexus and the constraint naming it; the wrapper moved out of the tree; the
> engine tier's gate now reads the engine spike (council K2). Plan:
> [`28`](../plan/28-environments-that-leave-the-project-untouched.md).

## Goal

Agent Environment grows a name, a hand and a room **only where the two-environment reference
showed the path profile, named actions or the shared engine fall short** — each with a gate that
a measurement can open and a way back that removes it.

## Constraints (acceptance floor)

- Every phase is off by default and per project; turning it off restores today's behaviour.
- No change to a project repository's files and no file in a tree that `git status` shows
  (`road-to-environments-that-leave-the-project-untouched`); every wrapper lives outside the tree.
- No `--privileged` engine without a memory limit; on Linux the daemon tier runs only with an
  unprivileged runtime (Sysbox) or is refused.
- One writer per Compose project: Agent Environment never touches a stack it did not start
  (`road-to-environments-that-leave-the-project-untouched` 3.4).

## Non-goals

- Using, replacing, importing or extending the external reference tool; it stays a source of ideas.
- A cloud tier (that is `road-to-an-environment-on-a-managed-cloud`).
- A pool of warm environments with data (deferred, data always fresh from the template).

## What the drafts claim (derived) and what holds here

| # | Claim | Status | Evidence |
|---|---|---|---|
| N1 | Path routing on one port per environment shares cookies across environments (RFC 6265 § 8.5: cookies ignore ports), collides on `/api/`, and lacks a secure context in the LAN | **holds** for one port per environment; the reading page calls the separation luck | `AE:src/gateway.ts:2`; `PL:docs/evidence/environment-baseline-reading.md:119-169` |
| N2 | `*.localhost` resolves to loopback without setup in Chromium and Firefox, not in Safari | **external** — browser documentation, not testable here | Phase 1 test |
| N3 | GS's room: an engine per instance, run `--privileged` without the memory limit its concept page names | **derived** (GS `core/inner.rs:262`) | — |
| N4 | GS recognises only Claude sessions as occupancy | **derived** (no match for other providers in GS's core) | Phase 5 |
| N5 | GS's release keeps the database; a pool here would hand ticket A's data to ticket B | **derived**; holds for Agent Environment's slots by the same shape | Deferred row "pool" |
| N6 | Agent Environment already has a simulated machine with its own nested engine and limit | **holds** | `AE:src/machine.ts`, `PL:docs/evidence/environment-tiers-reading.md` |
| N7 | GS's env reconciliation knows seven states (converged, tripwire, missing, stale, edited, fresh, unconfirmed) | **derived**; one draft said six | Phase 2.3 |

## Phase 1 — A name per environment (gated)

Gate **G-name:** the concurrent-login row or another row of
`road-to-two-environments-side-by-side` 2.4 fails on the path profile even with the session
separation by mounts (`road-to-environments-that-leave-the-project-untouched` 3.2), or a named
workflow needs a secure context. <!-- blocked-by: gate-name -->

*Evidence note (2026-12-15, `main@ca145b0f01`; an annotation, not progress — the gate stays
closed):* G-name did **not** fire. The concurrent-login row of 2.4 passes on the path profile with
the session separation by mounts: #224 (`73f2115011`) removed the `todo` from "both logins hold at
the same time" and "logout in A leaves B logged in" in `AE:tests/pair-matrix.test.ts`, and CI's
`fixture projects on docker` job on that PR (run 49440541978, job 152188550707) shows both rows ✔
and the docker suites at 47 pass, 0 fail, 0 todo. No `todo` row is left in that matrix; the only
`todo` in the side-by-side tests is the named limit F4 in `AE:tests/pair-project-b.test.ts`
(a desktop engine routes between bridge networks; the decoy row runs natively on Linux), which is
not a cookie or path-profile row. No workflow needing a secure context has been named. The gate is
re-read when a 2.4 row turns red again or such a workflow is named.

- [ ] **1.1 `gateway.mode: host | path`.** In `host` mode every route gets its own name
      (`<env>.localhost`, `api.<env>.localhost`) on the same gateway; `path` stays the default.
- [ ] **1.2 The tenant follows the name.** A manifest variable for the environment's host name is
      passed to the seed (a project's own argument, such as a tenant domain); the matrix checks the
      tenant per environment. A project that branches on a host containing `localhost` gets its
      tenant forced by a rendered value in host mode, since `<env>.localhost` contains it (product
      roadmap § Handovers, G2.2). Server-side use of the name is checked from inside a container,
      where `<env>.localhost` means the container itself.
- [ ] **1.3 Cookie test.** Two logins in one browser context stay apart in `host` mode, and a
      cookie with a shared `Domain` attribute is named as the limit.
- [ ] **1.4 Safari.** Safari users get `path` or a resolver entry; which one is OQ-J4.

## Phase 2 — The hand (gated)

Gate **G-hand:** after named actions (`road-to-environments-that-leave-the-project-untouched` 3.1) a
counted share of terminal commands in environment trees still bypasses them, measured over two
weeks of use; or the owner asks for it on ergonomics. Timeboxed: decided at the end of those two
weeks either way. <!-- blocked-by: gate-hand -->

- [ ] **2.1 Missing-tree fallback is gone first.** `road-to-an-environment-that-says-what-it-runs`
      1.1 is green — a shim must never land in a main checkout through the fallback.
      *Evidence note (2026-12-14, `main@970f26deb2`; an annotation, not progress — the box stays
      open until gate-hand opens):* says 1.1 is `[x]`. A start by tree refuses a required
      repository without its tree (`AE:src/trees.ts`), and a start by id refuses a saved record
      that would run one from the main checkout (`roleCheck`, `AE:src/environment.ts`). Both are
      covered by `AE:tests/project.test.ts` "1.1: a required repository without its tree refuses up
      …" (the by-id refusal at line 127); with `AE:tests/sources.test.ts` 12/12 pass. Limit: a
      `role: dependency` repository runs from its main checkout by design, so 2.2's wrapper must
      not install into a dependency's main checkout either. Council (2026-12-14, 2 of 2 seats,
      `agents/runtime/council/responses/roomname-2-1-gate.md`, local): keep the box open (AC-1,
      stop rule 1); re-verify these tests when the gate opens and cite them in 2.2's commit.
      Whether a precondition step counts as a phase start stays an owner question.
      council 2026-12-15 (subscription seats, 2 of 2 present, neutral prompt; local record `agents/runtime/council/responses/q1215-gates.md` G2, prompt `agents/runtime/council/q1215-gates-prompt.md`): both seats chose "a verify-only step may be ticked before the gate" — but that prompt did not carry AC-1 ("No phase starts without its gate's evidence named in the step's commit") or stop rule 1, which the 2026-12-14 council weighed. The better-informed 2026-12-14 verdict stands: the box stays open until gate-hand opens; nothing is lost, since 2.2 waits on the same gate. When the gate opens: re-run the cited tests, record commit and test in the tick (both seats).
- [ ] **2.2 A wrapper outside the tree, not a Makefile.** One command on the `PATH` (for example
      `agent-env stack <args>`, or a shell function the person installs once) that resolves the
      environment from the working folder and sends the call there; nothing in the tree, nothing in
      the shared `info/exclude`. A generated `GNUmakefile` and a `./stack` file in the tree are
      declined: the first does not catch a hand-typed `docker compose`, both are files `git status`
      or every linked worktree would see. *Changed in round `-k`.*
- [ ] **2.3 Env values per key.** Only for projects that need the tree's `.env`: per key, the
      value Agent Environment wants, the value in the file and the last value it wrote (the
      seven states of N7); a person's edit is kept; no value in a diagnosis. Only for the tree
      files `road-to-environments-that-leave-the-project-untouched` 1.2 still allows (ignored, needed
      by a host tool). Trigger: hash protection (`AE:src/render.ts`) blocks a legitimate local edit.

## Phase 3 — Own images per tree (gated)

Gate **G-image:** a tree changes a Dockerfile or a lockfile and the reference shows B running A's
image, or `road-to-an-environment-that-says-what-it-runs` 1.3 shows a stale image ID. <!-- blocked-by: gate-image -->

- [ ] **3.1 Build with a tag per environment** in the shared engine; cleaned on `remove`; SSH
      agent instead of a key file; `.npmrc` checked before the build; credentials masked in the
      log. No own engine needed.

## Phase 4 — The room: an engine per environment (gated)

Gate **G-room:** the engine spike of `road-to-two-environments-side-by-side` (2.2) passed and
either its inventory (2.1) shows a gap the shared-engine mode cannot keep or its mode comparison
(2.3) picks the engine mode for a project. <!-- blocked-by: gate-room -->

- [ ] **4.1 Only what the spike proved.** The product carries the spike's pass criteria as its
      acceptance; the cost numbers come from the side-by-side file's 2.3 (with and without shared
      images). More than twice the disk without a named remedy → not offered as a default.
- [ ] **4.2 `isolation: project | engine`.** The `engine` tier runs an environment inside a
      nested engine of the machine model: spec label, recreated on the same volume, `restart: no`,
      a mandatory memory limit; Linux only with Sysbox, otherwise refused.

## Phase 5 — Occupancy and reservations (gated)

Gate **G-lease:** the Deferred rows of `road-to-an-environment-that-says-what-it-runs` fire (two
starts for one slot, or a stale return changing a newer reservation). <!-- blocked-by: gate-lease -->

- [ ] **5.1 One decision per engine and host** for the last slot; identical operations counted once;
      reconciled from the containers after a crash.
- [ ] **5.2 Leases with owner, generation and expiry.** Any provider's session can hold one
      (no provider-specific session files, unlike N4); a late signal from A never changes B's
      lease; an expired lease leads to a check, never to a reset of code or data.

## Acceptance criteria

- AC-1 No phase starts without its gate's evidence named in the step's commit.
- AC-2 Each built phase is off by default and its way out is tested.
- AC-3 No engine without a memory limit; no Linux engine tier without Sysbox.

## Stop rules

1. A gated phase started without its gate → reverted.
2. Host mode shows a wrong tenant once → host mode off until 1.2's test is green.

## Blockers

### blocker: gate-name

- **Status:** open
- **Owner:** agent
- **Blocks:** 1.1–1.4
- **What to do:** run the reference matrix (`road-to-two-environments-side-by-side` 2.4) on the path profile, with the session separation by mounts in place, and record the concurrent-login row and any workflow that needs a secure context.
- **Resolved when:** the matrix result is on the reading page: a failing row opens this phase, all rows green closes it as not needed.

### blocker: gate-hand

- **Status:** open
- **Owner:** agent
- **Blocks:** 2.1–2.3
- **What to do:** after the named actions (`road-to-environments-that-leave-the-project-untouched` 3.1) ship, count for two weeks how many terminal commands in environment trees bypass them; or record the owner's ergonomics ask.
- **Resolved when:** the count and the decision are on the reading page at the end of the two weeks, either way.

### blocker: gate-image

- **Status:** open
- **Owner:** agent
- **Blocks:** 3.1
- **What to do:** compare image IDs per tree in the source record (truth file 1.3) during the reference runs.
- **Resolved when:** a stale image is recorded (phase opens) or the reference ends without one (phase not needed).

### blocker: gate-room

- **Status:** open
- **Owner:** agent
- **Blocks:** 4.1–4.2
- **What to do:** read the side-by-side file's inventory (2.1), engine spike (2.2) and mode comparison (2.3).
- **Resolved when:** the spike passed and a gap or a per-project choice is recorded (phase opens), or the spike failed or no gap and no choice exist (phase not needed).

### blocker: gate-lease

- **Status:** open
- **Owner:** agent
- **Blocks:** 5.1–5.2
- **What to do:** watch the truth file's shadow log and Deferred rows for two starts admitted for one slot or a stale return.
- **Resolved when:** one of those events is recorded (phase opens) or the pilot ends without one.

## Deferred, each with its trigger

| Item | Trigger |
|---|---|
| A pool of warm environments (images and dependencies only, data fresh from the template every time) | after the reference, start time is the bottleneck and prebuilt images do not close it |
| A work clock and a merge clock | Nexus gives a provider-neutral "work happens in this tree" signal; a deleted branch never counts as merged |
| Host names in the company network | OQ-J3 (company DNS zone and certificate) and the second-device check of the product roadmap (0.7) |
| Data from the main stack (`data.from: primary`) | a named need; always explicit, class `real`, shown in status (owner answer 2026-12-11 on sharing real data applies) |

## Risk register

| Risk | Effect | Answer |
|---|---|---|
| Host mode hides a cookie set with `Domain=.localhost` | logins mix again | 1.3 names it; the matrix keeps the concurrent-login row |
| The wrapper resolves the wrong environment from a folder | a command hits another environment | it names the environment before it runs and refuses when the folder maps to none |
| The engine tier doubles disk use | the machine fills | 4.1 measures first; not a default above twice the disk |

## Surfaces

| Surface | Change |
|---|---|
| CLI / `--json` | `gateway.mode`, `isolation`, leases in `status`; snapshots |
| MCP | the host name and lease in `environment.status` |
| Windows | Agent Environment and Nexus: the name as the address, the tier on the card |
| Allowlists | Nexus rows for any new subcommand |
| Platforms | engine tier: macOS and Linux (Sysbox); Windows refused |
| Languages | en and de |
| Docs | manifest reference, contract, README sections per phase |

**Way out:** `gateway.mode: path`, `isolation: project`, the wrapper is uninstalled with the product, `remove` takes images, the
engine tier's nested engine goes with `machine remove`.

## Owner decisions

| ID | Question | Options | Recommendation |
|---|---|---|---|
| OQ-J3 | A wildcard zone in the company DNS and a certificate for it? | 1 yes, ask IT · 2 not before host mode is proven locally | 2 |
| OQ-J4 | Is Safari a required browser in the team? | 1 yes — `path` stays the default · 2 no — `host` may become the default after G-name | 1 until answered |

## Estate reconciliation

- Amends `road-to-an-environment-every-tree-can-start`: its Deferred row "a host-level gateway with
  a name per environment" now points here, with gate G-name.
- Consumes the machine model of `road-to-environments-wherever-they-run` (simulated machine) for
  Phase 4; no second engine manager.
- Searched before writing: `grep -rlF -e "gateway.mode" -e "isolation:" -e "lease" -- agents/roadmaps`
  — no owner for names, hand, room or leases beyond the product roadmap's Deferred rows.
- Not created: an importer, a GS adapter, a pool.
