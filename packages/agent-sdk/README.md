# @event4u/agent-sdk

The typed client over the Agent Nexus session contract
(`apps/agent-nexus/docs/contracts/session.md`; roadmap
`agents/roadmaps/road-to-one-session-behind-every-door.md`, steps 3.0 and 5.4).
It starts, resumes, lists and streams sessions and sends and answers in them by
asking Agent Nexus: a one-shot `agent-nexus … --json` call, or one held
`agent-nexus bridge` process whose stdout lines are the stream. It has no session
core of its own (that is `packages/agent-core`, step 3.1).

A private workspace package, bundled at build time, not published; no
dependencies. Only `src/spawn.ts` does process I/O; every other file is pure.

## Use

```js
import { createClient } from "@event4u/agent-sdk";

const client = createClient(); // spawns `agent-nexus` from PATH
const listed = await client.list();
const held = client.resume("claude/work/<uuid>");
if (held.ok) {
  const session = held.value;
  session.send("run the tests");
  for await (const r of session.lines()) {
    if (!r.ok) console.error(r.reason, r.errors); // a line the client could not read, reported, never dropped
    else if ("event" in r.line && r.line.event.t === "turn.end") void session.close();
  }
}
```

`examples/chat-once.mjs` is a whole client that imports nothing else.

## Operations

| Call | Asks Nexus | Today |
|---|---|---|
| `list({provider?})` | `sessions [--provider P] --json` | rows with their `key`; a row without `provider`, `profile`, `sessionId` is listed under `skipped` |
| `start({cwd, profile?, provider?, agent?, mode?, model?, worktree?})` | holds `bridge --new …` | a `Session`; its `key` comes from the `ready` / `session` lines |
| `start({…, idempotencyKey})` | nothing | `unsupported`, step 4.4 |
| `resume(key, {mode?, model?})` | holds `bridge <key>` | a `Session` |
| `history(key, {limit?, before?})` | `timeline <key> --json` | the page, each event read like a stream line |
| `send(key, text, {wait?})` (a session not held) | `send <key> - --json [--no-wait]`, the text on stdin | the door's answer: `delivered`, `queued` (`wait: false`), `refused` (exit 1) or `expired` (exit 2), with `via` and the turn's `input` label |
| `send(key, text, {input})` with a label other than `remote` / unseen | nothing | `unsupported`, Phases 7 and 8 |
| `answer(key, {approval, decision})` | `needs allow\|deny <key> <id> --json` | the inbox ack: `applied`, `rejected` or `no-bridge` |
| `answer(key, {question, answers})` | nothing | `unsupported`, step 3.2 (`agent-nexus answer` can only skip a question from outside) |

A held `Session` writes the contract's commands to the bridge's stdin: `send`,
`steer`, `approve` (once; "always allow" stays in the app), `deny`, `answer`,
`interrupt`, `setMode`, `setModel`, `close`. The bridge decides alone; a refusal
comes back as a `{bridge:"error"}` line on the stream.

Every message the client sends carries an input label (session.md, "Input
provenance"): `OUTSIDE_INPUT`, `{mode: "remote", seen: false}`, unless the caller
declares another outside label (`voice`, `remote` or `mcp` with a boolean
`seen`). A message is never sent unlabelled and never as `typed`: the bridge reads
an unlabelled turn as typed by the owner, whose words can confirm a consequential
action. `seen` is always sent as false, whatever the caller declares: `voice` with
`seen: true` counts as the owner's words, and any process using the SDK could
claim it. `inputLabel(input)` is the rule.

Every call answers `Result<T>`: `{ok: true, value}` or `{ok: false, error}`, where
the error is `unsupported` (with the step that builds it), `failed` (Nexus' exit
code and sentence) or `malformed` (what Nexus printed). A door that ran and said
no (`send` refused or expired, `answer` rejected) is an answer, not an error.

## Windows

`agent-nexus` installed by npm is a `.cmd` shim, which Node does not spawn
without a shell. `spawnRunner` looks the program up on PATH itself (`planSpawn`,
pure): an `.exe` runs directly; the npm shim runs its Node entry point beside it
(`node_modules/@event4u/agent-nexus/dist/index.js`) with this Node, no shell;
any other shim goes through `cmd.exe /d /s /c` with every argument quoted and
caret-escaped, and refuses an argument with a line break (text goes on stdin).

## Reading lines

`readLine(text)` follows the contract's reader rules: a strict line reads as
itself; within version 1 an unknown field is dropped and an unknown event kind
reads as `unknown`, each with a note; a line that is not JSON, carries a `v` other
than 1, names an unknown bridge kind or has a wrong known field is rejected with
its reason. `checkLine` is the strict writer check.

## What is here

| Path | What |
|---|---|
| `src/contract.ts` | the contract's types, `checkLine` / `checkValue` / `checkEvent`, the field lists; Nexus' `src/contract/session-line.ts` is held to it by `tests/agent-sdk-contract-parity.test.mjs` |
| `src/reader.ts` | `readLine`, `readValue`, `lineSplitter` |
| `src/runner.ts` | the `Runner` / `Channel` interfaces and `replayRunner` (recorded output, for tests) |
| `src/spawn.ts` | `spawnRunner`, the default, and `planSpawn`, what it spawns per platform |
| `src/client.ts` | `createClient` and the `Session` handle |
| `bin/vendor.mjs` | writes the copy a product bundles (`<product>/src/vendor/agent-sdk`); Agent Nexus takes it (`agent-nexus chat`, 5.3, imports that copy only), Agent Switch does not; `tests/agent-sdk-vendor.test.mjs` fails on drift |
| `examples/chat-once.mjs` | the sample client |
| `test/fixtures/` | a recorded Claude chat as bridge lines, off-contract lines, a fake `agent-nexus` for the spawn runner |

Tests: `node --test test/*.test.mjs`.
