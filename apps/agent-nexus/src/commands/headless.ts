/**
 * `agent-nexus run -p <prompt|-> [account] [-c | -r <session>] [--output-format text|json|stream-json]
 * [--idempotency-key K]` (road-to-one-session-behind-every-door 4.1–4.4): one
 * headless turn on Claude or Codex, on the account a plain start picks or the
 * one named, or continuing a session. The rules of the turn are in src/headless.ts.
 *
 * Nothing here can be asked: `-r` needs its session, `-c` is `last` and so only
 * at the keyboard (S-D5), and an approval the tool would ask for is denied and
 * reported (S-D4). The tool runs in its default permission mode; no flag reaches it.
 */

import { spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

import { sessionAgentConfigEnv } from "../agent-config-root.js";
import type { TurnInput } from "../approvals.js";
import type { RunArgs } from "../args.js";
import {
  claudeTurn,
  codexTurn,
  emptyStarts,
  findStart,
  keyHash,
  printExit,
  pruneStarts,
  readStarts,
  refusedResult,
  TURN_INPUT_ENV,
  type HeadlessTurn,
  type PrintFormat,
  type PrintResult,
  type StartRecord,
} from "../headless.js";
import { effectiveAccount, runRefusal } from "../lease.js";
import { withFileLockSync } from "../locks.js";
import { appendPick } from "../picks.js";
import { configDir, die, readBinaryPath, requireProfile, ROOT } from "../profiles.js";
import { continuationReach } from "../continuation-reach.js";
import { provider, resolveBinary, type ProviderId } from "../providers.js";
import { ambiguousText, continueAction, isFullKey, resolveRef, type RefCandidate, type RefContext } from "../session-ref.js";
import { choiceArgs } from "../start-choice.js";
import { VOICE_HINT_ENV, voiceHintArgs } from "../voice/hint.js";
import { resolveDir } from "./routing.js";
import { gatherCandidates, hereFolder, runningFacts } from "./session-ref.js";
import { checkSingleLoad, launchEnv } from "./shared.js";
import { sessionEnvironmentOverlay } from "../environment-session.js";

/** The idempotency store: key hashes, the session each started, when. */
export function startsFile(root: string = ROOT): string {
  return path.join(root, "headless", "starts.json");
}

function readStartsFile(file: string): StartRecord {
  try {
    return readStarts(fs.readFileSync(file, "utf8"));
  } catch {
    return emptyStarts();
  }
}

function writeStartsFile(file: string, rec: StartRecord): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Records the key's first start, or answers with the start it already made (inside the window). */
function claimKey(file: string, hash: string, key: string | null): StartRecord["starts"][number] | null {
  return withFileLockSync(file, () => {
    const now = Date.now();
    const rec = pruneStarts(readStartsFile(file), now);
    const first = findStart(rec, hash, now);
    if (first) return first;
    rec.starts.push({ hash, key, status: "accepted", at: new Date(now).toISOString() });
    writeStartsFile(file, rec);
    return null;
  });
}

function settleKey(file: string, hash: string, key: string | null, status: "started" | "failed"): void {
  withFileLockSync(file, () => {
    const rec = readStartsFile(file);
    const row = rec.starts.find((x) => x.hash === hash);
    if (!row) return;
    row.status = status;
    row.key = key ?? row.key;
    writeStartsFile(file, rec);
  });
}

/**
 * The label of this run's turn: `mcp` when an MCP server started it (8.3),
 * `voice` when a voice start did, else the CLI's `remote`. No value makes a turn
 * read as typed or as seen: an environment variable proves nobody read it.
 */
export function turnInputFrom(v: string | undefined): TurnInput {
  if (v === "mcp") return { mode: "mcp", seen: false };
  if (v === "voice") return { mode: "voice", seen: false };
  return { mode: "remote", seen: false };
}

/** {@link turnInputFrom} of the environment, taken out of it so the tool never inherits it. */
function turnInput(): TurnInput {
  const v = process.env[TURN_INPUT_ENV];
  delete process.env[TURN_INPUT_ENV];
  return turnInputFrom(v);
}

/** The voice hint's flag (3.10), taken out of the environment like the turn label. */
function voiceHintFlag(): string | undefined {
  const v = process.env[VOICE_HINT_ENV];
  delete process.env[VOICE_HINT_ENV];
  return v;
}

async function readStdin(): Promise<string> {
  const parts: Buffer[] = [];
  for await (const chunk of process.stdin) parts.push(chunk as Buffer);
  return Buffer.concat(parts).toString("utf8");
}

function report(r: PrintResult, format: PrintFormat): void {
  if (format === "json") console.log(JSON.stringify(r));
  else if (format === "stream-json" && r.status === "refused") console.log(JSON.stringify({ v: 1, bridge: "error", message: r.reason ?? "refused" }));
  else if (format === "text") {
    if (r.answer !== null && r.status !== "refused") process.stdout.write(`${r.answer}\n`);
    if (r.status !== "done") console.error(`${r.status === "refused" ? "Refused" : r.status === "denied" ? "Denied" : "Failed"}: ${r.reason}`);
  }
  process.exitCode = printExit(r.status);
}

interface Target {
  provider: "claude" | "codex";
  account: string;
  /** Set when the turn continues a session. */
  sessionId?: string;
  key?: string;
  cwd: string;
}

/** The session `-c` / `-r <ref>` names, or the process ends with the reason. */
async function pickTarget(pick: NonNullable<NonNullable<RunArgs["print"]>["pick"]>, account: string | undefined, keyboard: boolean): Promise<RefCandidate> {
  const ctx: RefContext = { folder: hereFolder(), interactive: keyboard };
  const ref = pick.mode === "continue" ? "last" : pick.ref!;
  if (ref === "last" && !ctx.interactive) {
    const off = resolveRef(ref, [], ctx);
    die(off.kind === "refused" ? off.reason : "`last` is taken only at the keyboard");
  }
  // A full key opens its own profile and no other.
  const full = isFullKey(ref) ? ref.split("/") : null;
  const scope = full ? { provider: full[0] as ProviderId, account: full[1]! } : account !== undefined ? { account } : {};
  const cands = await gatherCandidates(scope);
  const res = resolveRef(ref, cands, ctx);
  if (res.kind === "refused" || res.kind === "none") die(res.reason);
  if (res.kind === "ambiguous") die(ambiguousText(ref, res.matches));
  const found = res.kind === "match" ? res.matches : cands.filter((c) => c.key === ref);
  if (found.length === 0) die(`no session matches "${ref}" by id, key or title (agent-nexus sessions lists them)`);
  if (found.length > 1) die(ambiguousText(ref, found));
  return found[0]!;
}

function spawnTurn(t: Target, args: string[], turn: HeadlessTurn, prompt: string, format: PrintFormat): Promise<PrintResult> {
  const p = provider(t.provider);
  const env = launchEnv(p, configDir(t.provider, t.account), { ...sessionAgentConfigEnv(t.provider, t.account), ...sessionEnvironmentOverlay(t.cwd) });
  const write = (lines: unknown[]) => {
    if (format === "stream-json") for (const l of lines) process.stdout.write(`${JSON.stringify(l)}\n`);
  };
  write(turn.start(prompt));
  return new Promise((resolve) => {
    const child = spawn(resolveBinary(p.binary, readBinaryPath(t.provider)), args, { cwd: t.cwd, env, stdio: ["pipe", "pipe", "inherit"] });
    child.on("error", (e) => {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") die(`\`${p.binary}\` not found. Install ${t.provider}, or link its binary: agent-nexus providers link --provider ${t.provider} --path <path>`);
      die(`${p.binary} could not start: ${e.message}`);
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(prompt);
    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (text) => {
      if (!text.trim()) return;
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return;
      }
      write(turn.line(raw));
    });
    child.on("close", (code) => {
      rl.close();
      write(turn.end(code));
      resolve(turn.result(code));
    });
  });
}

export async function cmdPrint(r: RunArgs): Promise<void> {
  const h = r.print!;
  if (r.cwd !== undefined) {
    if (!fs.existsSync(r.cwd) || !fs.statSync(r.cwd).isDirectory()) die(`no such folder: ${r.cwd}`);
    process.chdir(r.cwd);
  }
  const keyboard = !!process.stdin.isTTY && h.prompt !== "-";
  const prompt = h.prompt === "-" ? await readStdin() : h.prompt;
  if (!prompt.trim()) die("the prompt is empty");

  let target: Target;
  if (h.pick) {
    const c = await pickTarget(h.pick, r.name, keyboard);
    if (c.provider !== "claude" && c.provider !== "codex") die(`run -p continues Claude and Codex sessions, not ${c.provider}`);
    const act = continueAction(c.key, runningFacts(c));
    if (act.do !== "start") {
      const why = act.do === "refuse" ? act.reason : `${c.key} already runs in Agent Nexus; give it the text there instead: agent-nexus send ${c.key} -`;
      return report(refusedResult(c.provider, c.account, c.key, "held_elsewhere", why), h.format);
    }
    if (!c.cwd || !fs.existsSync(c.cwd)) die(`the folder ${c.cwd ?? "(not recorded)"} of ${c.key} is gone; see what still fits: agent-nexus sessions resume ${c.key}`);
    target = { provider: c.provider, account: c.account, sessionId: c.sessionId, key: c.key, cwd: c.cwd };
  } else {
    if (r.providerId !== "claude" && r.providerId !== "codex") die(`run -p runs Claude or Codex, not ${r.providerId}`);
    let account: string;
    if (r.name !== undefined) account = requireProfile(r.providerId, r.name, "run -p");
    else {
      const d = resolveDir(r.providerId, false, process.cwd());
      appendPick({ provider: r.providerId, chosen: d.name ? `${r.providerId}/${d.name}` : null, why: d.why, blocked: d.blocked, note: d.note });
      if (d.blocked) return report(refusedResult(r.providerId, null, null, "guard", `not starting here — ${d.blocked}`), h.format);
      if (!d.name) die(`no ${r.providerId} account to start on`);
      if (d.note) console.error(`agent-nexus: ${d.note}.`);
      account = d.name;
    }
    target = { provider: r.providerId, account, cwd: process.cwd() };
  }

  const lent = runRefusal(target.account, effectiveAccount(target.provider, target.account));
  if (lent) return report(refusedResult(target.provider, target.account, target.key ?? null, "guard", lent), h.format);
  const guard = checkSingleLoad(target.provider, target.account, { forced: !!r.force, offerForceFlag: true });
  if (guard.message) console.error(guard.verdict === "refuse" ? `error: ${guard.message}` : guard.message);
  if (guard.verdict === "refuse") return report(refusedResult(target.provider, target.account, target.key ?? null, "guard", guard.message ?? "the single-load guard refused the start"), h.format);

  let choice: string[];
  try {
    choice = choiceArgs(target.provider, { ...(r.model !== undefined ? { model: r.model } : {}), ...(r.effort !== undefined ? { effort: r.effort } : {}), ...(r.advisor !== undefined ? { advisor: r.advisor } : {}) });
  } catch (e) {
    die((e as Error).message);
  }

  // A new Claude session gets its id from here, so the key is known (and recorded) before the first turn.
  const minted = target.provider === "claude" && !target.sessionId ? crypto.randomUUID() : null;
  const input = turnInput();
  const hint = voiceHintArgs(target.provider, voiceHintFlag(), input, !!target.sessionId);
  const turn = target.provider === "claude" ? claudeTurn({ account: target.account, sessionId: target.sessionId ?? minted!, resumed: !!target.sessionId, input }) : codexTurn({ account: target.account, ...(target.sessionId ? { threadId: target.sessionId } : {}), input });
  const args =
    target.provider === "claude"
      ? ["-p", "--output-format", "stream-json", "--verbose", ...(target.sessionId ? ["--resume", target.sessionId, ...continuationReach("claude", target.account, target.sessionId, target.cwd)] : ["--session-id", minted!]), ...choice, ...hint]
      : ["exec", "--json", ...choice, ...(target.sessionId ? ["resume", target.sessionId] : []), "-"];

  const file = startsFile();
  const hash = h.idempotencyKey !== undefined ? keyHash(h.idempotencyKey) : null;
  if (hash) {
    const first = claimKey(file, hash, minted ? `claude/${target.account}/${minted}` : null);
    if (first) {
      const account = first.key?.split("/")[1] ?? target.account;
      const reason = `this idempotency key already started ${first.key ?? "a session whose key is not known yet"} at ${first.at} (${first.status}); a new start needs a new key`;
      return report(refusedResult(target.provider, account, first.key, "duplicate_start", reason), h.format);
    }
  }
  const result = await spawnTurn(target, args, turn, prompt, h.format);
  if (hash) settleKey(file, hash, result.key && !result.key.endsWith("/new") ? result.key : null, result.status === "failed" ? "failed" : "started");
  report(result, h.format);
}
