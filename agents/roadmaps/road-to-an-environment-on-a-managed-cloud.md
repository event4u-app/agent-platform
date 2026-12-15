---
complexity: structural
status: open
origin: roadmap:process-full
relates:
  - slug: road-to-an-environment-on-another-machine
    relation: extends
    note: "Its step 1.3, carried here on 2026-12-12 by a 10-voter panel (10 of 10) when its steps 1.1 and 1.2 were built and run on the owner's own host. The criterion, the trigger and the record travel with it."
  - slug: road-to-environments-wherever-they-run
    relation: depends
    note: "Tier 4 of the owner's four tiers (2026-12-13). Built on that roadmap's machine model and surfaces, later, off by default; its step 4.1 rewrote this file against the model on 2026-12-15, which closed that roadmap (archived, git-ignored archive)."
---

# Road to an environment on a managed cloud

> **Source:** step 1.3 of `road-to-an-environment-on-another-machine.md`, carried here during
> `/roadmap:process-full` on 2026-12-12. The council was configured but answered with no
> member present (quorum 0 of 2); per the owner's instruction for this run a panel of 10
> independent voters decided: 10 of 10 for carrying the step into this file, none for building
> an adapter now or for parking the whole roadmap. Nothing was dropped.

> **2026-12-15:** rewritten against the machine model of `road-to-environments-wherever-they-run`
> (its step 4.1): the goal, the model section, the phases and AC-4 are new; the trigger, the
> provider check and the panel record are kept unchanged.

> **2026-12-13, the owner:** cloud is tier 4 of four (laptop, own server on site or elsewhere,
> rented server, cloud); wanted, rarer than the others because it costs more and carries more
> risk, and built later. It is enabled only by a setting the person turns on, with a token and a
> spend cap; until then no surface offers it. Tiers 1-3 and simulated machines come first in
> `road-to-environments-wherever-they-run`.

## Goal

A person who turned cloud on gets tier-4 machines from one managed provider: the product
creates the machine, adds it to the machine list like any other, runs environments on it with
the same commands (`--machine <name>`), and destroys it — machine, disk, address and spend —
on the way out. With cloud off, nothing of this exists on any surface.

## The machine model this builds on (rewritten 2026-12-15, `road-to-environments-wherever-they-run` 4.1)

That roadmap gave every machine a tier and every surface a machine picker; this file adds only
**who creates the machine**. Nothing here is a second engine, a second command set or a second
window.

- **A provider is a machine source, not a machine.** It creates and destroys machines; each
  machine it creates is an ordinary machine record (`AE:src/machine.ts`) with tier `cloud`
  (tier 4) and the provider's id beside it, reached over SSH like `hostinger-ac`. Every
  environment command, `status --all-machines`, `plan`'s machine verdict and the network rule
  read it as they read a rented machine: no `share`, only `machine connect` (tier 3's rule,
  `SHARE_TIERS` in `AE:src/commands/machine.ts`).
- **Off by default, by one setting.** Cloud exists only once the person sets the enable setting
  (designed here as `machine.cloud`, value `off` unless set; a person's act, never an agent's,
  like `machine.default`) and gives the provider's token and a spend cap. Until then: the tier
  list holds the three owned tiers only, no `machine add` path creates anything at a provider,
  and no window offers a cloud tier, a provider or a cloud text. The setting is **not** created
  before Phase 2 starts — a switch for a provider nobody chose would offer exactly what AC-4
  forbids.
- **Pinned today:** `packages/environment-ui/src/components/no-cloud.test.tsx` — the tiers a
  window can pick are the three owned ones, a record claiming `cloud` reads and shows as
  `rented`, no translation in English or German names a cloud, and neither the machines page
  nor the start dialog shows one. Both windows render these shared views (`AE:gui/src/App.tsx`;
  Nexus's `v3/environment-settings.tsx` and `v3/adapter/environment-start.tsx`) and neither holds
  a tier list or a cloud text of its own (read 2026-12-15); the test renders the views, not the
  windows' adapters. Phase 2 turns it into "no cloud
  while the setting is off" instead of "no cloud at all".
- **Simulated machines first.** A tier-4 shape (memory, CPUs, network rule) can be tried on a
  simulated machine (`machine add --on <host> --simulated --memory --cpus`) before any spend.

## When this starts

- **Criterion (verbatim from the source step):** "A managed cloud provider, one, chosen by
  demand."
- **Trigger, any one of:** the owner or a user names a specific managed provider; a provider
  account, API token and budget are set up for this product; the owner's own host (or hosts)
  can no longer carry the environments asked for (capacity, concurrency or cost measured, not
  assumed); the owner reverses the answer of 2026-12-11 that remote work starts only when local
  limits demand it.
- **State on 2026-12-12:** no provider named, no account, token or budget. Not started.
- **State on 2026-12-13:** the owner asked whether Hostinger (the host `hostinger-ac` already
  runs on) can be the provider; it was checked and set aside (below). Five candidates are
  listed for the owner's pick. The trigger is still not met: no provider named, no account,
  token or budget.

## Providers checked (2026-12-13)

Read from each provider's own documentation, not tried against an account. "Cap" means the
provider stops spend by itself; an alert that only mails is not a cap (1.1).

- **Hostinger — checked, not chosen.** A VPS is a subscription with a term, bought through
  `POST /api/vps/v1/virtual-machines` against the account's default payment method; no API
  call deletes a VM, only cancelling the subscription or its renewal, so a machine and its
  spend outlive `machine uninstall --data` until the term ends (AC-3 fails), and no spend cap
  per token was found (1.1 fails). An owned Hostinger VPS stays usable the way `hostinger-ac`
  is: bought by hand, added with `machine add`.

| Rank | Provider | EU location | Billing | Ends spend on delete | Cap | Token scope |
|---|---|---|---|---|---|---|
| 1 | Hetzner Cloud | Falkenstein, Nuremberg (DE) | hourly | yes, billed until deleted | alerts only; per-project resource limits bound the count | per project, read or read+write |
| 2 | AWS EC2 | Frankfurt (eu-central-1) | per second | yes | project spend limits (since 2026-09) pause the project at the limit; Budgets actions stop instances | IAM, fine-grained |
| 3 | DigitalOcean | Frankfurt (FRA1) | hourly | yes | Droplet count limit per team; alerts not confirmed in this check | custom scopes, e.g. `droplet:create`, `droplet:delete` |
| 4 | Scaleway | Paris, Amsterdam, Warsaw | minute/hour | yes | alerts only (also by webhook) | IAM policies per project, e.g. `InstancesFullAccess` |
| 5 | UpCloud | Frankfurt (de-fra1) | hourly, deducted from a balance | not confirmed in this check | a prepaid balance without top-up bounds it (to confirm) | sub-accounts limited to the resources they create |

Not ranked: OVHcloud (per-second billing, per-project quotas; no cap and no API detail found).
Own analysis: AWS is the only one with a cap the provider enforces; Hetzner is the closest
fit for a German owner on cost and simplicity, with the cap built by the product (1.1).

## Phase 1 — Threat model and the provider

- [ ] **1.1 Threat model first**: the provider's credential (least-privilege token, where it
      lives, never in a store the secret guard does not declare), its spend (a cap the product
      enforces, the owner's budget), and the cleanup of everything it creates. A provider that
      cannot be capped is not chosen. Written as a tier-4 section of
      `PL:docs/evidence/environment-tiers-reading.md`, beside the tier 1–3 and simulated-machine
      sections.
- [ ] **1.2 The provider, picked from the table above** once the trigger fires, with the
      reason recorded here.

## Phase 2 — Cloud as a machine source, off by default

- [ ] **2.1 The switch.** The enable setting (`machine.cloud`, off unless the person sets it),
      the provider's token in a store the secret guard declares, and the spend cap; `settings
      --json` shows each with its source. With the setting off, `machine add --cloud` is refused
      and names the setting.
      verify: a test per state (off → refused, on without token or cap → refused, on with both →
      allowed); `no-cloud.test.tsx` becomes "no cloud tier, no cloud text while off".
- [ ] **2.2 The machine comes from the provider**: `machine add <name> --cloud` creates one Linux
      machine through the provider's API and writes an ordinary machine record with tier `cloud`;
      `machine install` and `--machine` then reach it through the same path as an owned host.
      Nothing of the provider leaks into the environment commands.
- [ ] **2.3 Every way in has a way out**: `machine uninstall <name> --data` destroys the
      provider's machine, disk and address with the record; a machine left behind by a crash is
      found (by the provider's id or label) and named by `machine list`.
- [ ] **2.4 The surfaces, only when on**: the machines page and the start dialog offer a cloud
      machine only when the setting is on; both windows' allowlists gain `--cloud` only then;
      every new text in English and German.

## Acceptance criteria

| # | Criterion |
|---|---|
| AC-1 | On a machine the provider created, an environment is reached, extended, stopped and removed with the same commands as a local one. |
| AC-2 | With the laptop asleep, that machine still enforces lifetime and retention. |
| AC-3 | After `machine uninstall --data`, the provider holds no machine, disk or address the product made, and the spend stops. |
| AC-4 | With the enable setting off, no surface offers a cloud machine and nothing is created at a provider (`road-to-environments-wherever-they-run` AC-5). |

## Panel record (2026-12-12)

- **Options put:** 1 build one provider adapter now; 2 carry the step into a follow-up roadmap in
  the same change; 3 leave it open and park the whole roadmap; 4 something else.
- **Verdict:** option 2, 10 of 10. Rationale in one sentence: the step's own trigger ("chosen by
  demand") has not fired, AC-1 and AC-2 are met by the owner's host, and an adapter for a guessed
  provider could neither be tested nor justified, while it would hold credentials and create
  billable resources.
- **Dissent:** none.
- **Risks named by the panel:** this file sits untouched (answered by the trigger above, which
  can be checked); the SSH path may not fit a provider's provisioning (answered by 1.2: the
  provider only supplies a machine reachable over SSH); "remote" read as "cloud" (answered by the
  contract, which names an owned SSH host only).
- **What closes it:** Phases 1 and 2 done and AC-1 to AC-4 passing on a machine the chosen provider
  created.
