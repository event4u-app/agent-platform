---
complexity: standard
status: open
tree_pin: 8622ca552
---

# Roadmap: a balance rule measured on its own ledger

> **Source:** carried out of `later/road-to-host-signals-followups.md` § Scheduler on
> 2026-12-08. Its resume condition — the pick ledger holds 4 weeks of starts — is met:
> `~/.agent-switch/picks.jsonl` starts 2026-11-01 (37 days, 502 lines). The other steps of
> that roadmap stay parked there behind their own conditions.

## Goal

`src/balance.ts` decides which account a start uses. `src/picks.ts` says no constant there
changes without a replay against the ledger. This roadmap builds that replay as a tool,
runs it once on the real ledger, and changes the rule only when the numbers show a gain.

## Phase 1: replay, measure, decide

- [x] **A replay over the pick ledger.** A pure function over ledger entries plus each
      profile's `usage-history.json` samples: rebuild every balanced pick (no folder rule)
      from the history at that moment, re-decide it under the current rule and each
      candidate — a near-equal band at 0.8× the best with an earliest-5h-reset tie-break,
      20 % hysteresis, a per-account reserve the automatic pick never spends, and a
      30-minute pressure term — and report per rule: agreement with the real pick, limit
      hits after the pick, rest of the chosen account at its next weekly reset, and
      flapping. Profiles appear in the report only as `provider#n`. Tests use synthetic
      fixtures only.
      _done:_ `src/pick-replay.ts` (`replayPicks`, `anonymiseReport`), front
      `scripts/measure-pick-replay.mjs` (both flags required, never defaults to the real
      state, no path in its errors); `tests/pick-replay.test.ts` 28 tests. Codex review
      findings (fallbacks parsed as decisions, roster drift, reset inference, global limit,
      rest on the wrong window, provider strings as keys) each fixed against a red test.
- [x] **Run it once on the real ledger.** On a copy of `~/.agent-switch/picks.jsonl` and
      the profiles' histories, read-only; aggregate numbers into a git-ignored evidence
      note under `agents/evidence/`, no session ids, paths or account names.
      _done:_ `agents/evidence/pick-ledger-replay-2026-12.md` — 502 entries, 373 balanced
      decisions, 298 scored (histories start 2026-11-07).
- [x] **Decide the rule.** Adopt a candidate only with a measured gain, test-first, named
      as a behaviour change; otherwise record "measured, no change" with the numbers and
      keep ±5 % (`LEVEL_TOLERANCE`).
      _done: reserve adopted._ Over 298 decisions: current 11 limit hits / 51.4 % rest
      at the weekly reset / 4 flaps; reserve 10 % 8 / 51.6 % / 4 (fewer hits at 5–20 %
      and in both halves of the ledger); band80 30 / 44.0 % / 5; hysteresis20 11 / 47.2 % /
      2; pressure30 15 / 49.4 % / 96. `RESERVE_PCT` and `inReserve` in `src/balance.ts`,
      applied in the plain balanced pick (`balanceAll` → `pickBalanced`,
      `src/dir-resolve.ts`) as a preference: when every account is under 10 % the rule
      decides as before; pools and the guard reroute are unchanged (not measured).
      `tests/balance.test.ts` 7 reserve tests. `LEVEL_TOLERANCE` stays ±5 %.
