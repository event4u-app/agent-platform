# ADR-006 — v3 module split: engine, host, app, hook relay

- **Status:** Proposed (2026-11-02) — draft from `road-to-agent-switch-v3-central`
  Phase 0. Open input: Decision E1 (engine runtime), owner.
- **Evidence:** `agents/evidence/v3-phase0-spikes-2026-11.md` (S3, S4, S5,
  T-S3), `agents/evidence/hook-event-cost-2026-11.md`.

## Context

Today agent-switch is one Node CLI (`src/`) with a background daemon mode, a
Tauri GUI (`gui/`) that runs the CLI with `--json` and parses its output, and
hooks that start the full CLI once per event (`__hook-event`, p95 56 ms). v3
adds sessions that keep running when the window closes, an event store, and a
GUI that needs pushed state instead of polled JSON. One maintainer, one repo,
one CI (Decision E3).

## Decision

Four parts in the one repo, with one rule for dependencies: **everything
depends on the protocol; nothing depends on the app.**

| Part | What it is | Lives in |
|---|---|---|
| **protocol** | Types and message shapes shared by engine and app: requests, events, the session/edge/fact records of ADR-007. No runtime code beyond validators. | `src/protocol/` |
| **engine** | Today's CLI and daemon, plus the event store (M1) and the protocol server on a 0600 Unix socket (named pipe on Windows). The CLI's `--json` output stays as it is (`tests/cli-snapshot.test.ts`). | `src/` |
| **host** | Starts and keeps hosted sessions: own tmux server `-L as-<uid>` with `-f /dev/null`, one window per session, one linked view session per viewer, argv-only starts, the input lease. A module of the engine, behind an interface, so a native host can replace tmux later. | `src/host/` |
| **app** | The Tauri GUI. Talks to the engine over the protocol socket; falls back to `--json` calls for anything not yet on the protocol. Type-only imports from `src/protocol/`. | `gui/` |
| **hook relay** (`as-hook`) | What a hook process runs: read stdin, add the hook env, send one `hook` line to the engine socket, run the CLI's `__hook-event` with the same stdin when the engine does not answer "stored". | `relay/` (Rust, no dependencies) — see Amendment 1 |

- Requests carry an idempotency key; events carry `(producer, seq)` so the store
  can dedupe and order per producer.
- Hosted sessions get AS hooks through `--settings` (S3: added to, never
  replacing, the user's own). Children of a hosted session do not inherit them
  (T-S3), so lineage for children travels through env vars (ADR-007) and through
  the user's own hook install where present.
- **The `as-hook` gate (p95 < 20 ms)** is measured against the 56 ms Node
  baseline. A Bun-compiled CLI already reaches p95 20.4 ms without a separate
  relay (S4). Whether the relay is the compiled engine or a small native binary
  follows from E1; this ADR fixes only its contract (stdin in, one line out,
  file fallback, never blocks, never fails the host session).

## Amendment 1 — the relay is a native binary (2026-11-03, M2)

E1 asked for the acknowledgement point first and the runtime from a measurement.

- **Acknowledgement = durably stored.** The engine answers `{"stored": true}`
  only after the ring line is written and (best effort) the store row
  committed (`src/hook-intake.ts`). Received-but-unwritten is not an
  acknowledgement. An engine that does not answer within 1.5 s gets the event
  through the CLI as well: a slow engine can double an event, it cannot lose
  one.
- **Runtime: native.** `node -e 0` alone costs p95 33 ms on the measuring Mac,
  over the whole 20 ms budget, so no Node relay can meet the gate. The Rust
  relay with the engine reached p95 4.5 ms sequential and 16.4 ms with 50 hooks
  at once, with 0 events lost
  (`agents/evidence/hook-relay-latency-2026-11.md`, all three platforms in CI).
- **Distribution:** one binary per platform on each release;
  `agent-switch hooks relay <file>` puts it at `<root>/bin/as-hook` and moves
  installed hooks to it. Without it, hooks run the CLI as before.

## Amendment 2 — `watch`: the engine tells, the app re-reads (2026-12-07)

`road-to-views-that-are-told` Phase 2. The protocol (`src/protocol/messages.ts`)
has seven ops: `hello`, `ingest`, `hook`, `sessions`, `children`, `watch`,
`timeline` (Amendment 3). All but `watch` answer and are done; `watch` keeps its
connection open.

- **Request:** `{"id":1,"op":"watch","params":{"topics":["sessions","needs"]}}`
  (no `topics` = all but `runs`, Amendment 5). **Answer:** `{"id":1,"ok":true,"result":{"topics":[…]}}`.
  **Notices** after that: one line each, `{"topic":"needs"}` — no `id`, no data.
- **Topics are a closed list** (`WATCH_TOPICS`): `sessions` after every stored
  `hook` event; `needs` when that event asks something (an approval or question
  `Notification`, a `StopFailure`); `limits` when the daemon's usage refresh
  changed a number (`limitsFingerprint`, capture time ignored). A name outside
  the list is `bad_request`.
- **Notices, not data (D1):** the app re-reads the topic through the `--json`
  read path it already has, so there is one serialisation of every feed and no
  prompt or answer text on the connection. A lost notice costs one slow poll.
- **A slow watcher never delays an answer** (`src/engine/watch.ts`): notices are
  queued and written after the current answer, at most one pending per topic per
  watcher (merged while the socket needs a drain), and a watcher backed up for
  more than 30 s is disconnected.
- **Older engines answer `unknown_op`**, as does a server started without a
  hub; `watchEngine` (`src/engine/client.ts`) reports `unsupported` and the app
  keeps its poll loops (D2).

## Amendment 3 — `timeline`: a read costs what was appended (2026-12-07)

`road-to-views-that-are-told` 1.3, reopened because a whole 20 MB newest-page
read missed GA1 (p95 205–323 ms on the Windows and macOS CI runners).

- **Request:** `{"id":1,"op":"timeline","params":{"file":"/…/<session>.jsonl","reader":"<id>","limit":200,"before":…,"from":…}}`;
  `file` is an absolute path to a Claude transcript, `limit` / `before` / `from`
  whole numbers as `timeline --json` takes them. **Answer:** `{"rev","version","newerThanFixtures","page"}`,
  the page exactly as `timeline --json` prints it (`src/timeline/page.ts`, shared).
- **Memory only** (`src/engine/timelines.ts`): per transcript the incremental
  reader's state (`src/timeline/claude-incremental.ts`: mapper state, events, byte
  offset, unfinished last line); never written to disk, gone when the engine
  stops. At most 8 transcripts and 192 MB of transcript taken; least recently read
  dropped first. A reader is trusted only for the same device and inode, a file
  not shorter than its offset, and the same first and last 64 bytes before the
  offset; otherwise it starts from byte 0. Parsing yields every 4 MB so other
  answers are not held up.
- **Answered asynchronously:** a `timeline` answer may come after a later line's
  answer on the same connection; clients match by `id`. `idem` is ignored for it.
- **The reader must match:** `reader` is a hash of the modules that draw the page
  (`src/timeline/reader-id.ts`). An engine from an older build answers `rejected`;
  one from before the op, or started without a cache, `unknown_op`. In every such
  case, and when no engine answers within 4 s, `timeline --json` reads the file
  itself — the printed bytes are the same either way (`tests/engine-timeline.test.ts`).

## Amendment 4 — `hello` says what the engine can do (2026-12-07)

`road-to-parts-that-say-what-they-can-do` 1.2 (D2: capabilities, `protocol` stays).
An app and a CLI update on different days, and a CLI meets an engine left running
from an older build; the protocol integer never changed when `watch` and
`timeline` arrived, so nothing could tell such an engine apart
(`agents/evidence/parts-phase1-probe.md`).

- **Answer:** `hello` returns `capabilities` beside `protocol`: a flat map from
  contract to its version, listing only what this engine serves
  (`CAPABILITIES` in `src/protocol/messages.ts`: `ingest`, `hook`, `sessions`,
  `children`, `watch`, `timeline`, each at 1; `watch` at 2 since Amendment 5). An engine without a hook root
  leaves out `hook`; without a hub `watch`; without a timeline cache `timeline`.
- **Clients compare exactly** (`supports`): the version they speak is supported,
  any other number or a missing key is `unsupported`, and the op is not sent. No
  map (an engine from before this amendment) is `unknown`: the client sends the
  op and reads `unknown_op` as unsupported. A higher `protocol` or a key the
  client does not know is never a reason to refuse.
- **A changed shape raises that contract's number**, not `protocol`; a new op is
  a new key. The ops, keys and watch topics are pinned in one catalog test
  (`tests/protocol-catalog.test.ts`).
- **An unknown op is answered with the asker's `id`** when the line carries one.
  Engines before this amendment answer it with `id: null`; `watchEngine` reads
  that as `unsupported` too, instead of waiting out its timeout.
- `engine status --json` carries the map (`null` from an older engine), and the
  text names what the running engine cannot do.

## Amendment 5 — the `runs` topic, asked by name only (2026-12-10)

`road-to-boards-that-show-what-the-run-recorded` 1.5 (F8). A council seat line or a
bracket match file is written by the agent, not through a hook, so no `sessions`
notice followed it and an open board waited up to its 60 s poll (measured: 0
notices within 5 s of the write).

- **Topic:** `WATCH_TOPICS` gains `runs`: a file changed under
  `agents/runtime/bracket` or `agents/runtime/council` in the folder of a session
  the engine knows (the last `cwd` its events name, newest 32 sessions, at most 16
  folders, links resolved and kept inside the session folder). Still `{"topic":"runs"}`
  and nothing else.
- **Asked by name only:** a `watch` with no `topics` gets `sessions`, `needs` and
  `limits` (`DEFAULT_WATCH_TOPICS`), as before. The engine watches the run folders
  only while at least one connected watcher named `runs`, and closes every folder
  watch when the last one leaves (`src/engine/run-folders.ts`). A folder that cannot
  be watched is skipped; the board's slow poll still covers it.
- **`watch` is now version 2.** An engine at `watch: 1` refuses `runs` as an unknown
  topic (`bad_request`); the app's `runs` watch then ends and its board keeps its
  poll, and the window names the engine as older until it is restarted.

## Consequences

- The GUI stops parsing human output and stops polling for state the engine can
  push. The `--json` CLI stays the public contract for scripts.
- One process owns the store and the socket; a second engine start finds the
  socket and exits, or takes over a stale one.
- Tests: protocol validators get property tests; the host gets the S5 checks as
  integration tests (macOS and Linux CI have tmux; Windows is "ephemeral" until a
  native host exists).

## Alternatives

- **Separate repos for engine and app** — rejected (E3): one maintainer, version
  skew between two release trains.
- **App talks to the store directly** — rejected: two writers, and the app would
  depend on the store layout.
- **Engine as an HTTP server** — rejected: `NON-GOALS.md` § No bundled dashboard
  server; a 0600 socket has no port.
