/**
 * `agent-nexus chat <session> [--cwd DIR] [--mode M] [--model M]` and
 * `agent-nexus chat --new [account] [--cwd DIR] [--provider P] [--mode M] [--model M]`
 * (road-to-one-session-behind-every-door 5.3, decision S-D3): the plain line view
 * of one session, the reference client of the session contract.
 *
 * It holds the session through the agent SDK copy (src/vendor/agent-sdk), which
 * asks this CLI (`sessions --json`, `bridge …`) like any other client would; it
 * imports nothing from the bridge (tests/chat-view.test.ts holds it to that). It
 * prints the stream as lines, puts an approval to the person (allow once or
 * deny; "always allow" stays in the app), and sends the lines the person types.
 * `/quit`, or end of input once the turn is done, closes the chat; ^C stops a
 * turn in flight, and closes an idle chat.
 */

import * as fs from "node:fs";
import * as readline from "node:readline";
import { fileURLToPath } from "node:url";

import { answerAsk, askText, parseChatArgs, planRef, renderLine, type Ask } from "../chat-view.js";
import { isFullKey } from "../session-ref.js";
import { createClient, spawnRunner, type Client, type Result, type Session, type SessionRow } from "../vendor/agent-sdk/index.js";

export interface ChatIo {
  /** What the person types, one entry per line. */
  input: AsyncIterable<string>;
  out(text: string): void;
  err(text: string): void;
  /** Registers what ^C does. */
  sigint?: (handler: () => void) => void;
}

/** A ref is looked up among every session, not the ten newest Claude ones `sessions` shows by default. */
const EVERY_ROW = 100000;

/** Every readable session of both providers (rows per account unlimited); one provider failing (no profiles) is skipped, both failing is the error. */
export async function listEverySession(client: Pick<Client, "list">): Promise<Result<SessionRow[]>> {
  const parts = await Promise.all((["claude", "codex"] as const).map((provider) => client.list({ provider, limit: EVERY_ROW })));
  const ok = parts.flatMap((p) => (p.ok ? [p.value.sessions] : []));
  const bad = parts.find((p) => !p.ok);
  if (ok.length === 0 && bad && !bad.ok) return bad;
  return { ok: true, value: ok.flat() };
}

/** Runs one held session until the person ends it or the bridge does; resolves with the bridge's exit code. */
export async function runChat(session: Session, io: ChatIo): Promise<number | null> {
  const asks: Ask[] = [];
  let inFlight = 0;
  let eof = false;
  let closing: ReturnType<Session["close"]> | null = null;
  const close = () => (closing ??= session.close());
  const maybeClose = () => {
    if (eof && inFlight === 0 && asks.length === 0) void close();
  };
  const showAsk = () => {
    if (asks[0]) for (const l of askText(asks[0])) io.out(l);
  };

  io.sigint?.(() => {
    if (inFlight > 0) {
      session.interrupt();
      // The bridge dropped its queue and its open approvals (session.md § States): the prompts
      // shown here are moot, and only the turn that was running still has an end to come.
      asks.length = 0;
      inFlight = 1;
    } else void close();
  });

  void (async () => {
    for await (const raw of io.input) {
      if (closing) return;
      const line = raw.trim();
      if (line === "/quit") return void close();
      const ask = asks[0];
      if (ask) {
        const step = answerAsk(ask, line);
        if (step.kind === "again") {
          io.err(step.hint);
          continue;
        }
        if (step.kind === "next") {
          asks[0] = step.ask;
          showAsk();
          continue;
        }
        if (step.kind === "approve") session.approve(step.id);
        else if (step.kind === "deny") session.deny(step.id);
        else session.answer(step.id, step.answers);
        asks.shift();
        showAsk();
        continue;
      }
      if (line === "") continue;
      session.send(line);
      inFlight++;
    }
    // Nobody is left to answer: an open approval is denied, an open question ends the chat.
    eof = true;
    for (const a of asks.splice(0)) {
      if (a.kind === "approval") session.deny(a.id, "the chat view's input ended");
      else {
        void close();
        return;
      }
    }
    maybeClose();
  })();

  for await (const r of session.lines()) {
    const v = renderLine(r);
    for (const s of v.show) (s.stream === "err" ? io.err : io.out)(s.text);
    if (v.ask) {
      if (eof) {
        // Input has ended, so nobody can answer: an approval is denied, a question ends the chat.
        if (v.ask.kind === "approval") session.deny(v.ask.id, "the chat view's input ended");
        else void close();
      } else {
        asks.push(v.ask);
        if (asks.length === 1) showAsk();
      }
    }
    if (v.resolved !== undefined) {
      const at = asks.findIndex((a) => a.id === v.resolved);
      if (at >= 0) {
        asks.splice(at, 1);
        if (at === 0) showAsk();
      }
    }
    if (v.turnEnd) {
      inFlight = Math.max(0, inFlight - 1);
      maybeClose();
    }
  }
  return (await close()).code;
}

/** The entry point this process runs, so the SDK asks the same Agent Nexus that is chatting. */
const SELF = fileURLToPath(new URL("../index.js", import.meta.url));

export async function cmdChat(positional: string[], flags: Record<string, string | boolean>): Promise<void> {
  const fail = (text: string, code = 1): void => {
    console.error(text);
    process.exitCode = code;
  };
  const args = parseChatArgs(positional, flags);
  if ("error" in args) return fail(args.error, 2);

  const asked = args.cwd ?? process.cwd();
  let cwd: string;
  try {
    cwd = fs.realpathSync.native(asked);
    if (!fs.statSync(cwd).isDirectory()) throw new Error("not a folder");
  } catch {
    return fail(`no such folder: ${asked}`);
  }

  const client = createClient({ runner: spawnRunner({ bin: process.execPath, prefix: [SELF] }) });
  let held;
  if (args.new) {
    held = client.start({ cwd, ...(args.account ? { profile: args.account } : {}), ...(args.provider ? { provider: args.provider } : {}), ...(args.mode ? { mode: args.mode } : {}), ...(args.model ? { model: args.model } : {}) });
  } else {
    let key: string;
    if (isFullKey(args.ref!)) key = args.ref!;
    else {
      const ctx = { folder: cwd, interactive: !!process.stdin.isTTY };
      // `last` without a keyboard is refused before anything is read.
      const listed = args.ref === "last" && !ctx.interactive ? { ok: true as const, value: [] as SessionRow[] } : await listEverySession(client);
      if (!listed.ok) return fail(listed.error.message);
      const plan = planRef(args.ref!, listed.value, ctx);
      if ("error" in plan) return fail(plan.error);
      key = plan.key;
    }
    held = client.resume(key, { ...(args.mode ? { mode: args.mode } : {}), ...(args.model ? { model: args.model } : {}) });
  }
  if (!held.ok) return fail(held.error.message);

  const rl = readline.createInterface({ input: process.stdin });
  try {
    const code = await runChat(held.value, {
      input: rl,
      out: (t) => console.log(t),
      err: (t) => console.error(t),
      sigint: (h) => void process.on("SIGINT", h),
    });
    if (code) process.exitCode = code;
  } finally {
    rl.close();
  }
}
