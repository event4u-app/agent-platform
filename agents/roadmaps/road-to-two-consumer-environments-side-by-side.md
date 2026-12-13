---
complexity: structural
status: open
tree_pin: 2d89878f53
origin: analyze:inbox
relates:
  - slug: road-to-an-environment-every-tree-can-start
    relation: amends
    note: "Its Phase 0 measured one Consumer environment by hand; this file runs two side by side against a control group and the second-checkout data-loss chain. Its handovers G1–G4 stay there; this file adds no second handover list."
  - slug: road-to-an-environment-that-says-what-it-runs
    relation: depends-on
    note: "Gate G2 counts only once `verified`, the source record and the capacity reading of that file exist (its Phases 1–3)."
  - slug: road-to-an-environment-with-its-own-room-and-name
    relation: informs
    note: "The matrix here (2.2) is the deciding test for that file's host routing and shims; its phases stay gated until this file's results are on the reading page."
  - slug: road-to-an-environment-repository-per-project
    relation: consumes
    note: "The Consumer manifest lives in the project's environment repository; changes to it (forbidden hosts, checks, roles) land there."
---

# Road to two Consumer environments side by side

> **Source:** `agents/tmp.old/inbox-2026-12-j/` (round `inbox-2026-12-j`, 2026-12-13). The owner
> asked for a deep analysis of Agent Platform and of a colleague's Consumer instance manager
> (`consumer-stacks`, origin in the round's encrypted intake note), "what can we learn, use and
> adapt", three loops, then three more. Plan: [`27`](../plan/27-an-environment-with-its-own-room-and-name.md).
>
> **Pins:** `main@2d89878f53`; `AE:` = `apps/agent-environment/`, `PL:` = repository root. The Consumer claims (`API:` = consumer-api) were read by the drafts
> at consumer-api `7539b3cdaf`; this repository cannot re-read them, so every one of them is
> **derived, not executed** and Phase 0 exists to settle that.
>
> **Council (2026-12-13, 2 of 2 seats, `agents/runtime/council/responses/envroom-conflicts.md`,
> local):** D1 (c) measure first, then propose the upstream guard; D4 (b) test the three setup
> faults one by one. Decided there, recorded under Decisions.

## Goal

Two developers open the same project on two branches. Each sees their own web change and their
own test tenant; logging out in one leaves the other logged in; a job started in A runs once,
in A; removing A leaves B untouched. Proven on two machines, against the colleague's tool as a
control group — and **no second checkout can reach the main stack's customer databases**.

## Constraints (acceptance floor)

- Tests use throwaway, synthetic data only. No step runs `--fresh`, `migrate`, or a seed against
  a database it has not proven to be its own.
- No change in a Consumer repository without the owner's answer (OQ-J1); this file proposes,
  never pushes there.
- The colleague's tool (GS) is the reference, not a target: nothing here imports, stops or
  changes a GS instance.
- Owner answer of 2026-12-11 stands: a person may share an environment with real data, one
  confirmation per share. The pilot's acceptance still runs on synthetic data.

## Non-goals

- Replacing GS (decided after 2.1, with its author — `road-to-an-environment-with-its-own-room-and-name` Phase 6).
- Host routing, shims, a daemon per environment (same file, all gated on this one's results).

## What the drafts claim and what holds

| # | Claim | Status | Evidence |
|---|---|---|---|
| G1 | consumer-api's `AGENTS.md` tells agents `make start` then `make migrate-and-seed`; that target runs `migrate:customers --fresh` against `CUSTOMER_DB_HOST=consumer-db` on the external network `consumer`, where the main stack's customer DB answers | **derived** at consumer-api `7539b3cdaf` (`API:AGENTS.md:46-56`, `API:Makefile:325, 335-336`, `API:.env.example:129`, `API:docker-compose.yml:244-247`); never executed | Phase 0 |
| G2 | An environment started by Agent Environment drops external networks and refuses forbidden hosts | **holds** in this tree | `AE:src/compose.ts:129-155`, `AE:src/render.ts:118, 165` |
| G3 | consumer-api gives services fixed `hostname`s on the shared network | **derived** (`API:docker-compose.yml:19, 28, 51`) | 0.2 |
| G4 | Three setup faults GS works around: empty DB fails anonymisation; missing `MARIADB_USER`; customer DB missing on first start | **derived**; `MARIADB_USER`'s omission is documented as deliberate in the compose file | 1.1 |
| G5 | Tenant is found by host name; the seed sets `--fqdn=local.consumer.test` | **derived** (`API:Makefile:326`) | 2.2, room file 1.2 |
| G6 | Path profile: `/` and web's `/api/` to web, `/_api/` (prefix stripped) and `/up` to the API, measured working | **holds** on the reading page | `PL:docs/evidence/environment-baseline-reading.md:119-169` |

## Decisions

| ID | Decision | By | Why | Revisit if |
|---|---|---|---|---|
| R1 | Measure the chain read-only first; propose the consumer-api guard only if it reproduces; meanwhile warn | council D1 (c) | the chain is unexecuted, the fix lives in a repository this one does not own, reproduction is cheap | 0.1 cannot be run read-only |
| R2 | Each of the three setup faults is tested on its own; only a reproduced one becomes an upstream ticket; no blanket `MARIADB_USER` fix | council D4 (b) | the faults come from GS's topology; one may share G1's root cause | — |
| R3 | Named actions and a managed terminal before any file in a tree | council D2 (c) | shims share `.git/info/exclude` across worktrees and do not catch a hand-typed `docker compose` | the room file's gate fires |

## Phase 0 — Protect first

- [ ] **0.1 Read-only chain check.** From a container of a second Consumer checkout started by
      hand (not by Agent Environment) on the same engine, resolve `consumer-db` and compare the
      server identity (`SELECT @@server_uuid`) with the main stack's. Pass/fail written down
      before the run: same UUID = chain confirmed. Nothing is migrated, seeded or dropped.
      Result with commands and output on the reading page.
- [ ] **0.2 Agent Environment's own path is closed.** For the Consumer manifest: `forbidden_hosts`
      lists `consumer-db` and the main stack's other fixed names; the rendered Compose config
      shows no external `consumer` network and `CUSTOMER_DB_HOST` resolving inside the
      environment's project; `up` refuses when a forbidden host resolves outside it. Test with a
      decoy main stack.
- [ ] **0.3 Warn where nothing protects.** If 0.1 confirms: Agent Environment's `doctor` and
      Nexus's session card for a consumer-api tree that is not an environment show one warning
      naming the chain and the safe action; off per project.
- [ ] **0.4 The upstream guard, proposed.** A ready patch for consumer-api: `migrate:customers
      --fresh` refuses when the customer DB host is not a service of its own Compose project,
      unless an explicit switch is given; plus one line in its `AGENTS.md` ("in an Agent
      Environment tree use its actions, not `make start`"). Delivered as a patch file and a PR
      text; opened only on OQ-J1. <!-- blocked-by: oq-j1 -->

## Phase 1 — A first start Consumer survives

- [ ] **1.1 Synthetic first start.** Empty volume, test profile: setup runs once; a second start
      on the existing volume works too. Each GS fault (G4) tested on its own with two user
      configurations as fixtures; "customer DB missing" checked for G1's root cause first.
      Result per fault: reproduced (with a ticket text) or not.
- [ ] **1.2 Setup, start, check, repair are four acts.** A normal `up` never repeats the whole
      setup; a failed component is repaired by name, the others stay; no re-seed without a
      stated reason.

## Phase 2 — The reference, on two machines

- [ ] **2.1 Control group.** GS with one code-only instance and one api+web instance, Agent
      Environment with the same revisions. Recorded per side: services, addresses, data source,
      state after return, numbers. Asked of GS's author first (OQ-J2); without them, read-only
      observation of an existing GS install. <!-- blocked-by: oq-j2 -->
- [ ] **2.2 The matrix, automated.** Two environments, A and B:
      routes · tenant with its own test markers · login A and B in **one** browser context at the
      same time (the deciding test for host routing) · logout in A leaves B · a job from A runs
      once, in A; no worker shows "inactive" · a change only in A's web tree shows only in A ·
      gps off → on → off · restart · `remove A` while B runs · the bypass case from 0.1 ·
      the frontend connections: browser → web → login, browser → embedded API, vite → API,
      web → JS build, API → DB / cache / queue / file / mail · one deliberately wrong connection
      that must fail `verified`.
- [ ] **2.3 Measurement rules.** Per run: machine, engine limit, base load, profile, commit per
      repository, image IDs, data class, cache cold or warm, time to `verified`, memory peak,
      disk delta, leftovers after `remove`. Ten paired runs per core profile in alternating
      order; median and maximum; no p95 from ten runs.
- [ ] **2.4 Named actions.** `agent-env run <id> test | migrate | logs | shell` run inside the
      environment's containers; MCP `environment.howto` gives an agent the commands and
      addresses; no file is written into the tree for this.
- [ ] **2.5 Gate G2.** Two environments pass 2.2 on two machines (the owner's Mac and one machine
      of the machine model), with `road-to-an-environment-that-says-what-it-runs` Phases 1–3 in
      place. The result names which room-file gates fired.

## Phase 3 — How many

- [ ] **3.1 Profiles for "eight".** From 2.3's numbers: how many environments fit with two in
      `watch` and the rest on built assets, with and without workers, on the measured engine;
      published as a table on the reading page. Which mix counts as "eight" is OQ-J5.

## Acceptance criteria

- AC-1 0.1 has a written result; if confirmed, 0.3 warns and 0.4's patch exists.
- AC-2 No Agent Environment start can reach a host on the forbidden list (0.2 test green).
- AC-3 2.2 passes on two machines, including the concurrent-login row.
- AC-4 Every GS fault has a per-fault verdict; no blanket upstream PR.

## Stop rules

1. Wrong revision, foreign test data, a job in the wrong environment, lost work or a falsely
   green required check → the stage stops for new starts at once.
2. 0.1 confirms the chain and OQ-J1 is not answered → Agent Environment is not offered for
   Consumer beyond the owner's own machine, and 0.3's warning stays on.
3. Nothing here touches a main checkout or a GS stack's data; `remove` removes only what the run
   created.

## Blockers

### blocker: oq-j1

- **Status:** open
- **Owner:** the owner — a change in consumer-api, another product's repository
- **Blocks:** 0.4
- **What to do:** answer OQ-J1 once 0.1's result is on the reading page.
- **Resolved when:** the owner answered; the patch is opened as a PR or dropped with the answer recorded.

### blocker: oq-j2

- **Status:** open
- **Owner:** the owner — contacting GS's author is an outward act
- **Blocks:** 2.1 (with the author)
- **What to do:** answer OQ-J2; until then 2.1 runs as read-only observation of an existing GS install.
- **Resolved when:** the owner answered.

## Risk register

| Risk | Effect | Answer |
|---|---|---|
| 0.1 run against the real stack by mistake | data loss | read-only query only; pass/fail fixed before; no write statement in the script |
| The second machine differs in engine limit | matrix numbers not comparable | 2.3 records the limit; compare per machine, never pooled |
| GS's author declines | no control group with them | read-only observation (2.1 fallback) |

## Surfaces

| Surface | Change |
|---|---|
| CLI / `--json` | `run <id> <action>`; `doctor` chain warning; snapshots |
| MCP | `environment.howto`, `environment.run` |
| Nexus | the 0.3 warning on a session card; allowlist rows for `run` |
| Windows | Agent Environment: actions on the card |
| Languages | en and de |
| Docs | reading page (0.1, 2.3, 3.1), README "Running commands in an environment" |

**Way out:** the warning is off per project; `run` writes nothing outside the containers; the
reading page is evidence, nothing to remove.

## Owner decisions

| ID | Question | Options | Recommendation |
|---|---|---|---|
| OQ-J1 | May a guard go into consumer-api (`--fresh` refused outside its own Compose project, one `AGENTS.md` line)? | 1 yes, as proposed · 2 only the `AGENTS.md` line · 3 no | 1, once 0.1 confirms |
| OQ-J2 | Ask GS's author to join the comparison and a small PR to GS? | 1 yes · 2 observe only | 1 |
| OQ-J5 | "Eight": eight previews, or eight fully active development stacks? | 1 two in `watch` + six on built assets · 2 eight in `watch` · 3 decide after 3.1 | 3 |

## Estate reconciliation

- Amends `road-to-an-environment-every-tree-can-start`: its Phase 0 measured one environment;
  this is two, with a control group. Its handovers G1–G4 are not duplicated.
- Searched before writing: `grep -rlF -e "migrate-and-seed" -e "server_uuid" -e "consumer-stacks"
  -- agents/roadmaps` — no owner for the chain, the control group or the matrix.
- Not created: an importer for GS configuration, a second manifest format.
