# Inbox screen against the platform roadmap, 2026-11-30

> **Asked by:** owner, 2026-11-30: check the new inbox rounds in the Switch and
> Config repositories, see whether they fit the plan or the plan must change;
> change nothing in the other repositories.
> **Method:** five read-only assessors, one per group of rounds; the findings
> that change the roadmap were re-read in the code by the orchestrator. Rounds
> are named by opaque ids here. Nothing was moved, renamed or adopted.

> **Later the same day:** the owner ruled out merging the two lines (R12) and
> the roadmap was renumbered. Step numbers below are those of the screen.

## Rounds and disposition

| Id | Repository | Topic | Belongs to | Effect on the roadmap |
|---|---|---|---|---|
| P1 | platform | software factory, v5 and an older v0.1 | later product, parts Nexus and Config | O5, T17 tag handling, 6.1 |
| S1 | Switch | unattended work, agent integration (two competing drafts) | Nexus, parts Config | R11, O4 (feature start), O6 |
| S2 | Switch | agent factory research | Config, parts Nexus | O6 |
| S3–S5 | Switch | three folders, **empty** | – | none |
| C1 | Config | orchestration, roles, spawn visibility | Config and Nexus | R9, R10, T15, T16 |
| C2 | Config | product-owned skills, link and host surface | Config, Switch, Nexus | R10, 4.6, R11 |
| C3 | Config | design canvas | Nexus and Config | O6, R11 |
| C4 | Config | checks and craft parity | Config | none |
| C5 | Config | testing and independent verification | Config | none |

The loose screenshots in the Switch inbox are not rounds and were not screened.

## Findings that changed the plan

| Finding | Re-read by orchestrator | Change |
|---|---|---|
| The plan moved the switch-request executor to Nexus; released Switch runs it | yes: `origin/main:src/daemon.ts:563-580,953` | R9, 5.1, 5.2, 7.1, 7.2 |
| 43 bare tags would fire release and npm workflows if pushed | yes: tag count, `release.yml` filter | T17, 2.1, 2.4 |
| `agent-config` depends on command name, repo name, link contract | yes: five locations | T16, R10, 4.6, 8.2 |
| T1 said `agent-config` has no checkout | yes: remote of the checkout | T1 |
| 6.1 put one-consumer chat types into a shared package, against R5 | own reading of the two rows | 6.1 |
| `NON-GOALS.md` and `docs/` would move wholly into Switch; Nexus had no home before Phase 7 | no code claim | R11, 2.1 |
| `dev/v3` NON-GOALS replaced the no-server rule that `main` still has | yes: both files | 2.1 verify |

## Not taken over

- A different layout (`products/`, many packages, history rewrite, Config moved
  in later) and a Switch installed beside Nexus: against R1, R3, R5, O1.
- All feature work. Each needs its own roadmap if the owner adopts it.
- The phrase "Agent Nexus (aktuell noch Agent Switch)" appears in three chats.
  The owner's statement of 2026-11-30 (own packages for `agent-switch` and
  `agent-nexus`) is read as binding: two products.

## Time-critical, outside this roadmap

Round C3 states the standalone Claude Design site closes on 2026-12-14, with
chats and comments not carried over. Third-party pages found by web search on
2026-11-30 give the same date; the vendor's help page was not opened.

## Not verified

External repositories and web sources cited in the rounds, their benchmarks and
licences, effort figures, and most `file:line` citations that do not touch the
roadmap.
