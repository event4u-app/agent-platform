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
    note: "Tier 4 of the owner's four tiers (2026-12-13). Built on that roadmap's machine model and surfaces, later, off by default; its step 4.1 rewrites this file against the model."
---

# Road to an environment on a managed cloud

> **Source:** step 1.3 of `road-to-an-environment-on-another-machine.md`, carried here during
> `/roadmap:process-full` on 2026-12-12. The council was configured but answered with no
> member present (quorum 0 of 2); per the owner's instruction for this run a panel of 10
> independent voters decided: 10 of 10 for carrying the step into this file, none for building
> an adapter now or for parking the whole roadmap. Nothing was dropped.

> **2026-12-13, the owner:** cloud is tier 4 of four (laptop, own server on site or elsewhere,
> rented server, cloud); wanted, rarer than the others because it costs more and carries more
> risk, and built later. It is enabled only by a setting the person turns on, with a token and a
> spend cap; until then no surface offers it. Tiers 1-3 and simulated machines come first in
> `road-to-environments-wherever-they-run`.

## Goal

The environment product runs on one managed cloud provider, chosen by demand, with the same
commands as on the owner's own host (`--machine <name>`).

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

## Phase 1 — One provider

- [ ] **1.1 Threat model first**: the provider's credential (least-privilege token, where it
      lives, never in a store the secret guard does not declare), its spend (a cap the product
      enforces, the owner's budget), and the cleanup of everything it creates. A provider that
      cannot be capped is not chosen.
- [ ] **1.2 The machine comes from the provider**: create and destroy one Linux machine through
      the provider's API, then reach it through the same path as an owned host (`machine add`,
      `machine install`, `--machine`); nothing of the provider leaks into the environment
      commands.
- [ ] **1.3 Every way in has a way out**: a machine the product created is listed, is removed
      by `machine uninstall --data` together with the provider's machine, and a machine left
      behind by a crash is found and named.

## Acceptance criteria

| # | Criterion |
|---|---|
| AC-1 | On a machine the provider created, an environment is reached, extended, stopped and removed with the same commands as a local one. |
| AC-2 | With the laptop asleep, that machine still enforces lifetime and retention. |
| AC-3 | After `machine uninstall --data`, the provider holds no machine, disk or address the product made, and the spend stops. |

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
- **What closes it:** Phase 1 done and AC-1 to AC-3 passing on a machine the chosen provider
  created.
