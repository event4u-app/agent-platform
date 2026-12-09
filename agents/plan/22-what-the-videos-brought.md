# 22 — What 37 short videos brought

> Round `inbox-2026-12-h` (2026-12-06): 38 short German social videos the owner saved between
> 2026-11-05 and 2026-12-06 (one duplicate → 37 sources, ~38 min). Verified at
> `main@5aa7015fc`. Most of the yield is agent-config's; the platform takes six small steps on
> existing roadmaps and no new roadmap. Creators and accounts are not named anywhere tracked;
> a few borrowed ideas are described without their source name (AC's source-confidentiality
> denylist).

![From 37 videos to steps](assets/video-round-yield.svg)

## 1. What the owner asked

> "gehe bei den videos wirklich in die tiefe, suche die repos, suche ähnliche repos, <!-- md-language-check: ignore -->
> beiträge, posts, tutorials, etc." — "einiges davon betrifft z.b. nur ac oder zum großen <!-- md-language-check: ignore -->
> teil" <!-- md-language-check: ignore -->

| Want | Done |
|---|---|
| use our own video command | `analyze:post` → `agent-config media:bundle` per file: frames, contact sheets, metadata |
| really deep | local German transcripts for all 37 (Whisper large-v3-turbo, owner-approved download); every contact sheet read; five research readers (251 tool calls across web, GitHub and our own tree) |
| find the repos, similar repos, posts, tutorials | each tool pinned to its canonical repository or vendor doc, stars and licence checked, 2–4 alternatives and 1–3 write-ups each (reports under `agents/runtime/analysis/inbox-2026-12-h/research/`, gitignored) |
| new roadmaps, adapt the old | six platform roadmaps extended; AC: five existing roadmaps extended and one new (§ 5) |
| some of it is AC only | yes — of the 24 items taken (23 adapt, 1 adopt), 18 land in agent-config and 6 in the platform |

## 2. How the round ran

```mermaid
flowchart LR
  V[38 mp4<br/>v31 = v30] --> B[media:bundle<br/>frames · sheets · metadata]
  B --> T{speech?}
  T -- "bundle: rung 3 only<br/>(no model, and no -l)" --> ASR[whisper-cli -l de<br/>large-v3-turbo, local]
  ASR --> R[37 transcripts<br/>~7,000 words]
  B --> S[74 contact sheets]
  R & S --> L1[A skills · setups · memory]
  R & S --> L2[B tokens · tool calling · MCP]
  R & S --> L3[C design · perf · legal]
  R & S --> L4[D security]
  R & S --> L5[E video · browser · agent GUIs]
  L1 & L2 & L3 & L4 & L5 --> W[web + repo research<br/>claims checked · our tree compared]
  W --> V2[42 items: adapt 23 · adopt 1 · have 6 · reject 12]
```

A defect surfaced on the way: `media_bundle` calls `whisper-cli` without `-l`, and its default
language is English, so a German video would have been transcribed as English. It is AC step 1
in § 5.

## 3. What the videos claimed, and what held

| Claim in a video | Verdict | Source of the verdict |
|---|---|---|
| "MCP is dead" (code mode, programmatic tool calling) | **refuted** — both vendors keep MCP; token savings are real (−24 % input with programmatic calling) | vendor posts |
| `/advisor` means you never hit the limit, free | **refuted** — advisor tokens bill against the plan; the routing itself is real | Claude Code docs |
| a fallback router gives "almost unlimited" use | **refuted** (~111 M free tokens/month) and a Nexus non-goal | project docs; `NX:NON-GOALS.md` |
| an anti-copy decoy makes copying agents burn ~1,300× tokens | **refuted** — its own numbers: 1.2–3.6×, with a size and start-up cost for users | project benchmark |
| a security plugin found 500+ vulnerabilities | **conflated** — the 500+ came from an earlier red-team run, not the plugin | vendor post |
| a bug-hunting pack of 85 skills and a 7-question gate | **confirmed**; "400+ reports" **refuted** (681 claimed, classes cited) | repository |
| a "leaked" plugin with 230 agents | **refuted** as leaked — a public MIT repository | repository |
| a Meta design system called "Asterix" | name **refuted** — Astryx; Meta's own 13,000-app claim | repository |
| Sentry MCP fixes errors before users notice; Remotion MCP makes videos | **refuted** | vendor docs |

Three videos carried no technical content (two music clips, one content-marketing talk).

## 4. Where it lands

```mermaid
flowchart TB
  subgraph PL[Platform — this repository]
    C43[cost 4.3 · advisor flag beside effort]
    C25[cost 2.5 · advisor pairing as a bench arm]
    T45[tree 4.5 · archiving offers the tree]
    M19[memory 1.9 · a Space that asks before it files]
    H33[harness 3.3 · decoy page as taint fixture]
    B09[browser 0.9 · light-engine candidates named]
    W[window Later · own-transcript reading tool, second pointer]
  end
  subgraph AC[agent-config — its own repository until 6.2]
    A1[reach-transcribe · ASR in the speaker's language]
    A2[site-the-owner-can-sign · honest content · de-slop pass · CWV first · 3 legal rows]
    A3[security-chain stub · kill-or-downgrade gate · fingerprints · SARIF out]
    A4[skill-retirement stub · context cost per skill + off]
    A5[breadth-with-depth · style library · SFX adapter]
    A6[NEW later: tools found and called at their price<br/>external skill rung · code mode · purpose screen · council xhigh]
  end
  subgraph NO[Not taken]
    N1[proxy summariser · free-provider router · social-account broker]
    N2[self-funding cloning agent · app decompiler · piracy categories]
    N3[bulk agent import · ad-account writer · Blender via GPL bridge]
  end
```

| Theme | Taken for the platform | Taken for agent-config | Not taken (reason) |
|---|---|---|---|
| A skills · setups · memory | Space start by interview; reading tool (Later) | external skill rung; cost per skill | bulk agent import (we have personas); proxy summariser (non-goal, reads all traffic) |
| B tokens · tool calling | advisor flag; advisor arm | code-mode / CLI-first guidance; council `xhigh` | graph plugin (own graph measured a tie); free-provider router (non-goal); social broker (third party holds logins; posting is Hard Floor) |
| C design · perf · legal | — | honest-content gate; ordered de-slop pass; measure-first CWV; three legal rows; BFSG note; brand references with an impersonation guard; page plan by business kind; motion review lens; design-system agent guides first; Figma rung | component marketplace, line-animation rules, prompt gallery (no licence) |
| D security | decoy page as harness fixture | finding gate, fingerprints, SARIF out; purpose screen | app decompiler (legal risk); network scanning (nothing to ship) |
| E video · browser · GUIs | archive offers tree; light-engine candidates | style library; SFX adapter | self-funding agent (wallet + self-replication); ad-account writer; GPL Blender bridge |

## 5. agent-config's share in one place

Written 2026-12-06 into the agent-config repository (the writer until platform step 6.2) in a
worktree from AC `main@92344da06f` (`.worktrees/inbox-2026-12-h`, uncommitted; owner answer
AC-H = 1), leaving another session's feature branch untouched:

| AC file | Added |
|---|---|
| `later/road-to-reach-transcribe.md` | Arrivals 3; an open step outside the blocker — ASR in the speaker's language (`-l auto`, `--lang`), model hint |
| `later/road-to-a-site-the-owner-can-sign.md` | 1.3 invented-proof tell class · 1.4 three legal rows + BFSG note · 2.4 ordered de-slop pass · 2.5 CWV first · 2.6 five design inputs |
| `stubs/road-to-a-security-chain-measured.md` | scope item 10: kill-or-downgrade gate, fingerprints, SARIF out, three-way fix check |
| `stubs/road-to-skill-retirement-signal.md` | Arrivals 2: per-skill context cost as a probe input |
| `later/road-to-breadth-with-depth.md` | F3.2 demo per style and style from three frames · F2.4 optional SFX adapter |
| `later/road-to-tools-found-and-called-at-their-price.md` (**new**, `later/`) | external skill rung · one script instead of N tool turns · purpose screen at intake · council `xhigh` |

The new file is parked in `later/` because AC's active estate (33) is above the WIP cap of 25.
`reach-transcribe` reached its third arrival; its premise ("the primary never ran") is overtaken
because the local rung ships. Owner answer AC-T = 2: it stays in `later/`; the defect step is open outside its blocker.

## 6. Owner answers

Both answered 2026-12-06: **AC-H** = a worktree from AC `main`; **AC-T** = 2, `reach-transcribe`
stays in `later/` with its defect step open. Nothing open from this round. See [06 §1](06-decisions-risks-open.md).
