---
complexity: structural
status: open
tree_pin: 08f5f49c7
---

# Roadmap: a memory that travels with its owner (Agent Space)

> **Source:** `agents/tmp.old/inbox-2026-12-b/m4/` (owner transcript of
> 2026-11-30 with three supplied plans and a ChatGPT revision set v2/v3).
> Owner: "Nexus wird ja meine AI Komandozentrale" (chat.txt:7); "AN als
> Oberfläche wäre schon gut, dann haben wir alles in einer Oberfläche. Space
> kann dann das Gedächnis sein, was man mit AN oder auch AC nutzt. Mit jedem
> einzeln oder mit beidem zusammen" (chat.txt:2089); knowledge "einmal remote
> (auf den servern, per ssh erreichbar), aber auch lokalte parts beim user"
> (chat.txt:1149).
>
> **Second source:** `agents/tmp.old/inbox-2026-12-c/` (owner transcript of
> 2026-12-02 with a three-step revision set and two further plans; `chat.txt`
> citations from 368 on and `chat-b.md` citations refer to this round).
> Owner: research "[six named memory and agent tools¹]" and "was können wir
> lernen, nutzen und adaptieren?"
> (chat.txt:368-370); "Mitarbeiter A darf nicht die Passwörter/Tokens von
> Mitarbeiter B haben oder seine privaten Nachrichten lesen können"; "strikte
> Trennungen zwischen privatem, Projekt-, Produkt- & Teamwissen";
> Zugangsdaten "nicht in das Gedächnis von AC, Space oder sonst was
> gelangen" (chat.txt:1077); "Ok, aber Space hat wissen zu Projekten? Es
> verbessert das Team? AC geht ohne Space, aber Nexus ist besser wenn man
> beides hat, Space und AC?" (chat-b.md:189).
>
> ¹ `ENC1:JZM1+aGmgLE+h6o6NBx6c73CcYYZ/QupHfD1O39XJzI/1IBspDqc0xNBWCn+LcEycxkeMO+gsatW+Bf867gXI8Gy4IvSnRjdW6+cy00rumW10oXWdT3lfMnN2Eq7+83frT6OGc7x+9wrhM4oeptP/9wC03gN19lwschuvgVPTwmUCUuHkg==`
> — read with `node scripts/link-crypto.mjs decrypt --value '<token>'`.
>
> **Pins:** `event4u-app/agent-platform` `main@8b75cc0b1`; claims re-read in
> the working tree at `3fb5e47b3` (a descendant). `PL:` prefixes `file:line`
> in this repository, `AC:` prefixes `apps/agent-config/`, `NX:` prefixes
> `apps/agent-nexus/`. The supplied plans read the old AC repository at
> `b1b56e1434` and an external `agent-ide-plugin` repository; rows that rest
> only on those are marked *unverified here*. Rows F14-F21 and the privacy
> edits re-read at `08f5f49c7`.

## Goal

Agent Space is the owner's own memory: notes, to-dos, things filed from chats,
what agents note down for the owner, the owner's knowledge about projects that
has no repository home (D13), and the part of knowledge the owner releases to
travel. It is a headless product (`apps/agent-space/`, CLI and a stdio MCP
server, files on disk). Agent Nexus is its only graphical surface.
agent-config (AC) reads from it and writes into it through a contract. Each
product works alone, and Space works with Nexus, with AC, or with both. What
the owner releases reaches the servers the agents run on, on command, over
SSH, without a listener.

Space improves the team in one way first: a note the owner hands to a
repository becomes, through AC's human-gated inbox, a tracked page the team
gets by Git (2.1). A shared team vault is decided separately (E12, Phase 7).

Privacy is part of the goal (chat.txt:1077). Who may read an entry is decided
by the vault it is in, never by a header field. What an entry is about is one
binding: a project, a product, the team, or none (private). No Space file takes
a credential: every write passes one guard that refuses on a hit and refuses
when the guard itself is missing. Text taken from one person's sessions, mail
or chat stays in that person's `items/`. What this cannot protect is written
down as a limit (D12). The same rules for every other product are in
`road-to-privacy-that-holds-in-every-product.md`.

Space does not take over AC's project memory, code graph or retrieval; those
stay in AC, which since 2026-12-01 lives in this repository
(`road-to-agent-config-in-the-platform.md`).

## Non-goals

- No "Agent Notes" product and no Space window of its own (owner,
  chat.txt:2089). Trigger for revisiting: a named user without Nexus.
- No note text, to-do text or search result in the Nexus store
  (`NX:src/store/store.ts:14-16`, privacy floor).
- No HTTP listener, daemon or port while `road-to-one-platform-repo.md` O6 is
  open (`PL:agents/roadmaps/road-to-one-platform-repo.md:112`).
- No automatic loading of the owner's items into any session.
- No move of AC's memory, graph, index or retrieval into Space or into a
  `packages/` folder (no second consumer, see F4).
- No SQLite, block editor, CRDT, team sync, Linear/Jira mirror or project
  board in Space (team tasks stay in Linear/Jira).
- No credential in any Space file, no "secret" zone, no password manager;
  logins stay where each provider keeps them (`NX:NON-GOALS.md:65-72`). An
  entry may name where a credential lives, never hold it.
- No audience or privacy class as a header field (F16).
- No claim that `items/` is hidden from an agent with a shell in the owner's
  account (F17); the zones are a delivery rule.
- No text derived from one person's sessions, mail or chat in `shared/`, a
  team vault or any file Git tracks without that person's release (D11).
- No encryption of a vault offered as a privacy measure (Deferred).
- No always-on Space context and no feed into AC's memory lookup or `ask`
  (F19).
- No edits inside `apps/agent-config/` from this repository before AC's
  cutover step 6.2 (`PL:agents/roadmaps/road-to-agent-config-in-the-platform.md:30-31,291`);
  AC-side steps land in the AC repository until then.

## What the tree says (verified at 3fb5e47b3; F3 and F14-F21 at 08f5f49c7)

| # | Finding | Evidence |
|---|---|---|
| F1 | AC is in this repository as a third product; a new product is one entry in the registry, and the boundary check covers every registered product. The plans' "agent-config stays its own repository" and "boundary check covers Switch only" no longer hold. | `PL:scripts/products.mjs:4,30,48,66`; `PL:scripts/check-boundaries.mjs:5,15-21`; `PL:agents/roadmaps/road-to-one-platform-repo.md:420-423` |
| F2 | Platform step 1.8 (create and push the repository), the gate every supplied plan waits on, is done. | `PL:agents/roadmaps/road-to-one-platform-repo.md:185` |
| F3 | The platform's 2026-11-24 "No Agent Memory" ban was lifted by the owner on 2026-12-02 (E2); the line now records the lift and reads as the retired product. "No feature work and no further product" (O5) is still open. | `PL:agents/roadmaps/road-to-one-platform-repo.md:111,420-423,426` |
| F4 | Nexus and Switch use none of AC's graph or memory machinery. | grep `code_graph\|agents/map\|memory_lookup\|agents/memory` in `NX:src`, `apps/agent-switch/src` (no hits outside tests, per supplied plan T1; *re-run in 0.4*) |
| F5 | AC states that its "second brain" is agent-facing memory and that a human PKM is "a different product for a different consumer". Its memory has a measured recall lift; its graph benchmark does not carry the graph (2.8 M vs 290 k tokens per success). | `AC:docs/second-brain-scope.md:1-6,85-90`; `AC:agents/roadmaps/road-to-honest-graph-freshness.md:36-37` |
| F6 | AC's per-repository inbox exists: `agents/tmp/` is the user's space, the agent never writes into it; processed files go to `agents/tmp.old/`. Nexus reads neither the inbox nor `agents/owner-questions.md`; AC has 9 open owner questions. | `AC:docs/contracts/agents-layout.md:116-127`; `AC:agents/owner-questions.md:9`; grep in `NX:src`, `NX:gui/src` → 0 |
| F7 | AC's user-global layer lives under `~/.event4u/agent-config/` and never leaves the machine (ADR-299 point 4). | `AC:src/scripts/_lib/agent_user_profile.ts:8-11`; `AC:docs/decisions/ADR-299-a-graph-home-beside-the-project-graph.md:86` |
| F8 | Nexus has no note, to-do or Space page: eight page ids. | `NX:gui/src/v3/frame.tsx:214` |
| F9 | The product-to-product pattern exists: stdio MCP without a port, read on every request, writes marked non-read-only. | `NX:src/link/mcp.ts:1-14` |
| F10 | Nexus has a port-less remote path, `ssh <host> agent-nexus remote rpc`, off by default, approvals only; it is "not a sandbox". | `NX:src/remote.ts:1-16` |
| F11 | Nexus' reads of AC's settings path, title sidecar, bracket layout and token source are pinned by a contract test since `ed9ec8289` (after the pin). Council `responses/` and `live/` are not in it. | `PL:tests/nexus-reads-ac.test.mjs:1-18`; `NX:src/council-runs.ts:3,233,310` |
| F12 | AC's MCP catalog has no inbox, note or to-do tool. | `AC:src/scripts/mcp_server/consumer_tool_catalog.json` (0 names) |
| F13 | GUI text goes through `t()` in every language; a lint fails on inline text. | `PL:AGENTS.md` § Languages |
| F14 | This roadmap had no line on secrets, credentials or passwords before this edit. | `grep -n -i 'secret\|credential\|password'` on this file at `08f5f49c7` → 0 lines |
| F15 | AC already strips userinfo, token, query and fragment from an origin and folds ssh, scp and https forms into one value; without a remote it falls back to `file:<absolute path>`. AC's own project id is a keyed hash with a key per machine, so it does not travel. | `AC:src/scripts/code_graph/repo_identity.ts:3-9`, `:87-101` |
| F16 | One Git repository cannot keep some entries from its remote: a push sends commits, a commit holds the whole tree. The former single-repository D7 plus the former `scope:` proposal in E7 therefore could not keep `private` entries home. | D7, E7 as of `08f5f49c7` |
| F17 | The `shared/`/`items/` guards are CLI and MCP rules; an agent with a shell in the owner's account reads the files directly. | 1.2, 4.1 |
| F18 | 5.3 as of `08f5f49c7` let AC read all of `shared/` with no project filter: a session in project A would receive entries about project B. | 5.3 as of `08f5f49c7` |
| F19 | AC's recall channels the Space entries would feed answered 2 times in 1,227 fires (AC's own record, itself marked unverified); `_cross_repo_hits` returns `[]`; the `knowledge` intent of `ask` has no source. | `AC:agents/roadmaps/road-to-a-learning-pipeline-that-yields-lessons.md:74`; `AC:src/scripts/memory_lookup.ts:595-608`; `AC:src/scripts/code_graph/ask.ts:31` |
| F20 | AC generates machine-derivable project knowledge (owner 2026-11-21); knowledge only a person has is welcome through intake as confirmed, disputable cards beside the generated topics (owner 2026-12-03, AC ADR-306, which revised the 2026-11-21 "no owner-written context" reading). Its planned generator writes a `gap:` line for every item without a machine source. | `AC:agents/roadmaps/road-to-repo-knowledge-generated-not-written.md:312`, `:168-173` |
| F21 | Nexus already reads mail (Gmail, Microsoft, IMAP) and keeps IMAP passwords and OAuth grants in the OS keychain, not in a file. | `NX:src/mail/`; `NX:src/mail/mailboxes.ts:9-10` |

## Decisions

| Id | Question | Answer |
|---|---|---|
| D1 | One roadmap or three (notes, knowledge reach, memory)? | **One.** The owner treats them as one subject (chat.txt:2089); the three supplied plans already merged into one master. Contract fixtures go to the AC roadmap (F11), AC-internal layering and graph work go to AC's own roadmaps. |
| D2 | What does Space own? | Zones `items/` (owner's notes, to-dos, filed text, agent-created entries; never auto-loaded) and `shared/` (what the owner released, each with one binding; only the owner writes). Zones are a delivery rule, not secrecy (F17). Who may read is the vault (D4). Not AC's project memory, graph, index or retrieval (F4, F5). |
| D3 | Storage | One Markdown file per entry with a header: `schema`, `id`, `kind: note\|todo\|project\|product\|knowledge`, `state`, `title`, `created`, `updated`, optional `due`, `links`, `handed`, `by`, `taint`, and for knowledge entries `description`, `paths`, `answers`, `review_after`. **Binding** replaces `project`: exactly one of `project: <id>` (D13), `product: <id>`, `team: true` (team vaults only), or none (= private, cannot leave `items/`). A `project` entry carries `repos:` in AC's canonical origin form (F15); a `product` entry lists project ids. The entry id is the key, a slug is an alias. `links:` point to a repository file as `origin#path` and are never fetched. No field named scope, visibility or private. Unknown fields survive a write. Edits only when the hash of the content read still matches, under a per-entry lock; otherwise abort with a message. Basis: supplied measurement (8 writers: shared file lost ~1,700 of 2,000, file per entry lost 0; 5,000 entries listed in ~17 ms; Linux container, *unverified here*, repeated in 0.5). |
| D4 | Home | `~/.event4u/space/`, override `EVENT4U_SPACE_HOME`; beside AC's root (F7), never under `~/.agent-switch`. The home is **not** a repository; it holds `vaults/<name>/`, each one audience. Folders 0700, files 0600 on POSIX; on Windows under the user profile (inherited ACL, not claimed as secrecy). |
| D5 | Contract | `agent-space … --json` and `agent-space link status --json`; `agent-space mcp serve` after F9. No port. |
| D6 | Handoff to a repository | Owner action only (CLI or a Nexus click), never an MCP tool, so `agents/tmp/` stays the user's space (F6). Each handoff has an id, an intent and a receipt; a repeated command makes no second copy; the original stays in Space. |
| D7 | Travel | **One Git repository per vault, at most one remote**; the default personal vault has none. A second personal vault (for example `work`) replaces the former `scope:` field. The owner sets each remote (own server over SSH); push and pull per vault, on command only. Conflicts stay Git conflicts; one file per entry keeps them small. |
| D8 | Remote read | Read-only, with host, commit and evidence in every answer; a dedicated SSH key bound to a fixed command, no shell, no forwarding. |
| D9 | Credentials | One guard before every Space write: `add` (CLI and MCP), edit, `release`, `hand`, `publish`, and every incoming `pull`. A high-confidence hit refuses and shows a masked preview; a missing or throwing guard refuses. A person may mark one line as a false positive on the CLI; no MCP parameter overrides a hit. Space's test reads the same fixture corpus as AC's detector until the harness package owns one detector. |
| D10 | Which entries reach a session? | Released entries in an installed vault whose binding is the checkout's one active project, a product listing it, or the team vault holding it, matched by `paths:`. With several projects for one origin the owner chooses once per checkout (`agent-space project use`), stored in the Space home; without a choice nothing is delivered (closes F18). |
| D11 | Text from one person's sessions, mail or chat | Lands only in that person's `items/` with `taint`; the mark is shown at release, hand and publish. |
| D12 | Stated limits | In the contract and every guide: an agent with a shell in the owner's account reads that account's files; a detector misses a password without format and without a keyword nearby; what was pushed cannot be recalled, the credential is rotated; a Git host's push protection depends on the plan and can be bypassed by a member. |
| D13 | Project knowledge in Space | Space holds project knowledge that has no repository home: projects spanning several repositories, repositories without `agents/`, projects before their first repository, the owner's own notes about a project. Knowledge with a repository home stays there and reaches Space only as a reference (`links:`). A project is keyed by a stable id chosen once; its origins are the `repos:` of its `project` entry (D3). AC's `repoId` is machine-keyed (F15) and is never the key. Whether origins travel to a remote is E14. |
| E1 | May Space be created as a further product (O5)? | **Answered, owner 2026-12-09: yes.** Space is created as a further product, CLI first, as `apps/agent-space/`. |
| E2 | The platform says "No Agent Memory, in any form" (2026-11-24); the owner now says Space "kann dann das Gedächnis sein, was man mit AN oder auch AC nutzt" (chat.txt:2089). May AC read `shared/` as its weakest layer? | **Answered, owner 2026-12-02: yes** (option 1: "No Agent Memory" is lifted; Space may be the memory Nexus and AC use). The ban is read as the retired product; `shared/` holds only what the owner released one by one, and AC reads it as its weakest layer. |
| E3 | What may agents read from `items/`? | [~] **Owner.** Proposal: only what the owner handed to them. Council 2026-12-10 (2 of 2 present, subscription seats; local record `agents/runtime/council/responses/e3-items-read.md`, prompt `agents/runtime/council/e3-prompt.md`): option 1 as the shipped default, served **as handed** — only entries handed to the repository the server runs in, with a receipt on this machine, and only while the entry still has the hash recorded at hand time ("changed since hand, re-hand to update"); fail closed when the server's folder is no repository; list and read obey one filter, and an unknown id and a not-handed id give the same answer; an un-hand command revokes. Built that way in 2.1 and 4.1. Owner-only, not built: live reads of a handed entry, agents reading back their own notes (option 2), every open entry of the project (option 3, lowers the floor). Arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim, no proposal shown; ≥ 60 % decides; record `agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **option 1, 11 of 16** (option 2: 5). Reason: least agency — agents read only what the person handed to this repository. Dissent (5): option 2, agents may read back what they created through MCP. Revisit if agents must re-hand their own notes often enough to show in use. Options 2 and 3 stay owner-only. |
| E4 | Owner questions from repositories in "Needs you"? | **Owner 2026-12-09: yes.** Built in 3.4 under the council conditions below. Proposal was: yes, read-only. Council 2026-12-09 (2 of 2 present, subscription seats; local record `agents/runtime/council/responses/e4-needs-you.md`). One member: yes with conditions, reversible, no privacy floor lowered. The other: ready for a bounded prototype, shipping only after the read boundary, title handling and the effect on approvals are verified. Both leave owner sign-off open. Conditions named for a build: read only in repositories the owner opted in or where AC is installed (any cloned repository can ship the file, and agents write it); titles are untrusted bounded plain text kept in memory only, with a canary title absent from persisted webview state, logs, crash reports, telemetry, notifications, model inputs and the store; the read runs in the CLI, outside the webview, confined and capped (missing, unreadable, oversized, non-regular and symlinked files); worktrees keyed by real path and labelled by branch, identical id-and-title pairs collapsed within a repository; the heading re-resolved at click time and the editor launched without a shell; a separate counted section with no notification and no urgent badge, approvals still easy to find; no dismiss or snooze in the first version; a present file that cannot be read or parsed shows one neutral row, never an empty list; one repository's failure leaves the rest usable. Owner-only: whether a standing backlog belongs in "Needs you" at all, which is product meaning. |
| E5 | Does the external `agent-ide-plugin` join the platform's contract checks with one layout fixture? | [~] **Owner.** *Unverified here* (repository not in this tree). |
| E6 | The name "Agent Space" | [~] **Owner.** Register check before the first public version, as for Nexus. |
| E7 | Private versus work items when Space travels | **Answered, council 2026-12-02: vaults per audience** (D4, D7) replace the `scope:` field, decided before any Space code (F16). The Space home is never pushed whole; each remote gets its own Git repository holding only entries released to it. Scope of the claim: a vault decides which entries go to which repository; it does not protect against the remote's members, its host or a same-account agent (F17). Revoking a remote stops future pushes; it cannot erase existing clones. Moving an entry between vaults needs its own rule. Both members agreed; two providers, local council record of 2026-12-02. |
| E8 | May AC's generator render released Space entries as one more layer (local file, path-triggered, capped, with origin)? | **Answered, owner 2026-12-03: yes, gated on evidence** (after an arena of ten designs and a council round, AC ADR-306). The 2026-11-21 rule targeted hand copies of machine facts, not person text; the owner withdrew "no owner-written context". Confirmed, released entries may render into a local, never committed, triggered, capped file beside a topic, with origin and the same staleness and dispute rules as repository cards. The rendering, titles included, starts only when 0.2c clears its pre-set threshold (5.3b); the command nudge waits for 0.2d. Not chosen: query only for good (loses the path trigger), ship before measuring (council: permission to test, not to ship). |
| E9 | What decides whether Space Phases 1-4 are built: the 14-day count of 0.2 or a gap table (AC gaps with no machine source)? Does 0.2's "no place" = 0 close project and team work too? | **Answered, owner 2026-12-09: the gap table (0.2b) decides and orders Phases 1-4.** Project and team work are built unconditionally, with no minimum of evidence. The 14-day note count stays a second reading for the personal-notes part only and closes nothing. (Council 2026-12-02 had proposed the same order.) |
| E10 | A note contains a detected credential: refuse, or store a placeholder? | **Answered, owner 2026-12-02: refuse** (option 1, same answer as D7 of `road-to-privacy-that-holds-in-every-product.md`). Space refuses the write, shows the masked hit and suggests a name and a place for the secret; D9 stands as written. |
| E11 | One active project per checkout when an origin is in several projects (D10)? | **Answered, council 2026-12-02: yes.** An explicit "none" state; an ambiguous origin delivers nothing until a project is chosen. The stored choice is keyed on the origin and the set of projects claiming it, and is asked again when that set changes. Both members agreed; two providers, local council record of 2026-12-02. |
| E12 | Is a team vault (separate Git repository, review on the Git host, read-only for agents) the "filesystem-shipped" shape AC's team-context stub leaves open, beside route A (2.1); with one named pilot team; which host and plan, with push protection for private repositories? | [~] **Owner.** Proposal: yes, route A first; pilot named before Phase 7, which also waits for 0.2b showing items shared by two repositories. Deferred "team Space" means a hosted, writable shared service, not this Git vault. Council 2026-12-02: yes to the shape, route A first; "read-only for agents" is a delivery rule, not enforcement (F17). Owner-only: pilot team, host, plan and cost, and whether members keeping clones is acceptable. Panel 2026-12-11 (Opus + Codex): Phase 7 is not built early behind an off setting; it waits for E12 and a named pilot team. |
| E13 | May Nexus start AC commands when "Known here" opens (3.5)? | [~] **Owner.** Cost measured in 0.8 first. Council 2026-12-02 split: one member says yes, but only for repositories already used with AC, and with an explicit refresh for the rest; the other says no automatic start in the first version, explicit refresh only. Both require a fixed AC binary, a working directory and environment that load nothing from the repository, a timeout and nothing stored. Was owner-only: the latency budget, and auto-start or refresh. Arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim, no proposal shown; ≥ 60 % decides; record `agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change), on "1 yes, only for repositories already used with AC, explicit refresh for the rest / 2 no automatic start in the first version, explicit refresh only": **2, 16 of 16** — explicit refresh only, so no latency budget is needed for v1. Reason: no hidden process start when a view opens. Dissent: none. Revisit if 0.8 measures AC commands fast enough that a refresh click is the main complaint. |
| E14 | May cleaned origin URLs of customer repositories travel in a Space remote? | [~] **Owner.** Proposal: only to a remote marked private; otherwise the project id only. Council 2026-12-02 is stricter: by default the project id only, the origin map stays local per machine, and an origin travels only on a per-project release to a remote the owner confirms; "marked private" is self-asserted and not a gate. This also means `repos:` (D3, 1.1) does not travel by default, which 1.6 must follow. Owner-only: are customer repository names confidential under client contracts? Panel 2026-12-11 (Opus + Codex): build 1.6 with the local map as default and in-vault travel behind `projects.origins_travel`, off; the owner's answer decides only whether that setting may be turned on. |

## Phase 0 — Decide and measure

No product code.

- [~] **0.1 E1 and E3-E14 answered by the owner.**
      verify: date and wording per row in the Decisions table.
      blocked: owner answers; E5, E6, E12 and E14 still open, E7 and E11 carry
      council answers and E3 and E13 arena answers (2026-12-12), not the owner's (2026-12-09; E1 and E9 answered 2026-12-09).
- [ ] **0.2 Capture demand:** for 14 days count own notes and to-dos, how
      many end up with no place (no repository, no tool), project facts with
      no repository home, items meant for the team, and sessions where Nexus
      lacked project context.
      verify: six numbers in `agents/evidence/space-demand-<date>.md`: notes,
      to-dos, no place, project facts with no repository home, items meant for
      the team, sessions where Nexus lacked project context; the figure that
      closes or orders Phases 1-4 is the one E9 names; with E9 = gap table,
      "no place" = 0 orders the phases and closes nothing; with E9 = count,
      "no place" = 0 closes only the personal-notes part of Phases 1-4.
      E9 answered 2026-12-09: the gap table orders Phases 1-4; this count is a second
      reading for personal notes only and gates nothing.
      blocked: 14 days of the owner's own counting; only the owner can do it.
- [x] **0.2b The first gap table.** From the retro's holes for AC's seven
      target repositories, mark per item: machine source exists, or only a
      person can supply it; and whether it recurs in a second repository.
      verify: one evidence file, three columns per item; counts of person-only
      items and of items shared by two repositories recorded.
      done 2026-12-07 (local evidence `agents/evidence/space/gap-table-0.2b.md`, own
      analysis from the holes list in AC's `road-to-repo-knowledge-generated-not-written.md:112-127`;
      the seven repositories were not opened; redo against AC's fixture once its 1.1
      freezes it): 31 items, 16 person only, 15 with a machine source; 12 recur in a
      second repository, 5 of them person only (cross-repo ownership, where a login or
      token lives, the owner's git workflow rule).
- [ ] **0.2c Does a person-supplied note help?** Five person-only items of one
      repository as a hand-placed path-scoped host rule; the same ten tasks
      with it, without it, and with an equal-size placebo. Before the first
      run (council 2026-12-02, owner 2026-12-03), the evidence file states the
      smallest gain that counts against the placebo (for example 3 of 10 more
      solved at equal cost), how often each task runs per arm (for example
      three times) and the resulting number of runs; the decision then follows
      from that threshold, not from reading the result.
      A fourth arm shows the five items as titles only (the pointer form of AC
      ADR-306), so the gain of titles and of full text are measured apart.
      verify: the threshold and run count are committed before the first run;
      solved tasks and cost per solved task for four arms; a gain below the
      threshold stops 5.3b (titles and full text alike) and leaves Space a
      query store (5.3a).
      blocked: forty or more real agent sessions (paid) on an owner repository, and
      the owner's five person-only items; not run here.
- [ ] **0.2d Does a warning before a command help?** Three person-supplied
      warnings about commands (for example "rebase only, never merge") reach the
      agent as a nudge before the matching shell command, as nothing, or as an
      equal-size placebo; the same threshold rule as 0.2c, fixed before the
      first run. Decides AC's `knowledge.person.ops_nudge` default (ADR-306),
      which stays off until then.
      verify: threshold and run count committed before the first run; wrong
      commands run per arm; below the threshold the nudge stays opt-in.
      blocked: real agent sessions (paid) and three warnings from the owner.
- [ ] **0.3 Where sessions run:** for 14 days, sessions local, on the own
      server, in the cloud; per session away from the own machine, whether the
      profile, a knowledge card or a note was missing.
      verify: numbers in the same file; "missing" = 0 closes Phases 5–6.
      blocked: 14 days of the owner's own sessions on the owner's machines.
- [x] **0.4 Re-run the consumer search** of F4 and record whether any product
      besides AC imports AC's graph or memory modules.
      verify: the command and its hit count in the evidence file.
      done 2026-12-07 (local evidence `agents/evidence/space/consumer-search-0.4.md`, at
      `950756624`): F4's grep over `NX:src`, `NX:gui/src`, `apps/agent-switch/src` and
      `packages/` → 0 lines; widened to both products, `scripts/` and `tests/` → 28
      lines, none an import (ignore rules, one doc table of AC's MCP tool names, test
      fixture paths). No second consumer; F4 holds.
- [x] **0.5 Repeat the storage measurement on macOS:** 8 parallel writers,
      5,000-entry list, plus two simultaneous edits of the same entry under D3.
      verify: 0 lost entries; exactly one edit wins, the other aborts with a
      message; list median recorded.
      done 2026-12-07 (local evidence `agents/evidence/space/storage-0.5/`, `node measure.mjs`,
      separate OS processes, macOS 26.6.2 arm64, Node 26.7.0): shared file lost 1,975 of
      2,000 (re-run `results-rerun-under-load.json`: 1,991), file per entry lost 0; listing
      5,000 entries median 80 ms (re-run under load from parallel lanes: 103 ms), so D3's
      ~17 ms Linux figure does not hold on this machine. This is a scan of small fixture
      files with a simple header parser, not an end-to-end `list` command; the 200 ms
      search-index trigger is judged on the real command once 1.2 exists. Same-entry race, 50 rounds:
      with the hash check exactly one wins and one aborts with exit 3 and a message 50 of
      50; positive control without the re-compare loses a change silently 50 of 50.
- [ ] **0.6 Spikes:** a stdio MCP server with one read and one write tool in
      each host client the owner uses, and `ssh <host> agent-config mcp-server`
      as a stdio server.
      verify: per host: tools visible, median first answer of 10, when the host
      asks before a read and before a write.
      partial 2026-12-07 (local evidence `agents/evidence/space/mcp-spike-0.6/`): a
      zero-dependency stand-in server (`space_list` read-only, `space_add` non-read-only,
      temp-then-rename, refuses ids with path escapes) meets the transport, error and
      capability rules of `docs/contracts/mcp.md`, 6 of 6 `node:test` cases; it would fail
      the page's verb list and tool register, and `tests/contract/mcp-conformance.test.mjs`
      was not run on it. Median first answer of 10 cold spawns without a host 46 ms, a floor
      and not a host number. Found for 4.1:
      the verb `add` is not in mcp.md's verb list (add it with the tool, or use
      `space_propose`), and mcp.md's register has no `space` rows.
      progress 2026-12-16 (per-host half, probe protocol, record `PL:agents/runtime/council/responses/2026-12-16-probe-runs-on-subscription.md` and arena `arena-2026-12-16-probe-runs/`, local): the
      stand-in in Space mode (`space_list` read-only, `space_add` not) loaded for one session
      in each CLI host of the owner's, ten runs each of "call `space_list` once", the read
      allowed for that session only. Tools visible in all three. First answer (host start to
      the server answering), median of 10: Claude Code 2.1.332 2.9 s (2.5–3.8), Codex 0.172.0
      8.2 s (7.2–10.5), Antigravity CLI 1.5.31 7.1 s (5.1–146; two slow runs spent the time in
      the model's own steps, the server was up at 1.4–2.0 s). Asks before a read and before a
      write: Claude Code yes / yes, Antigravity yes / yes, Codex no / no (Codex asks only before
      `destructiveHint: true`) — so `space_add` behind `mcp.agent_write` off stays the control,
      not the host's ask. Evidence `PL:docs/evidence/mcp-host-matrix-2026-12-16.md` § Space
      stand-in; raw runs `PL:agents/evidence/mcp-host-matrix/`, local.
      blocked: the SSH spike (`ssh <host> agent-config mcp-server`) needs the owner's server;
      Cursor.app and Claude Desktop need an entry in the owner's own configuration.
- [x] **0.7 Patterns taken from outside, re-checked** (chat.txt:368-370).
      Adopt: one store per audience (separate shared Git repository beside
      the personal one); Markdown canonical, any index derived and outside
      the vault; a mechanical lint that changes nothing; unused entries
      reported, never deleted by a timer; a trigger on every delivered item
      and a size cap. Adapt: staged autonomy for shared memory (read-only,
      flag-only, people publish; moved from Adopt by the re-check below); the
      LLM-wiki split (person-owned sources, machine-compiled pages) as Space
      entry → AC's generated topic. Reject:
      agents writing shared memory, an LLM-compiled wiki inside Space, a
      vendor server for team knowledge, Obsidian-specific files.
      verify: per pattern the source, version read and licence in the
      evidence file; vendor figures only as quoted; no code copied.
      done 2026-12-07 (local evidence `agents/evidence/space/patterns-0.7.md`; sources
      named only there, per AGENTS.md § External sources): 11 patterns, each with source,
      version read (commit, release or page date; the read date where a page has none),
      and licence as the source states it (licence file where one exists, otherwise "none
      stated" or "proprietary docs"); quotes ≤ 15 words; no code copied. Overall verdict:
      8 hold, 3 hold partly (Adopt 2, 3, 5). One change: staged autonomy is an adapt,
      not an adopt, since its source's third stage lets agents write through pull
      requests, where Space has people publish. Adopt 2 (index outside the vault) and
      Adopt 5 (report, never archive or delete by timer) are stricter than every source
      read. Not verified: one paper's quoted injection figure, one host's team-rules page
      (redirected), and a gist's revision id (API error).
- [x] **0.8 AC baseline:** packed size, install time, cold start of
      `agent-config` and of one hook run, in an empty home with no Space and
      no Nexus, offline after install.
      verify: four numbers in the evidence file; the same run repeats in 4.2.
      done 2026-12-07 (local evidence `agents/evidence/space/ac-baseline-0.8/`, `measure.mjs`
      repeats it for 4.2; AC 20.11.0 packed from a temp copy because
      `prepack` builds into the tree; `apps/agent-config` unchanged): packed 19,699,892 B
      (4,588 files, 76.7 MB unpacked); install median 10.07 s of 3 (fresh home and cache,
      200 packages); `agent-config --version` offline median 185 ms of 11 (first 623 ms);
      one `user_prompt_submit` hook run through `dist/hooks/dispatch.js` median 152 ms of
      11, 941 B on stdout (`AGENT_CONFIG_REPLAY=1`, one empty scratch home for all runs: a
      lower bound, not a normal host hook). "Offline" here means npm offline and a dead
      proxy in the environment; direct sockets were not blocked, so 4.2 repeats this under
      a sandbox that denies the network. Re-run: `node measure.mjs <scratch>` with exactly
      one tarball in `<scratch>/out/`.

## Phase 1 — Space: format and CLI

Requires E1 = yes (owner 2026-12-09) and the 0.2b gap table (E9, owner 2026-12-09;
done 2026-12-07). Project and team work are built unconditionally; 0.2's count is a
second reading for personal notes only and gates nothing here.

- [x] **1.1 Contract file** `apps/agent-space/docs/contracts/space-items.md`
      with D3, both zones and fixtures.
      verify: every fixture is written back byte-identical, also with an
      unknown field; the ssh, scp and https forms of one origin give one value
      and pass AC's `canonicalOrigin` fixture file; a URL with userinfo or a
      token is stored without it; a local path or a 12-hex id in `repos:` is
      refused; an entry with two bindings is refused.
      done 2026-12-09: `apps/agent-space/docs/contracts/space-items.md`; `tests/entry.test.ts` (five fixtures
      incl. unknown fields and CRLF write back byte-identical; an edit changes only its line),
      `tests/origin.test.ts`. AC keeps no `canonicalOrigin` fixture file (its cases are inline),
      so the root test `tests/space-origin-parity.test.mjs` runs Space's and AC's function (via
      `loadAc()`) over one case list, and checks that what `add --repos` stores reads back
      unchanged; userinfo and tokens are stripped, a local path, a 12-hex id or a value with a
      space after decoding is refused, two bindings are refused.
- [x] **1.2 CLI without runtime dependencies:** `add`, `list`, `show`, `edit`,
      `done`, `drop`, all with `--json`; edits per D3.
      verify: the writer test loses 0 entries; the 0.5 same-entry test runs in
      CI and goes red when the hash check is removed; a write to `shared/`
      without the owner flag is refused.
      done 2026-12-09: `tests/writers.test.ts` (8 OS processes, 2,000 adds, 0 lost; the same-entry
      race 50 of 50, red with the hash re-compare removed), `tests/hardening.test.ts` (lock
      owner token, takeover of a stale lock, a paused writer aborts; red with the lock made a
      no-op); `shared/` without `--owner` refused for add, edit, done and drop.
- [x] **1.3 Register the product:** one entry in `scripts/products.mjs`
      (`kind: cli`, tag prefix `space-v`).
      verify: `check-boundaries`, `check-identity` and `test-isolated` pick it
      up; a planted import from `apps/agent-space` into `apps/agent-nexus`
      fails the boundary check.
      done 2026-12-09: `scripts/products.mjs` entry (`notReleased` until E6, refused by
      `release-target` and `release-gate`, `tests/release-scripts.test.mjs`); `check-boundaries`,
      `check-identity`, `test-isolated` (sets `EVENT4U_SPACE_HOME`) and the CI job `space` pick
      it up; `tests/boundaries.test.mjs` "… from Space into Nexus is refused" (three forms).
- [x] **1.4 No service, no port, no write outside the Space folder.**
      verify: a test with the network blocked passes every CLI command; a path
      with `..` or a symlink out of the folder is refused.
      done 2026-12-09: `tests/confinement.test.ts` runs every command under a preload that makes
      net, dns, tls, http and https throw (0 attempts); `..` ids and a symlinked zone, vault,
      `vaults/` or `vault.json` are refused (`tests/hardening.test.ts`).
- [x] **1.5 Vaults.** `agent-space vault add|list`; one repository per vault
      (D4, D7).
      verify: an entry created in one vault and deleted again is in no Git
      object of another vault (`git cat-file --batch-all-objects`); the Space
      home has no `.git`; a copy between vaults outside 7.2 is refused; `stat`
      shows 0700/0600 on Linux and macOS.
      done 2026-12-09: `tests/vaults.test.ts` (no object of vault A in vault B, no `.git` in the
      home, `copy` refused, 0700/0600 on darwin and linux, the win32 branch asserted as skipped);
      `git init` takes no branch, template or setting from the person's git config, and a
      restored home with 0755 folders is tightened on the next write (`tests/hardening.test.ts`).
- [ ] **1.6 Projects that travel and the active project.** `agent-space
      project add|list|show|use`, `project of --origin <url> --json`, and
      `--project` on `add`/`list` (D3, D10, D13); a repository maps to a
      project by origin; ambiguous → the owner picks, never a union.
      verify: two machines with different checkout paths get the same entry
      id, and an entry made on one machine lists under the same project after
      5.1 on the second; an origin in two projects without a choice gives
      `active: none`; the choice changes nothing in `git status` of the
      checkout.
      panel (2026-12-11, one Opus agent + Codex, the council's seats unavailable; prompt and
      answers in `agents/runtime/council/`, local): asked "Keep project origins in a local map
      by default, with in-vault travel behind a setting that ships off?" Both: yes (option 1),
      the strictest reading of the council's 2026-12-02 default, so it takes nothing from E14;
      the second-machine half waits for 5.1. Codex added: `repos:` already committed to a vault
      stays in its Git history, so moving it out is not enough before a sync.
      progress (2026-12-11): the local half is built. `agent-space project add|list|show|use|of|
      forget|localize` (all `--json`); origins in `<home>/projects.json`, outside every vault;
      `repos:` goes into the entry only with `projects.origins_travel` on (ships off); doctor's
      `repos-in-vault` names the history and `project localize` as the way out.
      `tests/projects.test.ts`: two homes and checkout paths give one id and one active
      project; an origin in two projects gives `active: "none"` until `use`; the choice leaves
      `git status --porcelain --ignored` unchanged; with the setting off no vault file and no
      Git object holds the origin (positive control with it on). After a Codex review: a new
      entry is created exclusively (a second writer of one id is refused), a project id taken
      in another vault, `none` and Windows device names are refused, the map is checked before
      the entry is written, and doctor warns about a Space home inside a Git work tree
      (`home-in-worktree`).
      blocked: the verify's "an entry made on one machine lists under the same project after
      5.1 on the second" needs 5.1 (sync, not built); E14's owner part (are customer repository
      names confidential under client contracts?) decides only whether the setting may be
      turned on (2026-12-11).
- [x] **1.7 The guard on every write** (D9).
      verify: Space's test reads the fixture file AC's detector test reads; a
      planted token is in no vault file and no Git object, with a positive
      control that the test would have found it; guard removed or throwing →
      write refused; the MCP catalog has no override parameter.
      done 2026-12-09: `tests/guard.test.ts` reads the shared corpus `tests/fixtures/secrets/`
      (the file set AC's detector parity test reads); every `found` fixture is refused with exit 4
      and is in no vault file and no git object, with positive controls for both scans; a missing
      or throwing guard refuses; `--false-positive <line>` lets only that line through, never a
      missing guard; `vault.json` passes the guard too. No MCP catalog exists yet: its
      no-override clause moves into 4.1's verify.
- [x] **1.8 `agent-space doctor`**, mechanical, writes nothing: unparsable
      header, missing link target, project without `repos:`, knowledge entry
      without `paths:`, entry past `review_after`, two entries with one
      `answers` value, a file mode wider than D4.
      verify: one fixture per check; no file changes; 5,000 entries within
      the 0.5 limit.
      done 2026-12-09: `tests/doctor.test.ts`, one fixture per check plus `invalid-entry` and
      `invalid-vault`; every file hashed before and after (unchanged); 5,000 entries in about
      0.3-0.5 s on this machine.
- [x] **1.9 A start that asks before it files** (round `-h`): `agent-space init
      --interview` prints the questions an agent asks before it proposes zones and an
      index file for a new Space (who, what work, which projects), and writes nothing
      until the person confirms the proposal; the index file is the first thing an agent
      reads, so it does not search the whole Space.
      verify: a fixture interview yields the proposed tree and index as text; nothing is
      written before the confirmation; `doctor` (1.8) passes on the result.
      done 2026-12-09: `tests/interview.test.ts` (questions only, then a proposal from an answers
      file, nothing written before `--confirm`; `doctor` passes after it; a second confirm adds no
      duplicate). The index file sits at the home root, outside every vault.

## Phase 2 — Handoff that keeps the original

- [x] **2.1 `agent-space hand <id> --repo <path> --as note|knowledge|todo`**
      writes a copy to `<repo>/agents/tmp/` with a handoff id, the intent and
      a receipt (D6); refuses a target that is not ignored or that is tracked.
      The intent tells AC's inbox flow what the copy should become; a page
      only reaches the team through AC's existing human-gated processing and
      Git, never by Space.
      verify: the same command twice → one copy, one receipt; a target without
      an ignore entry → exit ≠ 0, no file; an entry with a guard hit or a
      `taint` mark is shown with it in the preview; a hit refuses the hand.
      done 2026-12-10: `apps/agent-space/src/hand.ts`; without `--confirm` a preview that writes
      nothing; the receipt lives in `<home>/handoffs/<id>.json` (this machine, outside every
      vault, with `entry_hash` and `copy_hash` per the E3 council) and the entry's `handed:`
      holds ids only; `hand --undo` is the way out (removes an unchanged copy, the id and the
      receipt). `tests/hand.test.ts` (twice → one copy, one receipt; not ignored, tracked, an
      existing file, a symlinked `agents/` or `agents/tmp/`, a subfolder or no work tree →
      refused, no file; a planted token masked in the preview and refused with exit 4, with a
      positive control, also when it sits only in a header field the copy leaves out; taint
      and binding shown), `tests/confinement.test.ts` (network blocked; the copy is the one
      write outside the home, undone by `--undo`); store rows `space-handoffs`, `space-hand-copy`.
- [x] **2.2 Filters and the way back:** `list --unhanded`, `--handed-to`, and
      `list --json` reports whether the copy is still there, consumed
      (`tmp.old/`) or gone.
      verify: three fixtures, three states.
      done 2026-12-10: `tests/hand.test.ts` "list reports each handoff present, consumed, gone or
      elsewhere; --unhanded and --handed-to filter" (a fourth state, `elsewhere`, for a handed
      id with no receipt on this machine).

## Phase 3 — Nexus as the one surface

- [x] **3.1 Page "Space"** as a ninth page id with tabs Notes | To-dos |
      Handed | Shared, built from the existing page parts; every visible text
      through `t()` in every language (F13).
      verify: component test; i18n lint green with no new `lint-pending`
      entry; design-canvas comparison with Library and Accounts.
      partial 2026-12-10: page id `space` (`gui/src/v3/space.tsx`, `frame.tsx`, `window.tsx`)
      with the four tabs from the page parts; every text in `i18n/{en,de}/space.ts`;
      `gui/src/v3/space.test.tsx` (four tabs from fixture JSON), i18n lint green with
      `lint-pending.ts` still empty, readability floor green.
      done 2026-12-11: the comparison, rendered headless at the window's size (darcula) with
      `gui/scripts/screenshots/v3-render.mjs` (`V3_SPACE=1` fills a Space home in the seeded temp
      home through the real `agent-space`; `V3_LOCALE=de-DE`): Space, Library and Accounts in en
      and de, all six frames clean (no scroll, clip, overflow, overlap or wrapped control), made-up data
      only — `PL:docs/evidence/space-page-2026-12-11/`. Space shares the pages' title, tab
      control, bordered body and width; four differences named there are left as they are
      (count separator `·`, Refresh vs the add action top right, accent outline on New entry,
      no column header). Fresh: `space.test.tsx` 28, `i18n/lint.test.ts` 2 with
      `lint-pending.ts` empty, `readability-floor.test.ts` 2.
- [x] **3.2 Nexus stores none of it; absence shows an install card.** All data
      comes from `agent-space … --json`.
      verify: store schema unchanged (no new column); with no `agent-space` on
      PATH the page shows the card and nothing else fails.
      done 2026-12-10: `agent-nexus space <sub> --json` (`src/space.ts`, `src/commands/space.ts`)
      runs `agent-space … --json` fresh per call (no shell, 10 s, output cap, body on stdin);
      `tests/space-cli.test.ts` (no Space table or column, no file write, exit 5 with the
      install line when absent, timeout / failed / not-json / contract → "not available");
      cli-snapshot `space-status--json`; `gui/src/v3/space.test.tsx` (install card and no other
      call; one neutral row per not-available reason); Nexus' store manifest unchanged.
- [x] **3.3 Quick capture, "File in Space", "Give to session", "Give to
      repo":** a preview of the text before every handoff; "Give to session"
      fills the input field, the owner sends.
      verify: one CLI call per action; cancel makes none; Nexus sends nothing
      by itself; the preview shows `taint` and the binding.
      done 2026-12-10: `gui/src/v3/space.tsx`, `space-file-button.tsx`, `adapter/space.tsx`;
      "File in Space" on a chat message adds a note with `--taint session` (D11); "Give to
      session" sits behind the setting "Give Space entries to a session" (Settings › General,
      ships off) and only fills the chosen chat's composer; "Give to repo" previews with
      `space hand` and writes only on Confirm. The body reaches the CLI on stdin through the
      new Tauri command `cli_end_input` (main window only). Tests: `v3/space.test.tsx`,
      `v3/space-wiring.test.tsx`, `ipc-space.test.ts`, `space-bridge.test.ts`,
      `cli-allowlist.test.ts` + 25 allowlist cases (cargo), `useBridge.test.tsx`,
      `settings-store.test.ts`, `ipc-debug-log.test.ts` (no entry text in the log).
- [x] **3.4 Owner questions in "Needs you"** (E4): Nexus reads `## Open` of
      `agents/owner-questions.md` in known repositories; a click opens the
      file at the question; Nexus answers nothing.
      verify: fixture repository with two open questions → two entries;
      without the file → none.
      done: `agent-nexus needs questions [--json]` and `needs question-open` (CLI read,
      confined and capped, heading re-resolved at click, editor by argv); the window's
      Needs-you tab shows a separate counted section after the approvals, no tray, pet,
      badge or notification. Tests: tests/owner-questions.test.ts,
      tests/needs-questions-cli.test.ts (canary), cli-snapshot `needs-questions--json`,
      gui/src/v3/owner-questions.test.tsx, owner-questions-window.test.tsx (canary),
      adapter/useFeeds.test.ts, ipc-v3.test.ts, cli-allowlist, older-cli (2026-12-09).
- [ ] **3.5 "Known here": known, missing, held** in a session's Summary
      window, for the session's working folder: AC's generated topics and
      graph freshness (from AC's existing `--json` commands, e.g.
      `code-graph detect --format json`), AC's `gap:` lines for this
      repository, Space entries of the active project (D10); "Answer this gap"
      opens capture with project, topic and `answers` preset. A missing
      product shows its install line. Read through commands on an explicit
      refresh by the person (E13: no automatic start, arena 2026-12-12), never
      in the background and never stored; every text through `t()`.
      verify: four fixtures (neither, AC only, Space only, both); store schema
      unchanged; stubs that sleep 10 s, exit 1 or print an unknown contract
      give "not available" within the budget; a planted `fs` read of an AC or
      vault path in `NX:src` fails a test.
      blocked: AC has no
      `gap:` JSON output yet (its knowledge generator is the AC handover). `code-graph map`'s
      provenance carries a `gap` text (`AC:src/scripts/code_graph/map_knowledge.ts:203`), but it names
      missing provenance sources, not repository-knowledge gaps, and has no stable key per gap (the
      handover below asks for one), so it cannot feed "Answer this gap" (rescreen 2026-12-12). E13 is decided (arena 2026-12-12: no automatic start, explicit
      refresh only), so the AC part builds as a refresh button once the `gap:` output exists.
      The Space part no longer waits on E14 (rescreen 2026-12-12): 1.6's active project is built
      locally (`agent-space project of|use`, `PL:apps/agent-space/src/projects.ts`); E14 gates only
      `projects.origins_travel`. It is not built alone, since the step closes only with the AC part.
- [ ] **3.6 Delivered here:** the Space ids a session received, with vault
      and binding, and "no active project" where D10 applies.
      verify: component test with none, project, product and team; no entry
      text stored.
      blocked: delivery per D10 is AC's 5.3a (handed to AC); with no delivery there are no
      received ids to show (2026-12-10). 1.6's active project is built locally, so E14 no longer
      blocks this step (rescreen 2026-12-12).

## Phase 4 — Agents note things for the owner

Requires E3 answered and 0.6 read. E3 carries the council's default of 2026-12-10
(handed entries only, as handed); 0.6's partial findings are read (the `add` verb is in
`docs/contracts/mcp.md` since, the register gets `space` rows with 4.1).

- [x] **4.1 `agent-space mcp serve`:** `space_add` into `items/` (marked
      non-read-only, `by: agent` plus session reference); reads only what was
      handed; no delete, no handoff, no access to `shared/`.
      verify: contract test; a write to `shared/` fails; a delete call does not
      exist in the catalog; `space_add` passes the guard (D9) and sets `taint`
      when the session read mail, chat or untrusted text; a planted token in
      an agent note is refused and the agent is told once, without the value.
      The MCP catalog has no parameter that overrides a guard hit (carried from 1.7).
      done 2026-12-10: `apps/agent-space/src/mcp.ts`, `src/settings.ts`. `space_list`/`space_read`
      (tier 0) serve only `items/` entries handed to the server's repository, as handed (E3
      council default); `space_add` (tier 1) is served only while `agent-space settings set
      mcp.agent_write on` (ships off, read on every request), writes a note or to-do into
      `items/` of the default vault with `by: agent`, an optional `session` and `taint: agent`
      on every agent note (the server cannot know what the session read, so it marks all).
      `tests/mcp.test.ts` (12: catalog without delete or override parameter; two repositories;
      changed since hand; `shared/` never served; outside a work tree nothing; the setting on
      and off without a restart; extra arguments, `shared/` and another vault refused; a
      planted token refused by rule and line, never the value, with a positive control; a
      whole session with the network blocked); `tests/contract/mcp-conformance.test.mjs` audits
      `agent-space` with the setting off and on; `docs/contracts/mcp.md` § Agent Space and its
      register rows; store row `space-settings`.
- [ ] **4.2 AC side:** a contract file and an absence rule in AC ("Space not
      installed → no tool, no error"), after F9's link pattern. Lands in the AC
      repository until AC's 6.2, here after.
      verify: AC's test suite runs green with and without `agent-space` on
      PATH, and with a stub that sleeps 10 s, exits non-zero, prints non-JSON,
      speaks another contract number, or is removed after the first call; no
      hook path probes Space uncached, and a hung `agent-space` costs AC at
      most a fixed budget (number set from 0.8); AC's graph and memory output
      is byte-identical with Space absent, present and failing; the 0.8
      baseline run repeats here.
      blocked: AC-side: lands in AC's repository until AC's cutover 6.2; `apps/agent-config/` is not edited from here (2026-12-10).

## Phase 5 — Space travels

Requires 0.3 showing need.

- [ ] **5.1 `agent-space sync`** per D7 and E7.
      verify: without a remote nothing happens; a run without the command makes
      no network access (blocked-network test); two machines editing different
      entries → both changes present; the same line → a visible Git conflict,
      nothing silently overwritten; sync runs per vault; the default personal
      vault has no remote and `sync` on it does nothing; an incoming commit
      with a symlink, a submodule, a non-Markdown file, a file above the size
      cap or a guard hit is refused; no hook from the remote runs.
      blocked: Phase 5 requires 0.3 showing need (14 days of the owner's own sessions), and E14 decides what travels (2026-12-10).
- [ ] **5.2 Release from AC:** an AC command copies a `public` knowledge card or
      a profile excerpt into `shared/` through AC's existing redaction. AC-side
      decision and roadmap, handed to AC.
      verify: a card above `public` is refused; AC's test "nothing in the
      user-global layer leaves the machine" stays green for register, index
      and lineage (F7).
      blocked: AC-side decision and roadmap (Handovers); `apps/agent-config/` is not edited from here (2026-12-10).
- [ ] **5.3a AC reads released entries by query** (E2 answered yes,
      2026-12-02; split from 5.3 by council 2026-12-02, owner 2026-12-03):
      only `shared/` and team vaults, filtered by D10, every entry through
      AC's guard on read because a vault can be edited outside the CLI. No
      precondition beyond released entries existing; does not wait for E8.
      AC-side; handed to AC (Handovers).
      verify: fixture with a private entry, project A, project B, product P
      listing A and a team entry: a query in A returns A, P and team, never B
      or the private one, and neither id is in a log; an entry with a planted
      token is dropped and listed by id; without Space AC's output is
      byte-identical.
      blocked: AC-side (Handovers); `apps/agent-config/` is not edited from here (2026-12-10).
- [ ] **5.3b Generator layer for released entries**, gated: starts only when
      0.2c clears its pre-set threshold (E8 answered yes, owner 2026-12-03);
      otherwise ticked as "not built" with the failed condition named. Renders
      the confirmed entries of 5.3a's filtered set into `<topic>.local.md`, never
      committed, within the per-topic cap, as titles or full text by 0.2c's
      result, with origin and AC ADR-306's staleness and dispute rules.
      AC-side; handed to AC (Handovers).
      verify: the gate's two conditions cited with their evidence; the
      fixture of 5.3a gives the same set in the rendered file; the file is
      ignored by Git and within the cap.
      blocked: AC-side and gated on 0.2c (paid sessions on an owner repository) (2026-12-10).
- [ ] **5.4 Sync state in Nexus:** current, ahead, behind; the Shared tab.
      verify: component test with the three states.
      blocked: needs 5.1, which waits for 0.3 (2026-12-10).

## Phase 6 — Read-only remote path over SSH

Requires 0.6 showing the SSH spike works and 0.3 showing need.

- [ ] **6.1 Host list in Nexus** beside `remote.json`: names from the user's
      SSH config, never addresses or keys; a guide for the restricted key (D8).
      verify: an entry with an address or key is refused; with the restricted
      key no other command starts (test against a local `sshd` in CI, or a
      documented manual run).
      blocked: Phase 6 needs 0.3 showing sessions away from the own machine and the owner's server (2026-12-10).
- [ ] **6.2 Query, origin, display:** `agent-nexus knowledge ask <host> …`
      runs the fixed command; every answer carries host, commit and evidence;
      nothing is stored in Nexus.
      verify: an answer without origin fields is rejected; host offline → a
      clear "unreachable" state, the local session goes on.
      blocked: needs 6.1 and the owner's server (2026-12-10).

## Phase 7 — Team vault

Requires E12 = yes, one named pilot team, and 0.2b showing items shared by two
repositories.

- [ ] **7.1 Clone and pull, read-only:** `agent-space vault add <name>
      --remote <url> --team`, `agent-space pull <name>` shows added, changed
      and removed entries and waits.
      verify: declined leaves the old commit; the 5.1 incoming-commit checks
      hold; an incoming entry with a guard hit is quarantined (shown with its
      committer, not delivered).
      blocked: E12 (owner: pilot team, host, plan, cost) is open (2026-12-10).
      panel (2026-12-11, one Opus agent + Codex; prompt and answers in
      `agents/runtime/council/`, local): asked for 7.1-7.3 "Build read-only team-vault
      pull/publish/flag now behind a setting that ships off, before the pilot team is chosen?"
      Both: no (option 2), Phase 7 waits for its recorded condition, verbatim "Requires E12 =
      yes, one named pilot team, and 0.2b showing items shared by two repositories". 0.2b is
      met (12 of 31 items recur); E12 and the pilot team are not. Also: 7.1's verify needs
      5.1's incoming-commit checks (not built), and the host and plan shape 7.2's publish path.
- [ ] **7.2 People publish:** `agent-space publish <id> --to <name>` puts one
      released entry on a new branch; push and pull request stay the member's.
      verify: twice gives one entry; an `items/` entry or an entry bound to a
      project the vault does not hold is refused; the guard runs; the call is
      not in the MCP catalog.
      blocked: needs 7.1 and E12 (2026-12-10).
      panel (2026-12-11): see 7.1; waits.
- [ ] **7.3 Agents only flag; members mute.** A flag lands in the member's own
      `items/`; `agent-space mute <id>` keeps a team entry out of that member's
      delivery.
      verify: a flag changes no file in the team vault.
      blocked: needs 7.1 and E12 (2026-12-10).
      panel (2026-12-11): see 7.1; waits.
- [ ] **7.4 Pilot guide and leak runbook:** private remote, protected main,
      second-member review, the host's push protection where the plan has it,
      D12 in plain words; a credential in a vault is rotated first, every
      clone counts as exposed.
      verify: two users on a local Git server: no access, no clone; a direct
      push to main refused; the runbook exercised once with a test token.
      blocked: needs E12's host and pilot team (2026-12-10).
- [ ] **7.5 Measure 30 days:** gaps closed for a second member, entries
      delivered in another member's session, entries corrected or retired.
      verify: three numbers per member; "delivered" = 0 stops route work.
      blocked: needs a running pilot (7.1-7.4) for 30 days (2026-12-10).

## Acceptance criteria

- Nexus is the only GUI for Space; no further window or app exists
  (chat.txt:2089).
- Combinations, each tested in CI with isolated homes: AC alone; Nexus alone;
  Space alone; AC + Nexus; Space + Nexus; Space + AC; all three; Switch bridge
  beside each. AC alone and AC + Nexus behave as before Space existed ("AC auch
  ohne Nexus so gut läuft wie möglich … einzeln installieren können",
  chat-b.md:9; "Mit jedem einzeln oder mit beidem zusammen", chat.txt:2089).
- AC's install is unchanged by Space: no new dependency, peer, prompt, install
  step, daemon or key in `@event4u/agent-config`; packed size and cold start
  measured before Phase 1 (0.8) and again after 4.2, regression ≤ 5 % unless
  the owner accepts more ("so einfach installierbar ist wie möglich … keinen
  großen Unterschied zu jetzt", chat-b.md:9).
- Nexus with both AC and Space shows more than with either alone (3.5); with
  one missing it shows an install line and nothing fails ("Nexus ist besser
  wenn man beides hat", chat-b.md:189).
- Knowledge the owner released is available on the own server, both by sync
  (5.1) and by read-only query (6.2), and stays usable locally offline
  (chat.txt:1149).
- Nexus remains the command centre and stores no Space text (chat.txt:7;
  `NX:src/store/store.ts:14-16`).
- Every Nexus text of Phases 3–6 is in every language (F13).
- No listener, no automatic loading of `items/`, no agent write to `shared/`
  or to a repository's `agents/tmp/`.
- A planted credential reaches no Space file, no Git object of any vault, no
  generated file and no Nexus view, each test with a positive control (1.7,
  4.1, 5.1, 5.3a) (chat.txt:1077).
- A session in project A receives no entry bound to project B, no private
  entry and no entry of a vault this user has not installed (D10, 5.3a)
  (chat.txt:1077: "strikte Trennungen").
- Private, project, product and team knowledge each have one home and one
  binding; no header field decides who may read (D2-D4).
- Nothing taken from one person's sessions, mail or chat leaves that person's
  `items/` without their release (D11).
- The four limits of D12 are in the contract and in every guide.

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| Graph, index or retrieval into Space | a second consumer with a merged import (0.4) **and** a graph benchmark run that puts the graph arm ahead (AC) |
| Context packs, context resolver, context inspector in Nexus | Phase 6 runs and a measured bottleneck |
| Space window of its own | a named user without Nexus |
| Search index in Space | list median above 200 ms on the owner's machine; then an existing local Markdown search tool first |
| Block editor, SQLite, CRDT, a hosted team service, roles or per-entry rights | a requirement the file format demonstrably cannot carry; AC stub `road-to-team-context` conditions |
| 16-reader load test of the remote path | Phase 6 in use and 0.3 shows several remote sessions at once |
| IDE plugin contract fixture | E5 = yes |
| Encryption of a vault at rest | a named threat that disk encryption and separate OS accounts do not cover and that is not an agent in the owner's account |
| One detector package for every product | the harness package exists; until then one fixture corpus, several callers |
| Agents opening pull requests on a team vault | 7.5 shows delivery and flags people turned into entries |
| Feeding AC's memory lookup or `ask` | AC serves its own knowledge there first and re-measures F19 |
| A read-only morning briefing in Nexus over mail, calendar and open sessions (round `-h`) | the owner asks for it; mail text stays under D11 (the person's own `items/`, tainted) |

## Kill register

| Killed | Reason |
|---|---|
| Space as knowledge infrastructure with 14 modules and install profiles (ChatGPT, chat.txt:2623ff.) | no second consumer (F4); doubles AC's machinery, since "each alone" forces a fallback in AC |
| Extracting AC's graph or memory into Space or `packages/` | F4, F5 |
| `portable/` in AC's user root and a change to ADR-299 | replaced by `shared/` in Space (D2) |
| Notes in the Nexus store | `NX:src/store/store.ts:14-16` |
| "agent-config into the monorepo" as a phase here | done by `road-to-agent-config-in-the-platform.md` (F1) |
| Platform foundation first (plugin system, SDK, event bus, identity) | no consumer before the first slice |
| One Git repository for the whole Space home; `scope:` as privacy | F16 |
| Audience or privacy class as a header field | F16; AC's own "storage location is the sharing policy" |
| Space as a place for credentials, a secret zone or a password manager | D9; chat.txt:1077 |
| An override that lets an agent store a detected credential | D9 |
| Entries of every project of a repository in one session | F18, D10 |
| Space text in memory lookup or `ask`; citation checks as freshness | F19; AC measured a dead citation as no evidence of a false claim (`AC:src/scripts/memory_eviction.ts:22-26`) |
| A knowledge compiler or LLM-written wiki inside Space without per-entry confirmation (a handed note may become a confirmed repository card through AC intake, ADR-306) | F20 |

## Handovers

| To | What |
|---|---|
| `road-to-one-platform-repo.md` | O5 row and "Not in this roadmap" point to E1 here (the "No Agent Memory" line was rewritten, `PL:agents/roadmaps/road-to-one-platform-repo.md:420-423`) |
| `road-to-agent-config-in-the-platform.md` | pin council `responses/` and `live/` (F11) |
| AC roadmaps (AC repository until 6.2) | 4.2, 5.2, 5.3a, 5.3b; the `_lib` import ratchet and characterisation tests; the graph benchmark gate (`road-to-honest-graph-freshness`) |
| `road-to-privacy-that-holds-in-every-product.md` | the store registry, the shared fixture corpus and the A/B isolation tests every product meets; Space's D9-D12 are its first consumer |
| `road-to-paid-that-takes-nothing-back.md` | line 47 still calls Agent Memory dead; rewrite to the E2 answer |
| `road-to-one-harness-under-every-product.md` | the detector and its fixture corpus as a harness part; Phase 8: mail and chat text is session-derived and local (D11, F21) |
| AC `road-to-repo-knowledge-generated-not-written` (AC repository until 6.2) | a stable key per `gap:` line in its JSON output (0.2b, 3.5); the Space layer (5.3b, if 0.2c clears; E8 answered yes 2026-12-03); person-knowledge intake and delivery per AC ADR-306 (its Phase 7, the ops-nudge default from 0.2d); session-derived text local only as the answer to its consent blocker |
| AC `stubs/road-to-team-context.md` | E12 as the decision its fourth condition asks for |

> **Arrivals:** 1 — `inbox-2026-12-d/m7` (2026-12-04): voice "remember this"
> writes only through Space's write path, else offers copy (Nexus Voice H6);
> `agent-space mcp serve` follows `docs/contracts/mcp.md` from
> `road-to-one-session-behind-every-door.md` Phase 6.

## Risk register

| Risk | Effect | Guard |
|---|---|---|
| "Memory" grows into a machine through the back door | AC's memory duplicated in Space | Deferred triggers; kill register |
| Private notes travel unintended | leak | vaults per audience (D4, D7); default personal vault without remote; publish copies one released entry; D12 stated |
| A poisoned shared card steers agents | lasting misdirection | only the owner writes `shared/`; AC redaction; origin "Space" visible |
| A third product for one maintainer | everything slows down | CLI and npm only; Phases 1–6 hang on measured demand (0.2, 0.3) |
| Git conflicts put the owner off syncing | sync avoided | one file per entry; 5.1 tests the conflict case |
| The restricted SSH key is mistaken for a sandbox | an agent runs more than intended | `NX:src/remote.ts:9-11` says it is not one; fixed command, own identity, 6.1 test |
| AC-side steps edited from here before AC's 6.2 | overwritten by the next catch-up | Non-goals; 4.2/5.2 land in the AC repository until 6.2 |
| A credential is written into a vault | leak that cannot be recalled once pushed | D9 guard on every write and pull; values never stored where a name and place suffice; rotation runbook (7.4) |
| A reader thinks `items/` is secret | false safety | F17 and D12 in contract and guide |
| The guard refuses honest notes | people stop writing | per-line false-positive mark by a person; hits named, never silent |
| Space's and AC's guards drift apart | one passes what the other stops | one fixture file read by both tests (1.7); harness handover |
| A colleague's or attacker's team entry steers agents | poisoning | agents only flag (7.3); host review; diff before accept; quarantine on a hit |
