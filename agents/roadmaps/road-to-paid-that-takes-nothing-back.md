---
complexity: structural
status: open
tree_pin: 8b75cc0b1
---

# Roadmap: paid that takes nothing back

> **Source:** `agents/tmp.old/inbox-2026-12-b/m2/` (owner transcript of
> 2026-12-01 with three owner turns, two supplied plans and an annex). Owner:
> "wie könnte ein prämium model hinter agent platform und den einzelnen
> packages aussehen? bzw. wie kann man es monitrisieren?" (`chat.txt:6`);
> "sollten wir das von anfang an planen oder lieber hinterher?"
> (`chat.txt:919`); "Gehe mit der aktuellen Analyse in die Tiefenanalyse mit
> allem was Du nun weißt. Loope dort auch wieder 3 mal, bis zur finalen
> Roadmap" (`chat.txt:1229`).
>
> **Pins:** `event4u-app/agent-platform` `main@8b75cc0b1`; `PL:` prefixes
> `file:line` at that pin. Everything else in the transcript (prices, six
> revenue streams, package layouts) is an assistant proposal, not an owner
> decision. No legal or tax statement in this file is advice; every one of them
> is a reason for an owner decision with professional review (O2, O5).
>
> **Arrivals:** 2 — `inbox-2026-12-d/m5` (2026-12-04): clip history sync
> between devices is no case for M1 (§ Not in this roadmap);
> `inbox-2026-12-d/m6` (2026-12-04): a swarm tier split proposed (its
> `chat.txt:518-527`), not adopted; constraint carried: safety, privacy and
> isolation are never paid.

## Goal

The platform can take money for things that cost money to run or that an
organisation needs a contract for, and nobody who uses a product today loses a
feature, needs an account, or sends a signal they did not choose to send.

Planned now, built later (owner question `chat.txt:919`): "now" is a handful of
boundary lines and the owner decisions of Phase 0. Whether anything paid is
built is decided by a public demand gate whose floor is written down before the
window opens.

## Non-goals

- No paid edition, Pro tier, premium pack or paid distribution of agent-config
  content (T1, owner-confirmed).
- No Pro editions of Switch or Nexus; no feature that ships under MIT today
  moves behind a payment (T5).
- No gateway, request routing, or hosted worker that runs a user's provider
  login (T2).
- No entitlement, licensing, metering or identity package, no licence server,
  no `premium/` folder in this repository (T6).
- No consumer telemetry for "active installations" (T3).
- No own marketplace with checkout, revenue share or payouts.
- No paid memory or knowledge product in this roadmap. The 2026-11-24 "No
  Agent Memory" ban was lifted on 2026-12-02 (E2 of
  `road-to-a-memory-that-travels-with-its-owner.md`); a paid line for Space
  would be a new owner question, not part of this roadmap. Agent Space,
  Agent Harness and Agent Browser do not exist in this tree (`ls PL:apps` →
  `agent-config`, `agent-nexus`, `agent-switch`), and Browser and a further
  product are open owner questions there (O3, O5).

## What the tree says (verified 2026-12-02 at the pin)

| # | Finding | Evidence |
|---|---|---|
| T1 | The agent-config suite "is and remains open-source. There is no commercial tier, no Pro tier, no paid distribution — now or in the future." Owner intent confirmed 2026-10-31; reopening needs a superseding ADR and re-arms the legal pack's attorney-review gate. The legal notice repeats it. | `PL:apps/agent-config/docs/decisions/ADR-108-open-source-forever-no-commercial-tier.md:17,19,31,35-37`; `PL:apps/agent-config/LEGAL_NOTICE.md:11` |
| T2 | Switch and Nexus declare their non-goals "permanently, not merely unscheduled": no request-level routing, no holding or forwarding of logins, no hosted dashboard. Nexus leaves one door in writing: a relay over the internet "only … with end-to-end encryption and a relay you can host yourself". | `PL:apps/agent-nexus/NON-GOALS.md:5,41,65,84-94`; `PL:apps/agent-switch/NON-GOALS.md:5,41,65,84-91` |
| T3 | Consumer telemetry is off by contract; adoption is read from public counters only. The same contract holds a tested demand-gate pattern: probe page, signal definition, floor, 90-day window, recorded met/missed. | `PL:apps/agent-config/docs/contracts/adoption-signal-floor.md:57-66,129-142` |
| T4 | Products are MIT (root, Switch, Nexus, AC); contributions are taken under MIT with no CLA; the community-contributions table is empty. | `PL:LICENSE:1-3`; `PL:apps/agent-nexus/package.json:30`; `PL:apps/agent-switch/package.json:30`; `PL:apps/agent-config/CONTRIBUTING.md:596-599`; `PL:apps/agent-config/CREDITS.md:160-169` |
| T5 | Several features the transcript files under "Pro" ship today: pools and pace suggestions, SSH remote, config export/import across machines, settings shared across profiles, cost budget and tracking, a benchmark tree, a container deployment. | `PL:apps/agent-nexus/NON-GOALS.md:50-63,89-92`; `PL:apps/agent-nexus/src/config-transfer.ts:2`; `PL:apps/agent-nexus/src/share.ts:2`; `PL:apps/agent-config/src/scripts/cost/budget.mjs`; `PL:apps/agent-config/internal/bench/`; `PL:apps/agent-config/deploy/README.md` |
| T6 | One shared package (`packages/theme`); `packages/protocol` and `packages/core` are open steps after both cutovers. No plugin runtime, entitlement code or platform organisation model in any product (org mentions are provider-account orgs). | `ls PL:packages` → `theme`; `PL:agents/roadmaps/road-to-one-platform-repo.md:105,398-405`; `PL:apps/agent-nexus/src/dir-resolve.ts:57` |
| T7 | A pack manifest exists: `pack.yaml` with `requires`, `surface_tier`, `trust_level_default`, `token_passport`, in 12 domains. | `PL:apps/agent-config/src/domains/laravel/pack.yaml:11-25`; `ls PL:apps/agent-config/src/domains` → 12 |
| T8 | The Claude marketplace file is a deprecated bootstrap shim; content travels by public npm. Neither channel carries a payment. | `PL:apps/agent-config/.claude-plugin/marketplace.json:8` |
| T9 | The tree names no seller: copyright "event4u.app" / "event4u"; the AC package-supplier line carries an address at the owner's employer's domain. | `PL:LICENSE:3`; `PL:apps/agent-config/REUSE.toml:3,13` |
| T10 | AC ships a legal pack and finance packs under a research-only disclaimer. | `PL:apps/agent-config/LEGAL_NOTICE.md:3-11`; `PL:apps/agent-config/src/domains/legal-review-prep/`; `PL:apps/agent-config/src/packs/finance-basic/`, `finance-advanced/` |
| T11 | `apps/agent-nexus/relay/` already exists and is a **local hook relay** (`as-hook`, Rust, stdin → engine), not an internet relay. A sync service named "relay" would collide with it in names, Nx project tags and NON-GOALS wording. | `PL:apps/agent-nexus/relay/src/main.rs:1-8`; `PL:apps/agent-nexus/relay/project.json:3` |
| T12 | `check-boundaries.mjs` checks product↔product and `packages/`→product reaches; it has no rule against importing code that lives outside this repository. | `PL:scripts/check-boundaries.mjs:2-8` |
| T13 | Platform-level decisions live at the root once named (R11); committed `agents/` content includes decisions (R18). `PL:agents/decisions/` does not exist yet. The platform has no issue templates (`.github/ISSUE_TEMPLATE/` absent). | `PL:agents/roadmaps/road-to-one-platform-repo.md:99,106`; `ls PL:.github` |
| T14 | Edits inside `apps/agent-config/` are made in the AC repository until that roadmap's 6.2. | `PL:agents/roadmaps/road-to-agent-config-in-the-platform.md:324-325` |

Public counters (npm downloads, stars) and every market, provider-terms and
legal statement in the supplied plans are not checkable offline and are
**unverifiable** here; they are listed in the annex of the supplied proposal
and re-read in 2.1 and O5.

## Decisions

Agent's calls, reversible; owner-reserved questions are Phase 0.

| Id | Question | Answer |
|---|---|---|
| C1 | Plan now or later? (`chat.txt:919`) | Plan now, build after the gate. "Now" is Phase 1 only; the larger "P0" of the supplied V3 plan (entitlement provider, capability resolver, metering schema, manifest commerce block) is not built: none of it has a consumer (T6), and a server-side check needs no client licence code. The owner may override (O11). |
| C2 | What could be paid? (`chat.txt:6`) | Per product: AC — nothing (T1). Switch, Nexus — nothing local (T5). Platform — M1 hosted sync for Nexus between a user's own devices, end-to-end encrypted, self-hostable server; M2 an organisation contract (hosted org sync, onboarding, response times), per organisation, not per seat. M3 the registry lists, never sells. |
| C3 | Which supplied plan wins where they differ? | The one consistent with T1–T14. The V3 plan states it did not audit the tree (`plan-a.md:9`); its paths `packages/{config,harness,plugin-sdk,…}` do not exist. |
| C4 | Name of the sync service | Not "relay" (T11). Working name "sync service"; final name with O5's mark check. |
| C5 | Where do the boundary lines live? | Existing roadmaps where they own the subject (edits below); this file holds only what none of them owns: Phase 0, the gate and the conditional build phases. |
| C6 | Demand signal | Public signals only, on the T3 pattern; no in-app prompt, no tracking on the page. |

## Phase 0 — Owner decisions (no code)

Nothing in Phases 2–4 starts before O1–O4 are answered. The agent prepares
each as a decision record with the options named here.

- [~] **O1 Scope of ADR-108.** It names the agent-config suite (T1), which now
      lives in this repository. Options: (a) AC only, platform services may be
      paid; (b) every product; (c) superseded (owner only, superseding ADR in
      the AC repository, T14). Agent's recommendation: (a), recorded as a
      platform decision that cites ADR-108 unchanged.
- [~] **O2 Who sells, and who holds the rights.** A named person or legal
      entity, and written clarity that the rights in the code sit there (T9).
      Employment, company and tax law: professional review required, not an
      agent answer.
- [~] **O3 What the money is for.** Covering the hosting cost of M1, or paying
      for work. The two differ by orders of magnitude in the users needed
      (supplied annex § C, unverified assumptions).
- [~] **O4 Account.** Accept an account that exists only for M1/M2, never for
      local use.
- [~] **O5 Professional review before the first euro**, with a budget the
      owner sets: manufacturer status under the EU Cyber Resilience Act,
      product liability from the new German law (stated in-force date
      2026-12-09, unverified), consumer withdrawal and terms, platform-reporting
      duties if third parties ever sell, the effect of a paid service on the
      disclaimers of T10, and which product name is protectable as a mark.
- [~] **O6 Licence of components not yet released** (the sync server): MIT or
      a copyleft licence, with T2's self-hosting promise fixed.
- [~] **O7 Employer as design partner.** The transcript's worked example uses
      the owner's employer; whether that is acceptable is separate from demand.
- [~] **O8 Payment route.** Merchant of record versus own invoicing; provider
      choice. Spend- and tax-bearing.
- [~] **O9 Price range shown on the demand page** (2.2). The transcript's
      prices are unvalidated proposals.
- [~] **O10 Floors of the demand gate** (2.3).
      council 2026-12-15 (subscription seats, 2 of 2 present, neutral prompt; local record `agents/runtime/council/responses/q1215-gates.md` G1, prompt `agents/runtime/council/q1215-gates-prompt.md`): **split, stays open.** One seat takes the 2.3 proposal as written (25 accounts in 90 days, 3 organisations), with the owner-connected exclusion for M1 too, the 90 days counted from the page being linked where people see it (README, release notes), and the six-month lockout as a setting. The other seat asks for counting rules first (what a distinct account is, what counts as connected to the owner) and a reason for the numbers. No step is unblocked by it: 2.1–2.3 also wait for O1–O4 and O9, which are the owner's.
- [x] **O11 Keep C1's small "now"**, or build the V3 plan's contract layer
      before demand is shown.
      arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim, no recommendation shown; ≥ 60 % decides; record `agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **keep C1's small "now", 16 of 16.** Reason: no contract layer before Phase 2
      shows demand. Dissent: none. Revisit if Phase 2's demand gate passes.

## Phase 1 — Boundary lines

- [ ] **1.1 Platform decision record** (after O1): `agents/decisions/` gets
      one record stating the ADR-108 scope as decided, and M0 as a rule: "a
      released capability does not become paid; no account for local use."
      verify: the file cites `ADR-108…md:31` unchanged; independent review
      confirms no AC file was edited from here (T14).
      blocked: owner — the record states O1's answer (ADR-108's scope), which is open.
- [x] **1.2 Keep-out rule in `scripts/check-boundaries.mjs`** (T12): an import
      specifier in any product or package that resolves outside the repository
      root, or names a package declared neither in the workspace nor in the
      importing product's `package.json`, fails the gate. Paid server code, if
      ever, lives in another repository and is reached over a documented
      protocol, never linked.
      verify: red first — a fixture product importing `../../outside/x` and an
      undeclared package name turns the gate red; the existing fixtures stay
      green; the current tree passes.
      done: 2026-12-07, not gated by O1 (only 1.1 waits for it). `keepsOut` in
      `scripts/check-boundaries.mjs`; `tests/boundaries.test.mjs` +5 (outside
      the repository, undeclared package in each import form, declared /
      builtin / workspace / self pass, nearest package.json, and what is not
      held to it), the first three seen red. Not held to it: agent-config while
      it is imported from its own repository (it has 2 outside-root strings and
      undeclared names in bench fixtures; the rule starts at its cutover, 6.2 of
      `road-to-agent-config-in-the-platform.md`), and for the declaration half
      `fixtures/` folders and imports written inside strings (Nexus' references
      engine reads them as data). After review (+2 tests, each fix seen red with
      it neutralised): `--root` resolved and real, a path judged where a link
      points, stylesheet `url()` and `file:`/`link:` dependencies, backslash
      paths, the compiled-depth allowance only under `tests/`, `Object.hasOwn`
      for declarations, a builtin's subpath not taken for the builtin. Known
      limits, by design a lint and not a parser: an import in a block comment
      or a template-literal `import()`, an escaped `\x2e` path, and the
      workspace read from its folders rather than `pnpm-workspace.yaml`; a
      relative path in plain prose fails (strict side). The real tree passes.
- [ ] **1.3 Name kept apart** (C4): the decision record of 1.1 says the hook
      relay under `apps/agent-nexus/relay/` is unrelated to any sync service.
      verify: `grep -n relay` over the record and `apps/agent-nexus/NON-GOALS.md`
      shows no sentence that uses one name for both.
      blocked: the sentence lives in 1.1's record, which waits on O1.
- [x] **1.4 Lines in existing roadmaps** (C5), each one sentence:
      `road-to-one-platform-repo.md` § Deferred: "`packages/protocol` gains the
      sync-service shapes — trigger: Phase 3 of
      `road-to-paid-that-takes-nothing-back.md` opens"; § Decisions O6 note: "a
      hosted sync service runs outside the user's machine and adds no listener
      to a product; O6 is unaffected"; `road-to-agent-config-in-the-platform.md`
      § Not in this roadmap: "any change to ADR-108; the platform cites it
      unchanged (`road-to-paid-that-takes-nothing-back.md` 1.1)".
      verify: the three lines are present; `./agent-config roadmap:progress`
      (or the platform's equivalent) regenerates without error.
      done (2026-12-07): the § Deferred row and the O6 sentence were already in
      `road-to-one-platform-repo.md`; the ADR-108 bullet of
      `road-to-agent-config-in-the-platform.md` gained its cite of 1.1;
      `node scripts/roadmap-progress.mjs --repo .` and `node scripts/check-roadmaps.mjs` pass.

## Phase 2 — Demand gate (public signals only)

Starts when O1–O4, O9 and O10 are answered.

- [ ] **2.1 Baseline**: npm downloads per published package and repository
      stars, with date and source URL, written into this step.
      verify: the row stands here with the command or URL used.
      blocked: Phase 2 starts when O1–O4, O9 and O10 are answered (owner).
- [ ] **2.2 One page, "What we might charge for"**, on the docs site built by
      `scripts/build-docs-site.mjs`: M0 at the top, M1 and M2 in a paragraph
      each, the O9 range, and one issue form per item under
      `.github/ISSUE_TEMPLATE/` ("I would use this", "my organisation needs
      this", optional size). No tracking on the page.
      verify: the site builds locally with the page; the forms render in a
      throwaway fork. Publishing (merge that deploys) is confirmed by the owner
      in the turn.
      blocked: Phase 2 gate (O1–O4, O9, O10 open); the page shows O9's range.
- [ ] **2.3 Floors written before 2.2 merges** (O10). Proposal for the owner:
      M1 met at 25 distinct accounts within 90 days of the page reaching
      `main`; M2 met at 3 organisations not connected to the owner.
      verify: the floors stand in this step with a date earlier than 2.2's
      merge commit.
      blocked: the floors are O10's answer (owner).
- [ ] **2.4 Outcome recorded** per item, "met" or "missed", with issue links.
      Missed: not built, not reopened before six months or a fivefold 2.1
      baseline.
      verify: one row per item here.
      blocked: follows 2.2's page and its window.

## Phase 3 — M1 hosted sync, only if 2.4 records "met"

- [~] **3.1 O5 done**, findings turned into steps here (owner, professional).
- [ ] **3.2 Sync server** in its own repository, self-hostable, end-to-end
      encrypted, unable to read content; licence per O6. Nexus speaks to it
      over a versioned protocol in `packages/protocol`.
      verify: a test proves the server stores ciphertext only; a profile's
      credential store is not in the sync set; 1.2 stays green.
      blocked: Phase 3 opens only when 2.4 records "met" for M1.
- [ ] **3.3 Self-hosted first**: a user runs the server on own hardware and
      syncs two devices.
      verify: two-device sync on a self-hosted instance, recorded here.
      blocked: follows 3.2 (Phase 3 gate).
- [~] **3.4 Hosted instance** with account (O4) and payment (O8); the server
      refuses an unpaid account, Nexus shows the server's answer and carries no
      licence code (owner: spend, tax).
- [~] **3.5 Price** from 2.2 answers and the hosting cost measured in 3.3
      (owner).
- [ ] **3.6 Non-goals in the same PR**: `apps/agent-nexus/NON-GOALS.md:93-94`
      names the self-hosted and the hosted way.
      verify: the diff of the 3.4 PR contains the NON-GOALS change.
      blocked: rides with 3.4 (owner: spend, tax).

## Phase 4 — M2 organisation contract, only if 2.4 records "met"

- [ ] **4.1 Free mechanics first**: organisation packs and policy distribution
      from a repository the organisation owns, in the roadmap that owns plugins
      or packs once one exists; usable without a contract.
      verify: a fixture organisation repository distributes one pack with no
      account.
      blocked: Phase 4 opens only when 2.4 records "met" for M2; organisation pack and policy distribution has no owning roadmap here (`apps/agent-nexus/agents/roadmaps/road-to-packs-that-carry-only-looks.md` owns look packs only and leaves config, skill and rule packs to Agent Config, `:47`, `:53`).
- [~] **4.2 Two design partners** under a written contract (owner, O2, O7).
- [~] **4.3 Contract contents** in the order the partners ask (owner).
- [~] **4.4 Price** per organisation in sizes, set with the partners (owner).

## Acceptance criteria

1. A fresh install of Switch, Nexus and AC works offline with no account, and
   every command, setting and view released before this roadmap behaves as
   before (T5).
2. No file in this repository contains a price, tier name, licence check or
   entitlement read (1.2, Non-goals).
3. ADR-108 is cited, never edited from here (T1, T14).
4. No signal leaves a user's machine for the gate; the gate reads public
   counters and issues only (T3).
5. No payment page, checkout or invoice exists while O2 or O5 is open.
6. Any hosted service stores only ciphertext, never logins, and has a
   self-hosted path that works first (T2, 3.2, 3.3).
7. Agent Space, Browser and a software factory get no paid line here (owner
   statements and open owner questions in `road-to-one-platform-repo.md` and
   `road-to-a-memory-that-travels-with-its-owner.md`).

## Stop rules

| If | Then |
|---|---|
| a step makes a released capability require payment or an account | dropped (M0) |
| a step needs a signal the user did not switch on | dropped (T3) |
| O2 or O5 is open | no payment page, checkout or invoice |
| 2.4 records "missed" | Phases 3/4 for that item stay closed |
| the hosted service could read content or cannot be self-hosted | no hosted instance (T2) |
| a request arrives to sell AC content | answered with ADR-108; only the owner reopens it |

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| Opaque `entitlement` field in a plugin manifest, ignored by the runtime, with "a licence never grants a permission" and its test; "no source is privileged by payment" | a plugin roadmap is adopted (a proposal exists only in an inbox, not in `agents/roadmaps/`) |
| Checkout and revenue share in a registry | 10 third-party plugins sold by their authors elsewhere and three of them asking |
| Capability resolver as a package | a plugin runtime exists and a second product needs the same answer |
| Cloud workers on API keys only | M1 running six months and demand recorded on the 2.2 pattern |
| Voluntary supporter licence | O5 answers its effect on legal status |
| Gateway | the owner removes two permanent non-goals of T2 |

## Not in this roadmap

- Any edit inside `apps/agent-config/` (T14).
- Prices beyond the O9 range; growth or conversion work.
- Plugin runtime, harness, Space, Browser; this roadmap adds lines to theirs
  when they exist and builds none of them.
- Any paid privacy control: never (owner 2026-12-03, D6 of
  `road-to-privacy-that-holds-in-every-product.md`). A privacy control is store
  separation between people, credential refusal and errors that leak no secret;
  a hosted service with its own running cost is not one and may be priced here.
- Clip history sync between devices: the clip roadmap
  (`apps/agent-nexus/agents/roadmaps/road-to-one-bar-for-launch-copy-drop-and-shot.md`)
  queries a paired host live over the owner's SSH and replicates only curated
  collections; it adds no case for M1.

## Risk register

| Risk | Effect | Guard |
|---|---|---|
| A paid offer is announced before there is a seller | personal liability and tax exposure (professional review) | O2, stop rule 3 |
| A "Pro" flag appears in a product "for later" | a fork removes it; trust lost | 1.2, criterion 2 |
| The demand page is read as a promise | disappointed askers | 2.2 says "might", 2.4 publishes the outcome |
| Monetising changes a legal status unnoticed | duties under EU and German law | O5 before 3.4 |
| The sync service becomes a credential path | breaks T2 and provider terms | 3.2 test: credential store not in the sync set |
| "Relay" names collide | wrong NON-GOALS edit, wrong Nx target | C4, 1.3 |
| Gate met by friends | false "met" | 2.3 counts distinct accounts and unconnected organisations |
