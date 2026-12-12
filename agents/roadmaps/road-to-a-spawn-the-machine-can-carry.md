---
complexity: structural
status: open
tree_pin: 085ea0bb8
origin: analyze:inbox
relates:
  - slug: road-to-an-environment-every-tree-can-start
    relation: informs
    note: "A second reader of the verdict outside Nexus (round inbox-2026-12-i); step 1.5 and the OQ-RA6 note."
  - slug: road-to-a-swarm-judged-by-its-work
    relation: amends
    note: "Adds a `waiting` member state (machine hold) and one start per tick; its non-goal on reservations and leases stays."
  - slug: road-to-one-harness-under-every-product
    relation: extends
    note: "D18 status honesty: a seat the machine held reads `held`, never passed or waived."
  - slug: road-to-session-orchestration
    relation: defers-to
    note: "Parked in NX:agents/roadmaps/later/. Leases with fencing stay there (its Phase 2); this file builds no lease store."
  - slug: road-to-a-solved-task-at-the-bare-price
    relation: consumes
    note: "Throughput is counted in solved tasks (its D4), never in spawns."
  - slug: road-to-agent-config-in-the-platform
    relation: waits-on
    note: "Every AC step here is a handover until writer freeze 6.2."
  - slug: road-to-parts-that-say-what-they-can-do
    relation: informs
    note: "`capacity status --json` is a new readout and needs an `older-cli.ts` row."
---

# Road to a spawn the machine can carry

> **Source:** `agents/tmp.old/inbox-2026-12-ra/` — one owner turn (`chat.txt:7-17`) and two
> assistant drafts answering it (one English with checkbox phases, one German with
> phases P0–P5 and tickets). They are parallel drafts, not revisions; § Draft conflicts
> settles where they disagree. Owner, 2026-12-08:
> "Aktuell starten und verteilen wir Subagents einfach so. Wie wäre es, wenn AC und Nexus
> aber die aktuelle Systemleistung und Ressourcen dabei beachten, und z.B. nur 80 oder 90%
> nutzen, damit das System stabil bleibt." <!-- md-language-check: ignore -->
>
> **Arrivals:** 3 — `inbox-2026-12-ra` (2026-12-08); earlier: the owner demand behind
> AC's archived fleet roadmap (2026-10-20: "five sessions and four subagents each, the
> machine stays usable, no loss of agent quality") and two arrivals on AC's
> `stubs/road-to-runtime-orchestration-substrate.md`. Per `recurring-criticism`: the
> earlier disposition shipped per-event savings and left admission gated behind a
> measurement nobody ran. Outcome: **right, recorded, unreachable** — the gate needs a
> recorded failure and a capture, and Phase 0 is that capture.
>
> `NX:` = `apps/agent-nexus/`, `AC:` = `apps/agent-config/`, `PL:` = repo root.
> Verified at `085ea0bb8`. External systems the drafts studied are described, not named;
> their links are not carried (AGENTS.md § External sources).

## Goal

When several sessions fan out at once, a new agent starts only while the machine has room
for it. The owner's own work stays responsive, a start that waits says why, and no review,
judge or test is skipped because the machine was busy. Agent Config and Agent Nexus read
one verdict about one machine.

## Constraints (acceptance floor)

- **The system stays stable** (owner, `chat.txt:9`) — lands as AC-1.
- **No loss of agent quality** with five sessions and four subagents each (owner,
  2026-10-20) — lands as AC-2.
- **No new AC setting** (owner directive 2026-10-12). A Nexus dial only after OQ-RA1
  (arena 2026-12-12: option 2, one dial, its default from 4.1).
- **Whether a budget may refuse a launch is the owner's** (AC substrate stub, owner-reserved).
- **An unknown machine reading never holds a start**; a failed probe never denies.
- AC stays usable without Nexus. Basic stability is never a paid feature.

## Non-goals

- A scheduler, queue daemon or lease store (SQLite or otherwise) — the substrate stub's
  gated "control store" track (ADR-124 § 6) and the parked leases in
  `NX:agents/roadmaps/later/road-to-session-orchestration.md` Phase 2.
- Killing, suspending or renicing a process that already runs (AC fleet D1) until OQ-RA3
  (arena 2026-12-12: option 1, start-time priority only; running processes stay untouched).
- A self-tuning limit (no per-turn latency signal exists to tune on).
- Containers per local agent; remote placement ranking in v1.
- Any edit under `AC:` from this repository before writer freeze 6.2.
- Effort estimates.

## What the tree says (verified at 085ea0bb8)

| # | Fact | Evidence |
|---|---|---|
| R1 | No product code reads the machine before a start; `os.loadavg`/`freemem` appear only in measurement scripts | `NX:scripts/measure-*.mjs`; no `sysinfo` in either `Cargo.toml` |
| R2 | AC's only concurrency setting is `subagents.max_parallel` (default 3), passed to the host as an env cap; nothing in it reads the machine or other sessions. The resume gap is stated in the setting's own description (Claude Code 2.1.306), not re-tested here | `AC:src/server/schemas/settings.ts:346`, `AC:src/scripts/_lib/host_env_write.ts:50` |
| R3 | The spawn guard is shadow-only and counts open dispatches per repository | `AC:src/scripts/hooks/spawn_guard_shadow_hook.ts:194-198, 324-331` |
| R4 | The machine-wide session register counts sessions, not subagents or weight | register root `AC:src/scripts/_lib/session_register.ts:349-351`; "counting sessions but not subagents" `AC:agents/roadmaps/stubs/road-to-runtime-orchestration-substrate.md:11` |
| R5 | "Pressure" in AC means plan quota, not memory or CPU | `AC:src/scripts/_lib/pressure_state.ts:1-10` |
| R6 | Documented fan-out shapes (6–8 implementers) disagree with the cap of 3; a fourteen-lane run saturated CI | `AC:src/agent-src/contexts/execution/subagent-topologies.md:16`, `…/process-full-all.md:70-74` |
| R7 | A swarm starts up to 12 full sessions in sequence; member states have no `waiting` | `NX:src/commands/swarm.ts:175-194`, `NX:src/swarm-plan.ts:110`, `NX:src/swarms.ts:32` |
| R8 | Nexus start admission checks the account only | `NX:src/start-admission.ts:1-12` |
| R9 | The only local load ceiling is for simulated visitors | `PL:packages/harness/src/load.ts:31-32` |
| R10 | AC's test suite takes half the cores per run | `AC:vitest.config.ts:238` |
| R11 | AC and Nexus keep state under different roots | `AC:src/scripts/_lib/user_global_paths.ts:43-50`, `NX:src/profiles.ts:18` |
| F1 | A process-tree reader with pid + start-time identity already exists for crowd runs | `NX:src/crowd-runs.ts:611-780`, `NX:src/start-mode.ts:137,181` |
| F2 | The machine already ran out once: "tmux could not fork (pty limit reached)" | `PL:agents/roadmaps/road-to-one-session-behind-every-door.md` AC5, commit `e7ee25108` (2026-12-07) |
| F3 | Harness reviewer seats start sessions too | `PL:packages/harness-seats` |
| F4 | ADR-249 permits a supervised resident process under four conditions the owner judges — the "AC forbids a resident process" premise of one draft is stale | `AC:docs/decisions/ADR-249-supervised-resident-process-permitted-under-governance.md` |
| F5 | The real weight of one agent's process tree on the owner's machine is unmeasured | no `agent-tree-weight` evidence in `PL:docs/evidence/` |

## How it works

```mermaid
flowchart LR
  S[Sampler<br/>one writer: Nexus service,<br/>else AC status-line tap] --> V[(verdict file<br/>go · hold · unknown<br/>+ reason + age)]
  V --> N[Nexus start paths<br/>swarm · session · harness seat]
  V --> A[AC spawn line<br/>shadow first]
  N -->|hold| W[member `waiting`<br/>reason shown<br/>start anyway]
  N -->|go / unknown| G[start, one per tick]
  A -->|shadow| L[spawn log: would hold]
```

Tiers decide what a hold may delay: `interactive` (the owner's own start) never waits;
`verify` (review, judge, test seat) waits but is never dropped and never reads as passed;
`batch` and `background` wait.

## Draft conflicts and how this file settles them

| # | Draft A (English) | Draft B (German) | Settled |
|---|---|---|---|
| X1 | unknown signal never holds | unavailable authority defers starts | never holds; OQ-RA4 confirms |
| X2 | owner can "start anyway" | no force-start past hard limits | start anyway lifts the machine hold only, never a harness gate |
| X3 | a fixed reserve; 80/90 % only as test numbers | percentage profiles Eco/Balanced/Dedicated | the owner's 80 and 90 % run as shadow candidates; dial shape is OQ-RA1 |
| X4 | no self-tuning | adaptive arm in P4 | deferred until Phase 0 produces a per-turn signal |
| X5 | never touch running processes | cgroups, Job Objects | owner-gated (OQ-RA3), reopens AC fleet D1 |
| X6 | verdict file, no store | lease authority on SQLite | verdict file; leases stay parked |
| X7 | new `packages/capacity` | `packages/agent-core` module | `NX:src/capacity/` first, promoted when AC consumes it (OQ-RA6, platform R5); arena 2026-12-12: promoted now (3.9) |
| X8 | AC edits after the freeze | ignores the freeze | freeze holds; AC phases are handovers |

## Phase 0 — Measure (blocks every threshold)

- [x] **0.1 Tree weight.** `PL:scripts/measure-agent-tree.mjs`, reusing the descendant reader
      of `NX:src/crowd-runs.ts:697-780`: RSS and CPU of one hosted session's whole tree, split
      into agent process, tool children and MCP servers. verify:
      `PL:docs/evidence/agent-tree-weight-<date>.jsonl` with all three shares.
      done (2026-12-10): `PL:scripts/measure-agent-tree.mjs` (`ps` with `lstart` identity, classes agent / tool / mcp, command lines never written); `PL:tests/measure-agent-tree.test.mjs` 6 (macOS CRLF + Linux `ps` shapes, MCP table, no command text, vanished/reused root, live walk over the test's own children; 2 red with the MCP classifier neutralised). One read-only run on the owner's Mac against a hosted session (`claude --resume` under the host's hook settings), 5 samples × 2 s: `PL:docs/evidence/agent-tree-weight-2026-12-10.jsonl` — 4.0–4.7 GB per tree, agent 2.65 GB steady, tool children 1.3–2.1 GB and almost all CPU, mcp 0 (that session's MCP servers are remote). Windows reports unsupported. The owner's five × four case is 0.2.
- [ ] **0.2 The owner's case: five sessions × four subagents.** Record memory pressure (Linux
      PSI; macOS `memory_pressure -Q` + `vm_stat`) and CPU every 2 s for ten minutes. The same
      capture discharges AC's `stubs/road-to-per-turn-hook-economy-host-repro.md` reading
      (handover H4). verify: names the first signal that moved before the machine felt slow, or
      says none did. blocked: owner's machine.
      blocked (2026-12-10): owner-run — five sessions × four subagents on the owner's Mac needs his signed-in accounts and real agent sessions; no lane may start them. The sampler it needs ships in Phase 1 (`agent-nexus capacity status --json` every 2 s).
- [ ] **0.3 Reading page** `PL:docs/evidence/agent-tree-weight-reading.md`: weight per agent,
      share of tool children, the leading signal, and the 80 % / 90 % candidates applied to it.
      verify: decides whether Phase 5 starts.
      blocked (2026-12-10): reads 0.2's capture, which is owner-run.
- [x] **0.4 Recorded failures.** Write the fourteen-lane run (R6) and the pty limit (F2) as
      candidates for the substrate stub's "recorded failure" gate (handover H1).
      verify: both rows with dates and evidence paths in H1's text.
      done (2026-12-10): § Handovers › "H1 text" carries both rows with dates and evidence (AC `e1a29be92`, PL `e7ee25108`) plus the third arrival; pasting it into AC's stub is the H1 handover (writer freeze 6.2).

## Phase 1 — One reader, one verdict (Nexus first)

- [x] **1.1 Contract** `PL:docs/contracts/machine-capacity.md`: file location under a root both
      products read, fields (`verdict`, `reason`, `sampledAt`, `tier`, `writer`), staleness after
      10 s, "unknown never holds", writer election. verify: `pnpm sources:check` passes; contract
      linked from `docs/contracts/` index.
      done (2026-12-10): `PL:docs/contracts/machine-capacity.md` (location `<Nexus ROOT>/capacity/verdict.json`, fields, reason codes, 10 s staleness, unknown never holds, one writer = the service owning `daemon.pid`, tiers, settings with the council's defaults, way out), linked from `PL:docs/contracts/README.md`; `node scripts/check-sources.mjs` passes.
- [x] **1.2 Readers** in `NX:src/capacity/`: Linux PSI + `MemAvailable` + cgroup v2 quota; macOS
      pressure level + `vm_stat` (free + speculative + inactive count as available); Windows
      available memory with CPU `unknown`; WSL load average ignored. verify: fixtures for idle
      macOS, idle WSL, a quota-limited container and a hung probe, each producing the expected
      reading; Windows CI row green.
      done (2026-12-10): `NX:src/capacity/` readers with injectable sources: Linux PSI (the cgroup's own `memory.pressure` when confined) + `MemAvailable` + cgroup v2 `memory.max`/`cpu.max`; macOS pressure level + `vm_stat` (free + speculative + inactive available); Windows available memory, CPU unknown; WSL load ignored. `NX:tests/capacity-readers.test.ts`: fixtures `macos-idle`, `wsl-idle`, `container-quota`, a hung probe, Windows, CRLF parsers. The Windows CI row runs on the PR.
- [x] **1.3 Pure verdict.** `(sample, reservations, tier) → go | hold | unknown` with a reason.
      Candidates r10 / r15 / r20 (use 90 / 85 / 80 %) computed side by side. verify: unit table
      covering every tier × verdict; `interactive` is never `hold`.
      done (2026-12-10): `NX:src/capacity/verdict.ts` pure `verdict(sample, reserved, tier, settings, state)`: stable reason codes, candidates r10/r15/r20 side by side, any holding signal holds, no usable signal → unknown, two-sample debounce, +3-point hysteresis. `NX:tests/capacity-verdict.test.ts` (every tier × verdict, interactive never hold, unknown never holds, each signal's reason).
- [x] **1.4 Probe back-off.** A hung probe yields `unknown` within 1 s and is retried with
      back-off; at most one probe process alive. verify: fixture with a probe that never exits.
      done (2026-12-10): `NX:src/capacity/probe.ts`: unknown within 1 s, the hung process ended, exponential back-off reset by a success, one probe alive at most. `NX:tests/capacity-probe.test.ts` 4 (fixture `hung-probe.mjs` that never exits; no process left).

- [x] **1.5 A reader outside Nexus** (round `inbox-2026-12-i`). Agent Environment, a separate
      product, reads the verdict before an environment start and must work without Nexus. The
      contract gains one section: how a product that does not import `NX:` finds
      `verdict.json` (the Nexus root's resolution order, stated as data, not code), and that an
      absent or stale file is `unknown`, never a hold. The product reads the container engine's
      own limit itself (its finding S8: the engine's 16 GiB bind before the 128 GiB machine);
      the verdict does not take that on. verify: the contract section exists and a fixture
      outside `apps/agent-nexus/` resolves the file from it; `pnpm sources:check` passes.
      Note for OQ-RA6: this is a consumer outside Nexus that is not AC. Option 1's trigger
      ("once AC consumes it") does not fire on it, because the product reads the file, not the
      readers; if it ever imports the readers, that is the trigger.
      done (2026-12-12): `PL:docs/contracts/machine-capacity.md` § Readers outside Nexus — the resolution order as a `json capacity-resolution` block (`AGENT_SWITCH_HOME`, else `~/.agent-switch`; `capacity/verdict.json`; 10 s), absent/unreadable/partial/stale = `unknown` that never holds (a record counts only when whole), read-only, the product's own engine limit stays its own, and the OQ-RA6 note. `PL:tests/capacity-verdict-outside.test.mjs` 8 (resolves the file from the block in a temp folder outside `apps/agent-nexus/`; a fresh partial record reads `unknown`; drift guard against `NX:src/profiles.ts` `ROOT`, `verdict-file.ts`'s path and the writer's and reader's default to it, and `STALE_MS`; seen red with the data changed and with the whole-record check removed); runs in the platform job's `node --test tests/*.test.mjs` on every PR. `node scripts/check-sources.mjs` passes.

## Phase 2 — Agent Config writes and reads it in shadow (handover H2, after 6.2)

- [ ] **2.1** AC status-line tap writes the verdict beside `pressure_state` when no Nexus service
      holds the writer role.
- [ ] **2.2** Spawn line gains a third field `machine` (beside `rate_window`, `plan_window`).
- [ ] **2.3** The global session register carries each session's open-dispatch count.
- [ ] **2.4** A read-only report over the shadow log: how often each candidate would have held.
      verify (all four): AC tests in AC's repository; nothing here edits `AC:`.
      blocked: writer freeze 6.2 (`road-to-agent-config-in-the-platform`).

## Phase 3 — Nexus holds its own starts

- [x] **3.1 Writer role.** `NX:src/service.ts` / `NX:src/daemon.ts` samples on its own 2 s interval
      and writes the verdict file. verify: `PL:tests/contract/one-writer.test.mjs` gains the
      verdict-file case; a second writer refuses.
      done (2026-12-10): `NX:src/daemon.ts` `startCapacityTick` / `capacityTickOnce` (2 s, started after the daemon lock is held, stopped on exit) samples and writes the verdict file, then resumes one held member. `PL:tests/contract/one-writer.test.mjs` +3 (the owner is the only writer beside a second Nexus and beside Switch; a Nexus waiting beside Switch writes no verdict file) — 11/11; red with the tick disabled in `dist/daemon.js`.
- [x] **3.2 Swarm member `waiting`.** `NX:src/swarms.ts` gains the state with a reason;
      `NX:src/commands/swarm.ts` starts one member per tick and holds `batch` members on `hold`.
      verify: test with a fake verdict `hold` → members wait, `go` → they start one per tick.
      done (2026-12-10): `MemberState` gains `waiting` with `waitReason` (a reason code only, free text dropped on read) and `waitingSince`; `swarm start` starts member 1 as the person's own start (`interactive`), members 2..n as `batch`, one per 2 s tick, recorded `waiting` on `hold`, returning after a 30 s hold; with the hold setting off they start (shadow). `NX:tests/swarm-capacity.test.ts` 18 (seen red first).
- [x] **3.3 Shown where it waits.** `swarm status --json` carries `waiting` + `reason`;
      `NX:gui/src/v3/swarm.tsx`, `NX:gui/src/v3/sessions.tsx` and `subagent-view.tsx` show the
      reason; a "start anyway" action lifts the machine hold for that member only. Strings via
      `t()` in en and de. verify: GUI tests per state; CLI snapshot; `older-cli.ts` row.
      done (2026-12-10): `swarm status --json` members carry `state: waiting`, `waitReason`, `waitingSince`; `swarm start-member <id> <n>` (start anyway, machine hold only). Window: `NX:gui/src/v3/swarm.tsx` (Waiting · reason · time, Start anyway), `sessions.tsx` pressure chip (readout variant with the hold off), `tray.tsx` line, Settings › Advanced toggle (`v3/capacity.tsx`); `subagent-view.tsx` unchanged — native subagents are not held by Nexus. en + de (`capacity` namespace, `tp()` counts). Tests: `gui/src/v3/capacity.test.tsx`, `swarm.test.tsx`, `tray.test.tsx`, `sessions.test.tsx`; allowlist cases; `older-cli.ts` rows `capacity status`, `capacity hold`, `swarm start-member`; help snapshots.
- [x] **3.4 Live weight replaces the reservation.** The verdict function counts each start it
      just admitted as an in-memory reservation (no store, no lease, nothing across restarts)
      until the measured tree weight (F1 reader) replaces it. verify: a burst of four starts never
      admits more than the free share allows in a simulated sample stream.
      done (2026-12-10): in-memory `Reservations` (default 1024 MiB per admitted start, interactive included, expiring after 90 s or replaced by a measured weight; nothing stored, nothing across restarts). `NX:tests/capacity-verdict.test.ts` "a burst of four starts never admits more than the free share allows". The F1 live-weight feed into the replacement is not wired yet; until then the TTL and the live memory reading correct the estimate.
- [ ] **3.5 Held starts resume, once.** The Nexus service owns pending starts: a held member or
      seat is recorded by id only (no task text) as `waiting`; each tick with `go` starts one,
      idempotent by member / seat id; `swarm end` and session end clear their pending entries
      before the next tick; without the service, `swarm start` returns with members `waiting`
      and the next `swarm status` or service start resumes them. verify: tests for resume after
      `hold → go`, no duplicate start across two ticks and a restart, `swarm end` between ticks
      leaves nothing started, and a held seat that later runs (AC-2).
      partly done (2026-12-10): `resumeWaiting` (service tick, else one per `swarm status` when no service owns `daemon.pid`) starts one held member per tick, claimed under the swarms lock (`claimMember`, idempotent by swarm id + member index); the task is read back from the members' transcripts and checked against `taskSha` (D8: never stored), else the member fails with a reason; `swarm end --yes` turns unclaimed waiting members `failed`; a claim whose process died fails rather than starting twice. `NX:tests/swarm-capacity.test.ts` (resume after hold → go, no duplicate across two ticks and a restart, end between ticks starts nothing, mismatched task fails). After review: the swarm start process owns its swarm while it ticks (`starter`, pid + start time), so the service never admits against the same headroom; a member started later is pinned at the starter's stored permission ceiling (`start.ceiling`, `AGENT_NEXUS_START_CEILING` can only lower it); a start landing in an ended swarm is ended at once; an unread task keeps the member waiting (`task-unread`, fails after 10 min); `planned` members of an interrupted start become `waiting` (`interrupted`); only a Nexus-owned `daemon.pid` counts as the service; the service starts members in a child (`swarm start-member`, one at a time, killed after 180 s) so its tick never blocks.
      blocked (2026-12-12): the held-seat case (AC-2) — the seat side is built in 3.7 (a held seat reads `held`, the gate stays shut, the same review runs once the machine has room: `PL:packages/harness-seats/test/machine-hold.test.mjs`), but no product starts harness seats yet, so there is no pending seat for the Nexus service to own and resume; it waits on the first product that runs seats (`road-to-one-harness-under-every-product`).
- [x] **3.6 The hold can be turned off.** `agent-nexus capacity hold off | on | status [--json]`
      switches Nexus back to shadow (readout only) without stopping the service; a held start
      then proceeds on the next tick. verify: CLI snapshot; with `off`, a `hold` verdict starts
      members; `on` restores holding.
      done (2026-12-10): `agent-nexus capacity hold on|off|status [--json]` (default off = shadow: `wouldHold` only), `capacity set <key> <value|default>`, `capacity clear` (removes the verdict file). `NX:tests/capacity-state.test.ts` (hold off never holds but says it would; on holds batch), `NX:tests/swarm-capacity.test.ts` (hold off + hold verdict → members start), CLI snapshots.
- [x] **3.7 Seats are `verify`.** Harness seat starts (`PL:packages/harness-seats`) carry tier
      `verify`; a held seat reads `held` on every surface, never passed or waived.
      verify: turn-end test keeps the gate shut while a seat is held.
      done (2026-12-12): `SEAT_TIER = 'verify'`; harness setting `seats.machineHold` (default off: the machine is never read, nothing changes; `PL:packages/harness/src/settings.ts`, re-vendored into Nexus). On, `convene` asks `machine('verify')` — default `machineHold` of `PL:packages/capacity` on the verdict file, which holds only on a fresh `hold` from a writer whose hold is on — once, before the first seat call (a review is one start; admitted, it runs to its end, so a retry never replays answered seats); a hold returns decision and status `held` (new in `NET_STATUSES` and the convergence schema, which refuses `held` mixed with a run) without calling a seat and without a breaker failure; unknown, stale, an empty reason or a throwing check never misreads; code-decided cases decide first; off, the first seat is still called before `convene` returns. `PL:packages/harness-seats/test/machine-hold.test.mjs` 11 (the gate stays shut on every try while held, then the same review runs; seen red, and red again with the check neutralised), `machine-default.test.mjs` 3 (the verdict file in a temp `AGENT_SWITCH_HOME`), `PL:packages/harness/test/settings.test.mjs`. Surfaces: no product starts seats yet, so CLI, GUI, allowlist and stores need nothing; READMEs of both packages and `PL:docs/contracts/machine-capacity.md` § Tiers. Way out: the setting off.
- [x] **3.8 `agent-nexus capacity status [--json]`**, read-only; also over `remote rpc` and as the
      MCP tool `capacity_status`. verify: CLI snapshot, MCP contract row in `PL:docs/contracts/mcp.md`.
      done (2026-12-10): `capacity status [--json]` (fresh verdict file, else a live sample; `waiting` from `countWaitingMembers`), `remote rpc` `capacity.status` (read-only view), MCP `capacity_status` (read verb behind the catalog) with its row in `PL:docs/contracts/mcp.md`. `NX:tests/capacity-state.test.ts` (shape, rpc, mcp, way out), help snapshots, `older-cli.ts` rows.
- [x] **3.9 The readers move to `packages/capacity`** (OQ-RA6 = 2, arena 2026-12-12; D4).
      The sampler, the verdict reader and the resolution order of
      `PL:docs/contracts/machine-capacity.md` live in `packages/capacity`, vendored into Nexus
      the way `packages/accounts` is; `NX:src/capacity/` re-exports the copy.
      verify: Nexus capacity tests unchanged and green; the package's own tests; the vendor
      drift test; `node scripts/check-boundaries.mjs` passes with `packages/harness-seats`
      importing the package.
      done (2026-12-12): `PL:packages/capacity` (`probe`, `sample`, `verdict`, pure `settings`, `verdict-file` with `capacityRoot` / `CAPACITY_ROOT` — the contract's resolution order, fixed at load like Nexus's `ROOT` — and `hold`), `bin/vendor.mjs` → `NX:src/vendor/capacity`; `NX:src/capacity/{probe,sample,verdict,verdict-file}.ts` are one-line re-exports, `settings.ts` keeps only the store; `NX:project.json` and harness-seats gain `packages-capacity`. Tests: package 19 (`package`, `verdict-file` — after review also a foreign `writer.product` and an inherited `active` are no record —, `hold`), `PL:tests/capacity-vendor.test.mjs` 5 (drift, re-export only, CRLF), `PL:tests/capacity-verdict-outside.test.mjs` 8 with the drift guard moved to the package (red with the env var changed); Nexus `tests/capacity-*.test.ts` + `swarm-capacity.test.ts` 75 unchanged; `node scripts/check-boundaries.mjs` passes with `PL:packages/harness-seats` importing the package.

## Phase 4 — Agent Config holds (owner-gated, handover H3)

- [ ] **4.1** Threshold derived from the Phase 2 shadow log per AC's concern-activation policy.
- [ ] **4.2** Owner ruling OQ-RA2 recorded on the substrate stub.
      blocked: OQ-RA2 (owner; whether a budget may refuse a launch is owner-reserved) and writer
      freeze 6.2 (the stub is AC's). Advisory input for the owner: arena 2026-12-12, 16 of 16 for
      option 1 (AC may hold, after the 4.1 data).
- [ ] **4.3** `batch` / `background` spawns are held with the host's own wording; `verify` waits;
      `interactive` passes. verify: AC turn-end test keeps the gate shut on a held review.
      blocked: OQ-RA2 (owner) and writer freeze 6.2.

## Phase 5 — Heavy children (only if 0.3 says tool children dominate)

- [ ] **5.1** A named slot for full test runs, shared across sessions.
- [ ] **5.2** Core-sized suites divide workers by live sessions instead of a fixed half (R10).
      verify: 0.2 re-run shows the pressure share of test children falls.
      blocked (2026-12-10): starts only if 0.3 says tool children dominate; 0.3 waits on the owner-run 0.2.

## Phase 6 — Declared capacity for remote hosts (deferred)

- [ ] **6.1** A remote host declares its capacity; `remote rpc` reads its verdict read-only.
      Trigger: a session is started on a remote host through `remote rpc`.
      blocked (2026-12-10): deferred until its trigger; no session is started on a remote host through `remote rpc` yet.
      reader: `NX:src/remote-capacity.ts` (`readRemoteCapacity`, capacity roadmap 2.1, 2026-12-12) reads a remote host's verdict over the owner's SSH login, read only, with a timeout; 6.1 reuses it once its trigger fires. Not ticked: no remote host declares its capacity yet.

## Acceptance criteria

- **AC-1 (stable):** in the 0.2 case re-run after Phase 3, no OOM kill and no `critical` memory
  pressure interval attributable to managed starts; the owner's interactive proxy (named in 0.3)
  stays within its baseline.
- **AC-2 (no quality loss):** every review, judge or test seat a hold delayed ran later; zero
  sessions read "checked" with a held seat; the gate set is identical with and without pressure.
- **AC-3 (both products):** AC's spawn line and Nexus's start paths read the same verdict file.
- **AC-4 (the owner's numbers):** the shadow report shows the 80 % and 90 % candidates beside the
  derived threshold.
- **AC-5:** no new AC setting; a Nexus dial only after OQ-RA1.
- **AC-6:** an unknown or stale reading never holds a start.
- **AC-7:** every way in has a way out (§ Surfaces).
- **AC-8:** en + de for every new string; counts ("n waiting") through `tp()` with `_one` /
  `_other` keys and the same placeholders in both languages; an `older-cli.ts` row for every new
  readout.

## Stop rules

- 0.3 shows the machine never came near pressure in the owner's case → Phases 3–5 stop; the
  readout (3.8) alone ships.
- A hold ever drops a `verify` seat → the hold reverts to shadow until fixed.

## Handovers (AC, as AC roadmap steps)

| Id | What | Where in AC |
|---|---|---|
| H1 | Arrival + the two recorded failures as candidates for the track-3 gate | `stubs/road-to-runtime-orchestration-substrate.md` |
| H2 | Phase 2 (status-line writer, spawn-line field, register count, report) | new AC roadmap after 6.2 |
| H3 | Phase 4 (hold, owner-gated) | same |
| H4 | Pointer: 0.2 is the capture the stub owes | `stubs/road-to-per-turn-hook-economy-host-repro.md` |

### H1 text — recorded failures for the substrate stub's track-3 gate (0.4)

To be pasted into AC's `stubs/road-to-runtime-orchestration-substrate.md` in AC's
repository (writer freeze 6.2: not edited from here). Both rows are candidates for its
"recorded failure" gate; OQ-RA7 asked whether the first one counts alone (arena 2026-12-12:
no, only together with a Phase 0 capture).

| Date | Failure | Evidence |
|---|---|---|
| 2026-12-01 (recorded) | A `/roadmap:process-full` run started fourteen lanes at once: CI saturated and every lane was lost to the spend limit together. The cap of two lanes was written down after it. | `AC:src/agent-src/contexts/execution/process-full-all.md:70-74`, added in AC commit `e1a29be92` |
| 2026-12-07 | On the working machine tmux could not fork a pane ("pty limit reached") while several sessions and test suites ran, so a hosted-session test could not run green that day. | `PL:agents/roadmaps/road-to-one-session-behind-every-door.md`, the AC5 `open (2026-12-07)` line added in commit `e7ee25108` (resolved later by `f956c6043`) |
| 2026-12-10 | Arrival 3 of the owner demand (`inbox-2026-12-ra`): "only use 80 or 90 % so the system stays stable". | this roadmap's Source line |

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| Lease store with fencing | `later/road-to-session-orchestration.md` Phase 2 is pulled |
| OS limits on running processes (cgroups, Job Objects, nice) | OQ-RA3 answered "limits" |
| Adaptive limit | 0.3 names a per-turn latency signal |
| Remote placement ranking | Phase 6 done and two hosts in use |
| GPU / local inference class | a local model runs under Nexus |

## Risk register

| Risk | Sign | Answer |
|---|---|---|
| Native subagents have no pre-spawn hook | AC holds only advise | shadow first; host wording; measured share |
| Lagging signal admits a burst | pressure spikes after a fan-out | one start per tick + reservation until live weight |
| macOS cache counted as used | holds on an idle Mac | `vm_stat` availability (1.2 fixture) |
| WSL / container misread | holds or never holds | fixtures from the documented failures of a public orchestrator |
| A held `verify` seat starves | review waits for hours | tier never shed; age shown; start anyway |
| Sampler costs what it saves | CPU of the writer visible | one writer; hooks never sample; overhead measured in 0.2 |
| Two writers race | flapping verdict | one-writer contract (3.1) |
| Phase 0 never runs | thresholds stay guesses | explicit `blocked:` lines; owner asked once |

## Surfaces

| Surface | Change |
|---|---|
| Window | swarm member `waiting` + reason; session list pressure chip; subagent view held — `NX:gui/src/v3/` |
| Tray | pressure state + "n waiting" — `NX:gui/src/tray-main.tsx`, `NX:gui/src-tauri/src/tray.rs` |
| Pet | needs nothing: the pet shows attention, not load |
| Allowlist | `capacity status --json`, `capacity hold off / on / status`, `swarm start-member` (start anyway) — `NX:gui/src-tauri/cli-allowlist.json` + cases |
| CLI text / `--json` | `capacity status`, swarm reason; help + snapshots; `older-cli.ts` row |
| remote rpc / MCP | read-only `capacity status` / `capacity_status`; `PL:docs/contracts/mcp.md` |
| Languages | every string en + de |
| Platforms | macOS, Linux, Windows readers (1.2); Windows CPU `unknown` |
| Providers | Claude (host cap env), Codex (thread cap), Antigravity (advisory) — `NX:src/providers.ts` |
| Switch bridge | needs nothing: Switch starts no sessions |
| Stores | verdict file + shadow log in `NX:store-manifest.json` with `delete_path` |
| Docs | contract + Starlight page "Why is my swarm member waiting?" |

**Way out:** verdict file and shadow log → `delete_path`; writer role → `agent-nexus service
uninstall`; held members → start anyway or `swarm end`; the hold itself → `agent-nexus capacity
hold off` (3.6) without touching the service; an AC-written verdict (Phase 2) → AC's own
uninstall path, named in handover H2; AC's hold → back to shadow (the activation policy's
reverse trigger).

## Decisions

| Id | Decision | By |
|---|---|---|
| D1 | One verdict file, one writer, no store | agent (settles X6) |
| D2 | Unknown never holds | agent, confirmed by OQ-RA4 |
| D3 | Start anyway lifts only the machine hold | agent (settles X2) |
| D4 | Readers move to `packages/capacity` now (was: start in `NX:src/capacity/`) | arena 2026-12-12, OQ-RA6 = 2 |

## Decisions open for the owner

**OQ-RA1 — How do you set the headroom?** You suggested "80 or 90 %".
1. No dial — the threshold is derived from Phase 0 and shown.
2. One Nexus dial "keep this much free for me", default from 4.1.
3. Profiles (Eco / Balanced / Dedicated).
Recommendation: 2 — your 80/90 idea becomes one visible choice and one setting.

**OQ-RA2 — May Agent Config hold a batch spawn once the four activation conditions hold?**
1. Yes, after the 4.1 data. 2. Shadow only, forever. 3. Only Nexus holds.
Recommendation: 1.

**OQ-RA3 — May Nexus start its own sessions at lower priority, and later limit running ones?**
1. Start-time priority only. 2. Also OS limits on running processes. 3. Neither.
Recommendation: 1 — reopens AC's fleet D1 only for start time.

**OQ-RA4 — A stale or unknown reading:** 1. never holds. 2. defers governed starts.
Recommendation: 1.

**OQ-RA5 — "Start anyway" for every tier?** 1. Every tier, machine hold only. 2. Not `background`.
Recommendation: 1.

**OQ-RA6 — Where do the readers live?** 1. `NX:src/capacity/` until AC consumes them, then
`packages/capacity`. 2. `packages/capacity` now. Recommendation: 1 (platform R5).

**OQ-RA7 — Does the fourteen-lane run count as the recorded failure the substrate stub asks for?**
1. Yes. 2. Only together with a Phase 0 capture. Recommendation: 1.

**Arena answers (2026-12-12).** The owner's standing instruction routes these questions to the
AI council or an arena; the council's seats have not answered since 2026-12-07, so an arena ran:
16 seats (12 Claude over six profiles, Opus and Sonnet; 2 Codex; 2 Antigravity), each alone,
neutral prompt with the question, a context excerpt and the options verbatim, no recommendation
shown; ≥ 60 % decides, a split goes to the owner. Each verdict is a default the owner can
change — except where this file reserves the question to the owner (OQ-RA2): there the tally
is advice only. Prompt, raw answers and tally: `PL:agents/runtime/council/arena-2026-12-12/` (local).

| Id | Tally | Verdict | Majority reason | Dissent | Revisit if |
|---|---|---|---|---|---|
| OQ-RA1 | 2: 14 · 1: 2 | **2**, one Nexus dial, default from 4.1 | one visible choice for the owner's 80/90 % idea, seeded from data | 1: a derived, shown threshold avoids an unmeasured dial | 4.1's data shows one fixed threshold fits every machine measured |
| OQ-RA2 | 1: 16 | **advisory only: 1** (AC may hold, after the 4.1 data) — stays the owner's: a hold refuses a launch, which this file reserves to the owner ("Whether a budget may refuse a launch is the owner's") | evidence-gated rollout behind the four conditions | none | — |
| OQ-RA3 | 1: 16 | **1**, start-time priority only | no mid-flight disruption; AC fleet D1 stays for running processes | none | a measured overload caused by already-running sessions |
| OQ-RA4 | 1: 15 · 2: 1 | **1**, never holds (D2 stands) | a broken reader must not lock out starts | 2 (one Codex seat): defer rather than assume capacity | a recorded overload during a stale reading |
| OQ-RA5 | 1: 14 · 2: 2 | **1**, every tier, machine hold only (D3 stands) | "Start anyway" is a person's explicit override | 2: keep unattended `background` work under the hold | `background` starts forced through cause an overload |
| OQ-RA6 | 2: 15 · 1: 1 | **2**, `packages/capacity` now | Switch already reads the verdict outside Nexus and check-boundaries forbids importing `NX:src/capacity/`, so R5's second consumer exists | 1: Switch reads a file, not code; keep in Nexus until AC consumes it | — (D4 changes with it) |
| OQ-RA7 | 2: 16 | **2**, only together with a Phase 0 capture | an unmeasured overload proves the problem but gives no baseline | none | — |

## Estate reconciliation

- `NX:…/road-to-a-swarm-judged-by-its-work.md`: Phase 2 gains step 2.7 (`waiting`, machine hold)
  pointing here; non-goal on reservations unchanged.
- `PL:…/road-to-one-harness-under-every-product.md`: D18 gains the `held` sentence (3.7).
- `NX:…/road-to-parts-that-say-what-they-can-do.md`: no change; its readout rule is carried by AC-8 here.
- `NX:…/later/road-to-session-orchestration.md` (local, parked): arrival line; leases stay there.
- AC substrate stub and hook-economy stub: H1, H4 — written in AC's repository, not here.
- `PL:…/road-to-a-tree-of-its-own-and-one-step-to-ship.md`: its "resource allocator" kill row
  concerns worktree birth; disjoint, no change.
