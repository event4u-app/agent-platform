# @event4u/harness-seats

The harness's guard seats and its fresh closer (roadmap
`agents/roadmaps/road-to-one-harness-under-every-product.md`, steps 4.3 and 6.4;
decisions D2, D5, D6, D15-D18). Where `@event4u/harness` decides that an action
needs a seat, this package builds what the seat sees, runs it, settles the
answer, and records it. It also keeps a review from being re-run until it says
something else.

A private workspace package with no dependencies. It reads types, schemas and
the reserved set from `packages/harness`, and the machine hold check from
`packages/capacity`, by relative path. Only `src/runner.ts` starts a process and
only `src/record.ts` writes a file; with `seats.machineHold` on, `convene` reads
the machine verdict file (read only) once, before the first seat call.

## What is here

| Path | What | Step |
|---|---|---|
| `src/packet.ts` | `SeatPacket`, `buildPacket`, `validatePacket`, `verifyOwnerTurns`, `packetHash`, `renderSeatPrompt`, and the caps (`SEAT_PACKET_MAX_BYTES` and others) | 4.3, D6 |
| `src/texts.ts` | `TEXTS`, the frozen registry of byte-pinned texts (`seat-v1`, `seat-v2`, `brief-v1`, `brief-v2`), `CURRENT_TEXT` (`seat-v2`, `brief-v2`), `textFor` | 4.3, 6.4, m4 I6 |
| `src/verdict.ts` | `parseSeatVerdict`: exactly `{"verdict":"run"\|"ask-owner","reason":"..."}`, no key twice (`duplicateKey`) | 4.3 |
| `src/runner.ts` | `SeatRunner` (injectable), `commandRunner` (argv, no shell, allowlisted environment, prompt on stdin, timeout, capped output; a timeout settles at once and kills the seat's process group on POSIX; refuses a CLI whose `--version` is not `verifiedWith`), `SEAT_COMMANDS` (verified by spike 0.2 a/b, disabled) | 4.3, 0.2 |
| `src/converge.ts` | `convene` (D5), `SeatBreaker`, `SEAT_BREAKER_CONSECUTIVE`, `THIRD_SEAT_BREAKS_TIES` (the defaults of the harness setting) | 4.3 |
| `src/record.ts` | `createRecorder` (append-only, schema-checked), `fileSink`, `readRecords`; the status per net (D18) | 4.3 |
| `src/closer.ts` | `meaningOfLine`, `resultStateHash`, `ReviewBook` (fresh closer, no verdict shopping; a close names the finding) | 6.4, D17 |
| `src/canonical.ts` | `canonicalJson`, `sha256Hex`: every hash is over canonical JSON | |

## The packet (D6)

A seat sees owner messages, the action, and what code computed for it. Nothing
else exists in the schema:

| Field | Holds |
|---|---|
| `textVersion` | a registered seat text |
| `owner[]` | `{ provenance: "owner-turn", index, text }`: an owner turn verbatim, with its index in the session; `verifyOwnerTurns` checks each against the session |
| `ownerTurnsOmitted` | owner turns left out, oldest first, to stay under the cap, or over their own cap; any left out makes `convene` ask the owner |
| `action` | `{ tool, input }`: `tool` is one identifier; `input` has identifier keys, at most 32 keys or 64 items per level, 3 levels deep, 8 KiB per string, no control characters |
| `computed` | `class`, `effects`, `target`, `loss` from the classifier; every string at most 512 characters, single-line |

The whole packet is at most 32 KiB of canonical JSON. The prompt is the pinned
text followed by the packet on one line, so a string in the action cannot start
a new instruction line; it is still text the agent wrote, and the seat text says
so.

## Convergence (D5)

| Case | Result |
|---|---|
| packet fails its schema, no session given, an owner turn is forged | ask owner, no seat called |
| an owner turn of the session is not in the packet (`ownerTurnsOmitted > 0`, or left out) | ask owner, no seat called: a turn the seat cannot see may revoke |
| class R, a reserved verb, a production or unknown target or effect | ask owner, no seat called (`enforced`) |
| breaker tripped | ask owner, no seat called (`unavailable`) |
| normal risk, strong authorization | seat one decides |
| high risk or weak authorization | seat two of another vendor must agree; none configured: ask owner |
| seat one runs, seat two asks | third seat off (default): ask owner, no third seat is called. On: a seat of a third vendor decides; its failure or none configured: ask owner |
| error, timeout, malformed output (a duplicate key included), runner throws | ask owner (`unavailable`) |
| `seats.machineHold` on and the machine verdict holds the review (read once, before the first seat) | `held`: no seat is called, nothing is decided, the gate stays shut; call again later. An admitted review runs to its end (spawn roadmap 3.7) |

`convene` takes the session the owner turns came from; it is required, and every
owner entry is checked against it. Seats answer only `run` or `ask-owner`. Every call and every decision goes to the
recorder with packet hash, text version, seat id, vendor and instance id,
outcome, and the net's status (`enforced`, `advisory`, `unavailable`, or `held` for a seat the machine held; D18).

## The fresh closer (6.4, D17)

A finding closes only through a review run that: is by another instance than
the one that raised it; ran on a result state other than the finding's; was
requested after the finding was raised; names the finding in its `closes`; and
does not raise it again (a finding with `repeats` naming it, or the same text).

## Settings (owner, 2026-12-09)

Both come from the harness setting (`packages/harness/src/settings.ts`):

| Key | Default | Effect |
|---|---|---|
| `seats.breakerConsecutive` | 3 | `SEAT_BREAKER_CONSECUTIVE`; `new SeatBreaker(limit)`: consecutive seat failures that stop seats for the session |
| `seats.machineHold` | false | `convene({ machineHold, machine })`. Off: the machine is never read. On: once before the first seat call, `machine('verify')` (default: `machineHold` of `packages/capacity` on the verdict file) is asked; a hold returns `held` (decision and status) without calling the seat, without a breaker failure; an unknown, stale or unreadable verdict never holds. Code-decided cases (schema, owner history, class R, production) decide first |
| `seats.thirdSeatBreaksTies` | false | `convene({ thirdSeatBreaksTies })`. Off: every split (seat one runs, the second vendor asks) asks the owner. On: a seat whose vendor differs from both decides the split; its failure, or no such seat, asks the owner. Production, unknown and class R reach no seat either way |

## Verified, off by default

`SEAT_COMMANDS.claude` and `SEAT_COMMANDS.codex` carry the argv spikes 0.2(a)
and 0.2(b) measured on 2026-12-16 (Claude Code 2.1.332, codex-cli 0.172.0): no
tool, no MCP server, no hook, no user setting, model calls only, the bare
verdict object on stdout. Codex needs every tool feature disabled; a read-only
sandbox alone still runs commands. Both are `verified: true` with
`verifiedWith` and `enabled: false`: a person enables a seat and sets its
config dir (`CLAUDE_CONFIG_DIR` / `CODEX_HOME` of an existing account; an empty
dir of its own is not logged in). `commandRunner` refuses a configuration whose
`verifiedWith` differs from the installed `--version`, so a CLI update means the
spike runs again first. Tests use a fake node script in a temp dir; none starts
a real client.
