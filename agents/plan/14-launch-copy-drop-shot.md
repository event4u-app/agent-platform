# 14 — One bar for launch, copy, drop and shot

> Roadmap: [`NX: road-to-one-bar-for-launch-copy-drop-and-shot`](../../apps/agent-nexus/agents/roadmaps/road-to-one-bar-for-launch-copy-drop-and-shot.md)
> (new) · two steps on [`road-to-privacy-that-holds-in-every-product`](../roadmaps/archive/road-to-privacy-that-holds-in-every-product.md)
> (register the clip store; clip writes go through the platform guard) · a candidate line
> under platform O5. Member `m5`, the largest of the round (seven files, ~430 KB).

## 1. Three owner turns, one product

| Turn | Ask |
|---|---|
| 1 | a Paste-grade clipboard manager in Nexus: cross-device, favourites, keyboard paste, SSH hand-over into remote sessions, AI actions before pasting, sessions started on a snippet |
| 2 | Dropzone- and CleanShot-like capture, maybe as a new product "so we don't have too many" — **this turn is missing from the transcript**; it survives only as a quote in one plan |
| 3 | a Raycast-grade launcher, "auf jeden Fall über einen Shortcut wie CMD + Space", with a one-button Spotlight replacement |

<!-- md-language-check: ignore -->

Two assistant lines produced six plans. One line (v3 → v6 → v9) only ever **adds** steps —
nothing was dropped — and is verified against the tree. The other splits the work into three
or four products (Shelf, Shot, Launch) and carries two stale facts from the old agent-switch
repository. The roadmap keeps **one product, one bar** as the front door.

## 2. Flow

```mermaid
flowchart LR
  subgraph Capture
    A[copy in any app] --> G
    B[file dropped on the shelf] --> G
    C[OS screenshot / watched folder] --> G
    D[agent clip_add] --> G
  end
  G{guard: OS markers, ignore list,<br/>credential patterns, OCR text} -- hit --> M[memory only, masked,<br/>never written or sent]
  G -- clean --> S[(clip store, personal, 0600)]
  S --> BAR[the bar: one hotkey, one ranking]
  BAR --> T{transform? model?}
  T -- preview, Return --> R
  BAR --> R{route to where the work is}
  R --> F[app in front: paste / copy]
  R --> SE[Nexus session: send,<br/>tmux bracketed paste — never Enter]
  R --> H[own host over SSH: inbox]
  R --> TG[target: folder, app,<br/>collection, new session]
```

## 3. Decisions

| # | Decision | Source |
|---|---|---|
| 1 | one product, one window, one store, one guard | agent, consolidating both lines |
| 2 | **⌘Space from the first bar release**; the button hands ⌘Space over, a second button gives it back; a fall-back counter is information only | **owner**: "auf jeden Fall"; the supplied two-week gate is not taken |
| 3 | never press Enter into a session; a clip is a draft | agent |
| 4 | no replicated history across machines; SSH between own machines only | floor F1 |
| 5 | a model runs only on an explicit key, with the paying account shown | cost floor |
| 6 | Raycast stays useful through a CLI bridge | agent |
| 7 | the bar's speed is measured first (0.13); if it misses its budget, Phase 5 is struck and Raycast stays | agent |

<!-- md-language-check: ignore -->

## 4. Open owner questions

1. **O1 — product cut and home**: (a) inside Nexus, no packages · (b) inside Nexus, code in `packages/` from the first commit · (c) a new `apps/<name>/` now (answers platform O5) · (d) separate products. Recommendation: (a), moving to (b) when a user without Nexus is named.
2. **O5 / O6 — reach**: SSH between own machines only, or relay / phone app (waits for O6); may a clip be drafted into a remote session's input line?
3. **O4, O7, O8** — paste into the app in front (Accessibility permission), own capture engine and recording, agents reading clips.
4. **O2 — name**: "Agent Shelf" and "Stash" collide; working title in code only until a trademark check.
