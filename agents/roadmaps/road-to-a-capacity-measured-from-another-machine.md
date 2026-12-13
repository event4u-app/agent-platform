---
complexity: structural
status: open
tree_pin: a65af2e36
origin: analyze:inbox
relates:
  - slug: road-to-a-crowd-that-asks-before-it-arrives
    relation: amends
    note: "Its RQ9 (arena 2026-12-12: option 2) is this file. It lifts that file's non-goal 'load from several machines' for machines the owner owns, and adds a capacity statement beside CD9 only for runs this file starts."
  - slug: road-to-a-spawn-the-machine-can-carry
    relation: consumes
    note: "The machine verdict (`packages/capacity`, step 3.9) records the generator machine's state. Its Phase 6 (a remote host's verdict over `remote rpc`) and this file's 2.1 read the same method; whichever lands first builds the reader."
  - slug: road-to-one-harness-under-every-product
    relation: depends-on
    note: "`Load`, `decideLoad` and the target classes (D19, 1.10–1.12) gate every step here unchanged."
---

# Road to a capacity measured from another machine

> **Source:** `agents/roadmaps/road-to-a-crowd-that-asks-before-it-arrives.md`,
> RQ9. The owner, 2026-12-03 (`agents/tmp.old/inbox-2026-12-d/m2/chat.txt:609`):
> "Performance und Last … verbessern, bevor es online geht". RQ9 asked whether
> that includes capacity; the arena of 2026-12-12 (16 seats, record
> `agents/runtime/council/arena-2026-12-12/`, local) answered **option 2, 10 of
> 16: also capacity, as its own roadmap with more than one machine**. Dissent
> (6): keep the crowd to defects. Revisit if this file finds no second machine
> to run on. <!-- md-language-check: ignore -->
>
> **Pins:** `main@a65af2e36`; `packages/capacity` at `refactor/capacity-package@e5aae584a`
> (PR #141, open when this file was written). `NX:` = `apps/agent-nexus/`,
> `CAP:` = `packages/capacity/` at that branch pin, `PL:` = repository root.
>
> **Review:** Codex read-only pass over the first draft (2026-12-12, findings on:
> citations, the ramp's confirmation and hash, cross-machine claims, separation
> evidence, repetition outcomes, way out); all folded in below.

## Goal

The owner can ask "how many visitors does my staging site carry before it breaks or
slows past my limit?" and get one statement per ramp, measured with the crowd generator
on a different machine than the site, with the generator machine's own verdict recorded
for every step. A number the evidence does not carry is not shown, and a step where the
generator was short of room never counts toward the number.

## Constraints (acceptance floor)

- **Every step is a crowd run.** Each size of a ramp is an ordinary crowd run of the
  crowd roadmap: same card, same gate (`decideLoad`), same host blocking, stop
  conditions (CD7), kill switch, record and per-run confirmation (crowd 2.4). Nothing
  here starts traffic another way, and a ramp never replaces a run's own confirmation.
- **Never production, never unknown, never a host not ours.** Capacity is measured on
  `local` and on hosts the project's environment file declares `development` or
  `staging` (a review system is declared as one of the two; the crowd classifier knows
  no third class). The crowd roadmap's production phase (CQ8) does not open a
  production capacity run.
- **The ceiling is the crowd's.** `NX:src/crowd-target.ts:36` caps a run at 20 visitors
  and 300 s (CQ3, provisional). A ramp above it waits on the owner (CP2); until then a
  statement can only say "held up to 20".
- **The generator's verdict is evidence, read for what it is.** The `CAP:` verdict says
  whether the machine has room for another agent; it is not a load-generator benchmark
  (on Windows it reads memory only, CPU is `unknown`). So: a step with a `hold` sample
  never counts toward "held up to"; a step with only `unknown` samples, or Windows CPU,
  reads "generator room not fully seen" on the statement.
- **Everything new is configurable, default off** (owner, wave 9). Ramps themselves are
  off until turned on (`crowd ramp on`); whether timings of a held step are shown is a
  setting, default off.
- **No step that needs the owner's machines is ticked from this repository's tests.**
  A stand-in proves code paths; only a recorded run between two of the owner's machines
  proves a capacity step (AC-5).
- Every way in has a way out (`AGENTS.md`, § Every surface).

## Non-goals

- A capacity of production or of any host the project does not own.
- Generators in a cloud, rented machines, proxies or third-party load services.
- A load engine of our own (crowd CD3); the runner stays the project's own Playwright.
- Starting a crowd on another machine remotely. `remote rpc` has no method that starts a
  crowd (`NX:docs/contracts/remote.md:14`, `:70`); its doors start agent sessions, and
  adding a crowd start there would be a new acting surface. A Deferred row, not a step.
- A lease or claim store shared across machines (the spawn roadmap's non-goal; leases
  stay in `NX:agents/roadmaps/later/road-to-session-orchestration.md`).
- Extrapolation: no statement beyond the largest size that was measured.
- Edits inside `apps/agent-config/` before writer freeze 6.2.

## What the tree says (verified at `a65af2e36` and `e5aae584a`)

| ID | Fact | Evidence |
|---|---|---|
| T1 | A production entry or marker wins over everything; then only exact loopback is `local`; any other host is `unknown` unless the environment file declares it `development` or `staging`. | `NX:src/crowd-target.ts:133-146` |
| T2 | A crowd run is capped at 20 visitors and 300 s and refuses above, never clamps. | `NX:src/crowd-target.ts:36`, `:149-155` |
| T3 | "One run per target host" is a claim in this machine's store; a second generator machine does not see it. | `NX:src/crowd-runs.ts:36` (`CROWD_FILE` under this machine's `ROOT`), `:988` (`claimHost`) |
| T4 | The crowd record has no field for the generator machine or its state. | `NX:src/crowd-runs.ts:50-95` (`CrowdRun`) |
| T5 | `Load` carries visitors, model, seconds, requests and writes; no field names where the generator ran. | `PL:packages/harness/src/types.ts:57-64` |
| T6 | The machine readers, the pure verdict and the verdict file are one package, importable without Nexus. A live reading is `readSample(hostSources())`, then `verdict(…)`. | `CAP:src/index.ts:1-11`; `CAP:src/sample.ts:260` (`readSample`), `:276` (`hostSources`); `CAP:src/verdict.ts:127` (`verdict`); `CAP:src/verdict-file.ts:96` (`readVerdictFile`) |
| T7 | The verdict is an admission rule for agent starts: unknown never holds; Windows reads memory only. | `PL:docs/contracts/machine-capacity.md:44-56`, `:82` |
| T8 | Another machine's verdict is readable over the owner's own SSH login, read only; it carries no crowd claim. | `NX:src/remote.ts:491`, `:501` (`capacity.status` in `OWNER_METHODS`); `NX:docs/contracts/remote.md:70` |
| T9 | Generator and site on one machine moved the site's p95 3-8x at 20 visitors (R1/R3); the timing floor for a real difference on a loaded machine is 1.0 (per-step spread up to 1.22), throughput 0.65. | crowd roadmap 0.3, 0.4; `agents/evidence/crowd-spikes/RESULTS.md` (local) |
| T10 | The card's honesty lines are about where traffic may go; none says what a run proves about capacity. | `NX:src/crowd-card.ts:48-55` |
| T11 | No crowd setting exists yet. | `NX:src/commands/crowd.ts`: no `settings` in the file |

Reused unchanged: crowd store, card, gate proxy, stop conditions, kill switch, per-run
confirmation, CD10 spread rule and CD14 hash; the machine verdict and its contract.

## Decisions (agent, each a default the owner can change)

| ID | Question | Decision |
|---|---|---|
| CA1 | What makes a capacity run | A **ramp**: the same visit at stepped sizes, each step a crowd run repeated twice (CD10). Each child run keeps its own CD14 hash (size included). The ramp has its own hash: CD14's inputs with the size replaced by the step list. Steps are compared only within one ramp hash; two ramps compare only with the same ramp hash. |
| CA2 | Where the generator runs | Version 1: one generator machine per target, named by the owner (CP1), not the target's machine. Several generators are Phase 5. |
| CA3 | How the generator's room is recorded | `CAP:` verdict on the generator machine: a sample before the first request, one every 2 s while it runs and one after the last; from the verdict file when its `sampledAt` is fresh and new since the previous sample, else a live reading (T6). A sample that repeats an earlier `sampledAt` is not counted. |
| CA4 | How the target machine's room is recorded | `capacity.status` over `remote rpc` when the target machine runs Nexus and the owner's login reaches it; otherwise "target machine not seen". |
| CA5 | What the statement says | "Held up to N" or "first failed at N (stop condition, step, route)", with class, host, commit, ramp hash, model, generator machine, spread, and every "not seen" line; never a number between or beyond measured steps. Built by code from records only. |
| CA6 | Steps of a ramp | 1, 5, 10, 15, 20 by default (a setting), never above the crowd ceiling. |
| CA7 | How a step ends | Stop condition (CD7) in both repetitions → **failed**, the ramp stops. In one of two → **unsettled**, the ramp stops, the statement says "held up to" the step before and names the unsettled step. Stop button, kill switch, crowd off, a lost run, or a generator `hold` → **void**, the ramp stops, the void step and every step above it never count. |
| CA8 | Separation of generator and target | The record keeps the target's resolved addresses and the generator's own interface addresses (no names); an overlap, a loopback address, or no resolution means "same machine or not proven", and the builder (4.1) then makes no statement of either form. |
| CA9 | Where the code lives | Types in `packages/harness` (crowd CD13); readings and ramp in Nexus through `packages/capacity`; the rendered report in AC after 6.2 (handover). |

## Phase 0 — Answers and spikes

- [ ] **0.1 Owner answers CP1–CP3.** verify: a dated line per answer.
      blocked: owner — CP1 names the owner's machines, CP2 raises a safety ceiling, CP3 classes the owner's hosts.
- [ ] **0.2 Two machines, one visit:** the crowd fixture site on machine A, the generator
      on machine B, 1/10/20 visitors, R1 as chosen in crowd 0.2. Record the site's p50/p95,
      the generator's verdict samples, and, under the same load, the p95 of a no-op route
      on the fixture site (the network's share).
      verify: table in `agents/evidence/capacity-spikes/` (local); compared with crowd 0.3.
      blocked: needs two of the owner's machines (CP1); a stand-in on one machine cannot prove it.
- [ ] **0.3 Spread across machines:** five runs at 10 visitors in the 0.2 setup.
      verify: spread per measure; sets this file's CD10 floor, never below crowd 0.4's 1.0 for timings without it.
      blocked: needs 0.2.

## Phase 1 — The generator's machine in the record

- [x] **1.1 `generator` on the crowd record:** OS, cores, total memory, interface
      addresses, the target's resolved addresses (CA8), and the verdict samples (CA3).
      No user names, no host names. verify: shape test; a run of 1 s still has a sample
      before and after; a repeated `sampledAt` is dropped; an older record without the field
      still reads; `crowd list --json` snapshot updated.
      done: `NX:src/crowd-generator.ts` (recorder: facts, target lookup with a 3 s timeout, a sample before the gate proxy starts, every 2 s once the runner goes, one after the last request; file reading only when fresh, new and — for the closing one — not older than the end; a non-regular verdict path is never opened; every reading bounded by 5 s; failed, hung or skipped readings counted as `missed`; reasons kept as codes only) and `NX:src/crowd-generator-record.ts` (the stored shape, `addressesCut` past 128 addresses); wired in `superviseRun`, kept when a stop wrote the end first. Tests: `tests/crowd-generator.test.ts` (10), `tests/crowd-supervise.test.ts` (2 new), `tests/crowd-command.test.ts` (list/show `--json` with a generator). Known limit for 4.1: the gate proxy resolves the target again on connect, so a name that changes between the start and a request is not seen by CA8.
- [x] **1.2 `crowd settings [--json]` with `reset`, and its first key `heldTimings`
      (default off):** on, timings of a step with a `hold` sample are shown, marked; off,
      only the hold is shown. The step never counts toward "held up to" either way.
      verify: both values tested; `reset` returns the default; store-manifest row.
      done: `NX:src/crowd-settings.ts` (`crowd-settings.json`, 0600, unknown keys kept, store-manifest row `crowd-settings`); a run now records `timings` (visits, p50, p95 from the runner's visit records, `timingsOf` in `NX:src/crowd-stops.ts`) so there is something to show; off, a run with a `hold` sample shows only the hold, also in `--json` (`run.timings` left out). Tests: `tests/crowd-settings.test.ts` (7), `tests/crowd-command.test.ts` (settings set/reset, JSON both values), `crowd-settings--json` CLI snapshot.
- [x] **1.3 Every surface:** card line "generator: this machine; room seen / not fully
      seen", window and CLI text in en and de, help and snapshots.
      verify: render test, i18n lint, `cli-snapshot`.
      done: card field `generator` (room `pending` / `seen` / `not-fully-seen` / `not-recorded`, holds, missed) and `timings` in `NX:src/crowd-card.ts`, CLI line `Generator:` / `Timings:`; window rows on the asked card and on every started run (`NX:gui/src/v3/crowd.tsx`, en and de keys in `gui/src/i18n/*/crowd.ts`, older-cli rows for both fields); help line and snapshots; reference docs. Tests: `tests/crowd-card.test.ts` (2 new), `gui/src/v3/crowd.test.tsx` (13 new), i18n lint, `cli-snapshot`.

## Phase 2 — The target's machine, when it is the owner's

- [x] **2.1 Read `capacity.status` over the owner's SSH login** during each step, read
      only, with a timeout; no login or no Nexus there reads as "target machine not seen".
      verify: tests with a stand-in `ssh` on PATH (never a real host); a hung login ends
      within its timeout and never stops the crowd run.
      done: the shared reader `NX:src/remote-capacity.ts` (`readRemoteCapacity`: the owner's `ssh -o BatchMode=yes -- <host> agent-nexus remote rpc`, one `capacity.status` line on stdin, 10 s timeout that holds even when the killed `ssh` leaves its output open, every failure a `not seen` code — the reader spawn 6.1 reuses) and the run's recording `NX:src/crowd-target-machine.ts` (login = the target's host name without its port, loopback never dialled and recorded `local`; first reading not waited for, one every 10 s, one after the end; failed or hung readings counted in `missed` with the last code) wired in `superviseRun`, kept when a stop wrote the end first; record field `targetMachine` (`NX:src/crowd-target-machine-record.ts`, no host names). New crowd setting `targetRoom`, default off (way out: `crowd settings set targetRoom off` / `reset`); card line `Target machine:` in CLI and window (en, de), help, `older-cli` row, CLI reference and `NX:docs/contracts/remote.md`. Review (Codex, read-only, 8 findings): fixed with tests — no login once the run is stopping or ended, the crowd is off or `targetRoom` turned off (`targetReadsAllowed`, asked before every login); the end waits one timeout in all; `sshCall` closes its pipe ends at the timeout so a helper holding them keeps nothing alive (also for clips); `ClearAllForwardings`, no agent/X11 forwarding, no tty; exit 127/255 or any non-zero exit never reads as seen; a reason outside the verdict's codes reads `other`; "room seen" needs a reading while the run went. Kept by design: default off means no target line (owner's "default off"). Tests: `tests/remote-capacity.test.ts` (11, a stand-in `ssh` on PATH and as an override; a hung login and a helper holding the pipe both end at the timeout — seen red with the guard removed), `tests/crowd-target-machine.test.ts` (10), `tests/crowd-supervise.test.ts` (3 new: a hung login ends within its timeout and the run ends `planned-end`; off by default nothing is dialled; reading allowed only while the run goes), `tests/crowd-card.test.ts` (2 new), `tests/crowd-settings.test.ts` (1 new), `gui/src/v3/crowd.test.tsx` (7 new). Known limit: writing a run's end can wait up to one reading's timeout (10 s) for the closing reading; a stop writes the end first and the reading is added after.
- [ ] **2.2 The same on two of the owner's machines.** verify: one recorded run with both
      verdict series.
      blocked: needs 0.2 and the owner's machines (CP1).

## Phase 3 — The ramp

- [x] **3.1 `crowd ramp` (off until `crowd ramp on`):** builds one crowd run per step from
      one visit; the ramp card shows all steps, total time, ceiling and the ramp hash; each
      child run is then confirmed like any crowd run (terminal: the host typed back; window:
      its own native confirmation and one-time proof, crowd 2.4), never by the ramp card.
      Each step runs twice; it ends per CA7. verify: tests against the local fixture site
      (one machine, so records say "same machine"); a ramp above the ceiling refused with the
      number; one failing repetition gives "unsettled"; a stop button gives "void"; the kill
      switch ends the ramp; `crowd ramp off` refuses a new ramp.
      ready: 1.1 is done (the record has `generator` and `timings`).
      done: `NX:src/crowd-ramp.ts` (ramp store `crowd-ramps.json` with the ramps switch, store-manifest row `crowd-ramps`; every step checked through the crowd gate before anything is written; one child asked at a time with `addRun`, never started; CA1 hashes — CD14's inputs (visit sha, closed model, seconds, size or step list, CD7's pass conditions); CA7 per child: planned end held, error share / slow / too many failed, every other end, a declined or removed child, a refused next ask or any generator `hold` sample void) and `NX:src/crowd-ramp-card.ts` (steps, repetitions, total time, ceiling, ramp hash, per-step result, current child, CA8 separation — `same-machine` / `not-proven` / `apart` — and "no capacity statement" unless apart). `crowd ramp ask|list|show|decline|on|off` in `NX:src/commands/crowd.ts`: `on` only from the person's own terminal (refused without a TTY, below an agent, from the window, and by the crowd seam, which also refuses an agent's write to `crowd-ramps.json`); the ramp moves on after `supervise`, `answer --decline`, `stop`, `remove` and on every `list` / `show`; `crowd off` ends every ramp. `rampSteps` setting (CA6, default 1,5,10,15,20) in `crowd settings`. Child cards carry `ramp`. Window, allowlist and docs: see the PR. Tests: `tests/crowd-ramp.test.ts` (20), `tests/crowd-ramp-card.test.ts` (6), `tests/crowd-ramp-command.test.ts` (7, built CLI on the local fixture address), `tests/crowd-answerer.test.ts` (ramp on), `tests/crowd-seam.test.ts` (2 extended), `tests/crowd-settings.test.ts` (rampSteps), `crowd-ramp-list--json` and help snapshots. Decision (agent): the ramps switch lives in the guarded ramp store, not in `crowd-settings.json` as the Surfaces table had it, so an agent's file write cannot turn ramps on.
- [ ] **3.2 One generator per target:** a ramp refuses a target unless this machine is the
      generator CP1 names for it (a local setting); the card says the claim is this
      machine's only (T3). verify: test; a second machine's ramp is refused by its own setting.
      blocked: needs 0.1 (CP1); 3.1 is done (rescreen 2026-12-12).
- [ ] **3.3 A first ramp on the owner's staging** from a second machine.
      verify: the ramp's records in `agents/evidence/capacity-runs/` (local), with CA8 separation proven.
      blocked: needs 0.1 and 0.2; the owner's machines and staging (3.1 is done, rescreen 2026-12-12).

## Phase 4 — The statement

- [x] **4.1 `CapacityStatement` builder** in `packages/harness` per CA5, CA7 and CA8, from
      records only. verify: tests — no number beyond the largest measured step; a void,
      unsettled or held step ends the claim below it; same-machine or unproven separation
      yields no statement of either form; a different ramp hash refuses a comparison.
      ready: 3.1 is done (ramp records: `crowd-ramps.json` children with outcome and hash, child runs with `generator`); the record shape of 1.1 is done.
      done: `PL:packages/harness/src/capacity.ts` (`buildCapacityStatement` over a ramp record and its child run records — Nexus' `CrowdRamp` / `CrowdRun` type-check as its inputs — returning `held-up-to`, `first-failed-at` (stop condition, step, route) or `none` with reasons; `capacityStatementText`, `capacitySeparation`, `compareCapacity`), vendored to `NX:src/vendor/harness/`. Records only: the ramp's `result` is never read, each child's outcome comes from its run record and the ramp's recorded outcome can only make it stricter; a step with fewer than two runs is not measured and the text names no size above the last measured one. The claim ends below the first void (incl. a generator `hold` sample and a commit that differs from the first run's), unsettled, failed or not-run step. No statement of either form for a target that is not local/development/staging, an open ramp, records that disagree (hashes, sizes, host, route, one generator machine, one model), same machine, or unproven separation — CA8 is read strictly over every started child (no generator record, no resolution, cut or empty own addresses, or a target address set that differs between runs is unproven); the 1.1 limit (the gate proxy resolves the name again on connect) is a line on every statement. Not-seen lines per counted step for the generator's room and the target machine; spread per step; `heldTimings` honoured (default off). New harness setting `capacity.spreadFloor` (default 1.0, crowd 0.4's floor): `compareCapacity` refuses across ramp hashes, targets and statement-less sides and counts a timing difference only above the floor and both steps' spread. Review (Codex, read-only, 8 findings, all fixed with a test seen red): a ramp ended void at a step (ramps off) voids that step; a child record that is gone but may have run leaves separation unproven; addresses compared in one spelling (`canonicalAddress`, v4-mapped hex form included); one run never stands for two repetitions, and a run's length and visit sha are bound to the ramp (CD14's hash itself is not recomputed: its pass conditions are the host's); a ramp cut short compares `inconclusive`, never lower; a step is measured only when one of its runs started; every generator `hold` sample is listed (`generatorHolds`, also on a statement with no number) and every distinct not-seen reason kept; spreads compared unrounded. Tests: `packages/harness/test/capacity.test.mjs` (35; each of 33 guards seen red by a mutation run that neutralises it), `test/settings.test.mjs` (defaults pinned), `tests/harness-vendor.test.mjs` (drift). Nothing in the apps calls it yet (4.2).
- [ ] **4.2 The statement of 3.3's ramp,** built by 4.1 from its records.
      verify: statement in `agents/evidence/capacity-runs/` (local) next to the records; re-built from them gives the same text.
      blocked: needs 3.3 (4.1 is done, rescreen 2026-12-12).
- [ ] **4.3 Report in AC** (handover after 6.2): the statement beside the crowd report,
      with every verdict series and "not seen" line. verify: AC's report test renders 4.2's
      records with the same statement.
      blocked: edits in `apps/agent-config/` (writer freeze 6.2).

## Phase 5 — Several generator machines (deferred)

- [ ] **5.1** Two or more of the owner's generator machines in one ramp step, one claim,
      one record per machine, merged by run id. verify: a recorded ramp on two of the
      owner's machines with both records merged; a claim design reviewed first (T3, T8).
      Trigger: a 3.3 ramp whose generator read `hold` before the target failed.
      blocked: deferred until its trigger; needs the owner's machines.


## Acceptance criteria

- [ ] AC-1: a capacity statement exists only for a ramp whose records prove the generator and the target on different machines (CA8), and says so.
- [ ] AC-2: no step of a ramp reaches production, an unknown host or a host not ours; every child run went through the crowd gate and its own confirmation.
- [ ] AC-3: every generator `hold` sample is visible in the record and the statement, and no held step counts toward "held up to".
- [ ] AC-4: no statement names a size that was not measured, or a difference below the spread.
- [ ] AC-5: no step that needs the owner's machines is ticked without a recorded run on them.
- [ ] AC-6: every new string in en and de; every new store, setting and switch has its way out.
- [ ] AC-7: no file under `apps/agent-config/` is changed from this repository before 6.2.

## Stop rules

| If | Then |
|---|---|
| CP1: no second machine the owner can use | this file moves to `agents/roadmaps/later/`; the arena's revisit line fires |
| 0.2: the no-op route's p95 is more than half the site's p95 at the same step | statements of that setup carry failures only, no timings |
| the generator reads `hold` in most steps at 20 visitors | Phase 5's trigger fires; no single-generator statement above that size |
| a ramp step ran on production or an unknown host | `crowd ramp off` everywhere; defect |
| a stand-in or same-machine result is offered as a capacity | defect; 4.1 refuses it |

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| Starting a ramp on another machine remotely (a new acting surface) | the owner wants ramps started from a third machine; threat model first |
| One confirmation for a whole ramp (a ramp-wide proof) | the per-run confirmations of 3.1 prove too many in use; threat model first |
| Arrivals per second (open model) in ramps | crowd CQ4 decided for arrivals |
| Server traces beside the machine verdict | crowd's deferred APM row fires |
| A ramp as a gate before a merge | 0.3's spread small enough for three weeks |

## Risk register

| Risk | Effect | Guard |
|---|---|---|
| A busy generator reads as a slow site | false low capacity | CA3, CA7 (held step never counts), T7's limits on the statement |
| The network between machines is the bottleneck | false low capacity | 0.2 no-op route; stop rule 2 |
| A "staging" name resolves to the generator itself | same-machine numbers called capacity | CA8, 4.1 |
| Two machines send crowds at one host | double load, wrong numbers | 3.2, one named generator per target; no shared claim store (non-goal) |
| A flaky step skipped on the way up | "held up to 20" that is not true | CA7 unsettled stops the ramp |
| "Held up to 20" read as "handles 20 users in production" | wrong launch decision | CA5 wording names class and host; never production |
| Staging shares a database with production | production slows | crowd's `shares` rule, unchanged |
| The ceiling is raised to measure more | more traffic than wanted | CP2 is the owner's; no setting lifts the hard ceiling |
| SSH login to the target machine hangs | a step waits | 2.1 timeout; "not seen" |

## Surfaces

| Surface | Change |
|---|---|
| Window | ramp card and statement on the crowd page — `NX:gui/src/v3/crowd.tsx` |
| Tray, Pet | need nothing: a ramp is a set of crowd runs, already shown |
| Allowlist | `crowd ramp` ask and decline only; each child start keeps crowd 2.4's native confirmation — `NX:gui/src-tauri/cli-allowlist.json` |
| CLI text / `--json` | `crowd ramp`, `crowd ramp on/off`, `crowd settings`, the `generator` field; help and snapshots |
| remote rpc / MCP | reads `capacity.status`; adds no method |
| Languages | en and de |
| Platforms | generator readers per `PL:docs/contracts/machine-capacity.md` § Readers per system; Windows CPU `unknown`, said on the statement |
| Providers, Switch bridge | need nothing |
| Stores | `crowd-runs.json` field; crowd settings file (ramps switch, `heldTimings`, steps, generator-for) with its store-manifest row |
| Docs | Starlight page "What a capacity run proves" |

**Way out:** ramps → `crowd ramp off` (and the crowd kill switch, `crowd off`); a running
ramp → Stop (crowd 2.4); records → `crowd remove`; settings → `crowd settings reset`; the SSH
reading of Phase 2 → `remote ssh off` (`NX:docs/contracts/remote.md`) if the owner turned it on
for this; nothing is installed on the target machine.

## Owner decisions

| ID | Question | Options | Proposal |
|---|---|---|---|
| CP1 | Which of your machines may act as generator, for which hosts? | one machine per host, named | – |
| CP2 | May a capacity ramp go above the crowd's 20 visitors / 300 s off production? | 1 no, "held up to 20" is enough · 2 a higher ceiling for ramps only, number named | 1 |
| CP3 | Your machines' sites on the local network: declared `development` / `staging` with `load: yes`, or left undeclared (`unknown`: every run needs the host typed back, and ramps refuse them)? | 1 declared · 2 undeclared | 1 |

## Estate reconciliation

- Amends `road-to-a-crowd-that-asks-before-it-arrives.md`: its non-goal "load from several
  machines" now names this file as the exception for the owner's machines; CD9 stays for every
  crowd run this file does not start. Linked from its RQ9 item and its Deferred row.
- Consumes `packages/capacity` (spawn roadmap 3.9) and adds no second verdict, reader or file;
  the spawn roadmap's 6.1 and 2.1 here share one SSH reader.
- Not created: a load engine, a cloud generator, a shared claim store, a production capacity roadmap.
