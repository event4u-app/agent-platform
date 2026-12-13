---
complexity: structural
status: open
tree_pin: 2d89878f53
origin: analyze:inbox
relates:
  - slug: road-to-an-environment-every-tree-can-start
    relation: amends
    note: "Its `ready` (2.8), capacity (Phase 6 notes, `capacity.ts`) and tree resolution (`trees.ts`) say less than a person reads into them. This file makes them say what runs; it adds no new product surface."
  - slug: road-to-two-environments-side-by-side
    relation: informs
    note: "That file's reference matrix (its 2.4) is only evidence once `verified`, the source record and honest capacity exist; its gate G-pair waits on Phases 1–3 here."
  - slug: road-to-environments-that-leave-the-project-untouched
    relation: informs
    note: "The source record says which tree runs; that file makes the mapping of a tree into the containers unambiguous (its 2.1, reproduced in round inbox-2026-12-k) and keeps the project's wiring (its 2.2–2.3)."
  - slug: road-to-environments-wherever-they-run
    relation: consumes
    note: "Capacity on a simulated or remote machine uses that file's machine model and limit; this file adds no second machine reader."
  - slug: road-to-a-spawn-the-machine-can-carry
    relation: informs
    note: "Its machine verdict stays the host's; this file's engine reading is the engine's, and the two are shown side by side, never summed."
---

# Road to an environment that says what it runs

> **Source:** `agents/tmp.old/inbox-2026-12-j/` (round `inbox-2026-12-j`, 2026-12-13): one owner
> transcript and five roadmap drafts in two revision chains, consolidated by two independent
> final drafts. The external reference the drafts compared against is recorded once, encrypted,
> in the round's intake note. Plan: [`27`](../plan/27-an-environment-with-its-own-room-and-name.md).
>
> **Pin:** `main@2d89878f53`. `AE:` = `apps/agent-environment/`, `PL:` = repository root.
>
> **Arrivals:** 2 — latest `inbox-2026-12-k` (2026-12-13); earlier: `inbox-2026-12-j`. Round
> `-k` kept this file (it was project-neutral already) and added two regression cases: a
> source record must name the tree a nested repository maps to (1.2), and a nested engine that
> reports 0 B per container reads `unknown` (3.1).
>
> **Council:** the four conflicts between the two final drafts were put to the council on
> 2026-12-13 (2 of 2 seats, record `agents/runtime/council/responses/envroom-conflicts.md`,
> local). Its new point for this file — fail closed on a missing tree before anything else — is
> step 1.1.

## Goal

When Agent Environment says an environment is ready, a person or an agent can trust three
separate statements: **the sources are the ones asked for**, **the gateway answers**, and **the
project's own checks passed**. When it says another environment fits, the number counts
everything the engine carries, and an incomplete measurement says "unknown", never "go".

## Constraints (acceptance floor)

- Additive contract: existing states and exit codes stay; new fields are added; a strict reader
  gets a new contract version (`PL:docs/contracts/` for the environment contract).
- An old manifest without `checks` keeps starting; its status says "not checked", never refuses.
- A person's start never waits on capacity (owner, 2026-12-11); an agent's start holds on `hold`
  **and** on `unknown` once Phase 3 leaves shadow mode.
- No value from an env file in a diagnosis, a log line or `--json`.
- Every surface shows the same three statements: CLI text, `--json`, MCP, Agent Environment's
  window, Nexus.

## Non-goals

- A second machine reader or a host verdict (machine model and spawn verdict stay where they are).
- Reservations for concurrent starts (deferred, trigger below).
- New routing, shims, a daemon per environment — `road-to-an-environment-with-its-own-room-and-name`.

## What the tree says (verified at `2d89878f53`)

| # | Claim from the drafts | At the pin | Evidence |
|---|---|---|---|
| T1 | The gateway probe counts 404 as answered | **holds** — `ok: r.status < 500` | `AE:src/probe.ts:21` |
| T2 | Capacity counts only Agent Environment's own containers | **holds** — `listContainers(engine, { owned: true })`; no environment running → `go` whatever the engine carries | `AE:src/capacity.ts:119-121` |
| T3 | A missing Docker stats line lowers the estimate | **holds** — `estimate = used / envs.size`; one line of two halves it | `AE:src/capacity.ts:124-131` |
| T4 | `switch` skips capacity | **holds** — `switchEnv` without `capacityBeforeStart` | `AE:src/commands/switch.ts:1-10` |
| T5 | A start of a running environment skips the check | **holds** — also when the new profile adds a dev server | `AE:src/commands/up.ts:32` |
| T6 | Weight is a flat 317 MiB + 803 MiB per watcher | **holds** | `AE:src/weight.ts:8-10` |
| T7 | A missing worktree silently uses the main checkout | **holds** — `source: "main"`, no intent asked | `AE:src/trees.ts:26` |
| T8 | Agent Environment only writes outside the tree | **never true** — `render.ts` writes tree files and guards them by hash | `AE:src/render.ts:185-210` |
| T9 | `ready` is set from link probes only | **holds** — `degraded` only on a broken link | `AE:src/environment.ts:464` |

## Decisions (agent, each a default the owner can change)

| ID | Decision | Why | Revisit if |
|---|---|---|---|
| S1 | A repository marked `required` (default) without its tree stops the start; a dependency may name `main` explicitly | T7 is the first link of every "wrong code in the preview" story; council: fail closed before anything else | a project needs a silent fallback for a named reason |
| S2 | Three statements, not a stricter `ready` | a protected entry answering 302/401 is correct; one global "only 200" would break it | — |
| S3 | Capacity changes run in shadow first (old and new verdict logged side by side) | the new verdict holds agents more often; the log shows how often before it decides | the shadow log shows no difference over the pilot |

## Phase 1 — Sources

- [x] **1.1 Fail closed on a missing tree.** The manifest gains `repositories.<key>.role:
      required | dependency` (default `required`). A `required` repository whose tree is
      missing stops `up` with exit `usage` and names the tree; a `dependency` may run from the
      main checkout and says so. Test: two repositories, one tree missing → refused; the
      dependency on `main` → started with `source: main` shown.
- [x] **1.2 The source record.** Plan and result name, per repository: path, origin
      (`flag` / `tree` / `main`), `HEAD`, dirty yes/no, role. `status --json` carries it as
      `sources`; a tree whose `HEAD` changed between plan and start is planned again. With nested
      repositories the record names, per bind source and build context, the tree it was mapped to
      — the same in either key order (`road-to-environments-that-leave-the-project-untouched` 2.1).
- [x] **1.3 What was built.** Per service with a `build`: the Dockerfile's digest, the lockfiles'
      digests and the image ID the container runs, in `sources`. A test changes the Dockerfile in
      tree A: A's record changes, B's does not.
- [x] **1.4 Assets.** A build marker (commit and time the assets were built from) is read
      through the gateway and shown; `watch` changes never loop a restart.

## Phase 2 — Checks the project names

- [x] **2.1 `checks` in the manifest.** Per route: path, allowed status codes, expected text or
      marker, timeout, `required: true|false`. Parsed and shown by `init --update` and the
      manifest reference.
- [x] **2.2 Three statements.** The record and `--json` carry `sources` (Phase 1 agrees),
      `reachable` (today's probe) and `verified` (every required check passed, with time and
      detail). A required check red → `degraded`, never `verified`. A manifest without checks →
      `verified: null`, shown as "not checked". Contract version bumped for strict readers.
- [x] **2.3 Negative tests.** 404 at the expected path, 200 from the wrong service, an unexpected
      redirect and a missing required tree each end without `verified`; an expected login
      redirect passes.
- [ ] **2.4 Every surface.** CLI text, MCP, Agent Environment's window and Nexus show the three
      statements and the failing check; strings in en and de.

## Phase 3 — Capacity that counts everything

- [x] **3.1 Incomplete readings are `unknown`.** Compare the container IDs asked for with the
      lines returned; read once more when the list changed; missing, duplicate or unreadable
      lines → `unknown` with the reason. Regression tests: the four cases (both lines, one line,
      two zeros with running services, two plausible lines) plus a container that changed
      between list and stats, plus a nested engine that reports 0 B per running container
      (`PL:docs/evidence/environment-tiers-reading.md:149`) — its environment is read at the
      outer container's cgroup, never as zero.
- [x] **3.2 Foreign load.** Count the whole engine's use; show Agent Environment's share apart;
      take the smaller of engine limit, host and a simulated machine's limit; never add inner
      containers to the outer total. Plan value per limit:
      `available = limit × 0.90 − observed total − starts not yet visible`.
- [x] **3.3 Every way to more load is checked.** `switch` to `watch`, gps or a worker, and `up`
      of a running environment with a heavier profile, run the same check as a start.
- [x] **3.4 Weight from the selection.** The estimate adds the selected services' measured
      weights (reading page) instead of one flat number; the flat number stays the fallback.
- [ ] **3.5 Shadow, then decide.** Old and new verdict are logged side by side for every start;
      after the pilot (`road-to-two-environments-side-by-side` G-pair) the new verdict
      becomes the one agents obey. A person still sees it and still decides.
      *Shadow part shipped (2026-12-13): every checked start and switch appends today's and the
      counted verdict to `<home>/capacity-shadow.jsonl`; `capacity.shadow` in `up`/`switch --json`.
      Open: the binding decision waits on the pilot (G-pair) and stop rule 2.*

## Phase 4 — Data and deadlines in sight

- [x] **4.1 Data provenance.** Status shows where the data came from (template key, seed, a
      named source), its class and its creation time. A change of machine never changes the
      source silently; real data is never a fallback for a missing template.
- [x] **4.2 Deadlines in the result.** `up` and `status` show the effective lifetime,
      retention and share deadlines (`AE:src/lifetime.ts:27-28`); stop, reset, return and remove
      each get an acceptance test that states what survives.

## Phase 5 — Doctor sees the main stacks

- [x] **5.1 Ports on every interface.** `doctor` lists containers outside Agent Environment that
      publish a database or cache port on `0.0.0.0` / `::`, as a finding with the container and
      port, never a fix. The older reading (`PL:docs/evidence/environment-baseline-reading.md:59`)
      is not today's proof; this line is.
- [x] **5.2 Docs.** Manifest reference (`role`, `checks`), contract page (three statements,
      `sources`, `unknown`), README section "What ready means".

## Acceptance criteria

- AC-1 A preview whose required tree is missing never starts as if it were that tree.
- AC-2 No 404, wrong-service 200 or unexpected redirect is ever `verified`.
- AC-3 One missing stats line yields `unknown`, never a lower estimate.
- AC-4 `switch` and a profile change are checked like a start.
- AC-5 The same three statements appear in CLI, `--json`, MCP and both windows.

## Stop rules

1. A `verified` on a broken check in any test → stop Phase 3 until 2.3 is green again.
2. The shadow log shows the new capacity verdict holding a start that later fitted in more than
   one of ten paired runs → stop 3.5 and recalibrate 3.2.

## Deferred, each with its trigger

| Item | Trigger |
|---|---|
| One shared decision per engine for the last slot (two concurrent requests) | the shadow log or the reference matrix shows two starts admitted for one slot |
| Leases with owner, generation and expiry | Conductor or subagents start environments concurrently and a stale return changes a newer reservation |

## Risk register

| Risk | Effect | Answer |
|---|---|---|
| `required` by default breaks existing manifests | starts refused after the update | `init --update` proposes roles; the refusal names the tree and the flag to use |
| Checks become a second test suite | slow starts | timeout per check; checks run after `reachable`, in parallel |
| `unknown` holds agents too often | agents wait | shadow phase first (S3); a person's start never waits |

## Surfaces

| Surface | Change |
|---|---|
| CLI text / `--json` | `sources`, `reachable`, `verified`, capacity `unknown` with reason; snapshots |
| MCP | `environment.status` carries the same fields |
| Windows | Agent Environment and Nexus: three statements on the card, failing check in detail |
| Allowlists | none — no new command |
| Languages | en and de |
| Docs | manifest reference, contract, README |

**Way out:** `checks` and `role` are manifest fields — removing them restores today's
behaviour; the shadow log lives in the home and goes with `uninstall`.

## Owner decisions

None. The owner decisions of this round belong to the other two files.

## Estate reconciliation

- Amends `road-to-an-environment-every-tree-can-start`: its 2.8 `ready` and its capacity reading
  get the meaning stated here; a link in its relates block points back.
- Searched before writing: `grep -rlF -e "verified" -e "capacityBeforeStart" -e "source: \"main\""
  -- agents/roadmaps/*.md` — the product roadmap names the surfaces but owns no step for these
  defects; no other owner.
- Not created: a second capacity reader, a reservation store.
