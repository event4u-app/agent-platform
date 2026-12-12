---
complexity: structural
status: open
origin: roadmap:process-full
relates:
  - slug: road-to-an-environment-every-tree-can-start
    relation: extends
    note: "Its Phase 10, carried here unchanged on 2026-12-12 so that roadmap can close. The owner deferred it (OQ-9); the trigger below is copied verbatim."
---

# Road to an environment on another machine

> **Source:** Phase 10 of `road-to-an-environment-every-tree-can-start.md`, moved here by a
> panel decision (10 independent voters, 9 for moving, 1 for leaving it open in place) during
> `/roadmap:process-full` on 2026-12-12. Nothing was dropped: the steps, the trigger and the
> owner's answer travel with it.

## Goal

The same environment product runs on a machine that is not the owner's laptop: first a Linux
machine over the owner's own SSH, later one managed cloud provider.

## When this starts (verbatim from the source roadmap)

- **Trigger (§ Deferred):** "stop rule 3, or the owner names an office machine (OQ-9)".
- **Stop rule 3:** "0.4 shows that eight do not fit under any engine limit the owner accepts →
  Phase 10.1 moves in front of Phase 6; no further local tuning."
- **OQ-9 (owner, 2026-12-11):** "only if Phase 0 says so (stop rule 3)".
- **State on 2026-12-12:** the reading page (`docs/evidence/environment-baseline-reading.md`)
  says stop rule 3 does not fire while Horizon is a switch. No office machine has been named.
  Not started.

Before the first step: name the credential and host trust boundary for the SSH transport, and a
stop criterion. A test against a local container standing in for the remote host is not
evidence that the real path works.

**Started 2026-12-12 by the owner's word**, ahead of the trigger:
"arbeite die remote environment roadmap … ab" <!-- md-language-check: ignore -->
and in the same session, asked which machine:
"hostinger-ac verwenden" <!-- md-language-check: ignore -->
(the one host in the owner's SSH configuration; Docker environments may run there and the agent
may reach it over SSH).

**Credential and trust boundary (named before step 1.1):**

- **Credential.** The owner's own SSH configuration and agent. The product stores the host
  alias (`machine add <name> --ssh <alias>`) and nothing else: no key, no password, no host
  key. Every call is `ssh -o BatchMode=yes -- <alias> …`: never a prompt, never
  `StrictHostKeyChecking=no`, an alias that is letters, digits, `.`, `_` and `-` only, so it
  can never be read as an option.
- **What crosses to the host.** The trees, as one snapshot commit per Git tree (HEAD plus the
  uncommitted and untracked-but-not-ignored work, built with a temporary index so the person's
  own index and branch are untouched), pushed over the same SSH; the secret **keys the manifest
  names** and only those, read from the main checkout's `.env` on the laptop and sent on SSH's
  standard input, never in an argument; the built package. Nothing is mounted, no laptop path
  is used on the host.
- **Who is trusted on the host.** Its account and root: they can read the shipped secrets and
  the environments' data, as the engine's users can on the laptop (roadmap X7). Only
  development credentials belong in a manifest's secrets for a machine.
- **Who may open.** The laptop process decides whether its caller is a person, and a call
  forwarded for an agent carries an agent marker the host's process reads, so the opening
  rules hold across the hop. `share` is not forwarded: on a rented server the host's network is
  the internet; the address is reached through `machine connect` (an SSH port forward bound to
  127.0.0.1).
- **Way out.** `machine uninstall <name> [--data]` removes the host's runtime, its sweep entry
  and its home; `machine remove <name>` removes the laptop's entry.

**Stop criterion.** Stop and hand back when the real host cannot run the fixture project's
environment end to end (start, reach through `machine connect`, extend, stop, remove) with the
same commands as locally, or when doing so needs a credential or privilege on the host the
agent does not hold. A stand-in container is not evidence.

## Phase 1 — Another machine

- [x] **1.1 The same provider on a Linux machine** reached over the owner's own SSH; trees
      arrive by Git and an explicit patch of uncommitted work, never by mounting laptop paths.
      done (2026-12-12): `machine add/install/connect/uninstall/remove` and `--machine` on the
      commands that start, read and end an environment (`apps/agent-environment/src/machine.ts`,
      `apps/agent-environment/src/ship.ts`, `apps/agent-environment/src/commands/machine.ts`); trees as parentless Git snapshot commits,
      only the named secret keys on standard input. Run on the owner's host: AC-1 row by row in
      `docs/evidence/environment-on-another-machine.md`. Tests: `apps/agent-environment/tests/machine.test.ts`.
- [x] **1.2 Lifetime and retention there** are enforced by that machine's own `sweep`.
      done (2026-12-12): `machine install` adds one crontab line running `sweep` every minute.
      On the owner's host, with the laptop running nothing of the product, an environment
      stopped at its lifetime and was removed with its containers and volume at its retention
      (`docs/evidence/environment-on-another-machine.md` § AC-2).
- [~] **1.3 A managed cloud provider**, one, chosen by demand.
      carried (2026-12-12) to
      [`road-to-an-environment-on-a-managed-cloud.md`](road-to-an-environment-on-a-managed-cloud.md),
      created in the same change. Criterion verbatim above; blocker: its own trigger ("chosen by
      demand") has not fired — no provider named, no account, token or budget. Options put: build
      one adapter now · carry to a follow-up · park this roadmap · other. Council: configured,
      quorum 0 of 2 (no member answered); a panel of 10 independent voters decided **carry, 10 of
      10**, no dissent: AC-1 and AC-2 are met by the owner's host, and an adapter for a guessed
      provider could not be tested while it would hold credentials and create billable
      resources. Closes when the follow-up's Phase 1 is done and its AC-1 to AC-3 pass.

## Acceptance criteria

| # | Criterion |
|---|---|
| AC-1 | An environment started on the remote machine is reached, extended, stopped and removed with the same commands as a local one. |
| AC-2 | With the laptop asleep, the remote machine still enforces lifetime and retention. |
