/**
 * Starting a session by voice (`agent-nexus voice start`), in two steps.
 *
 * Step one matches the spoken project against the known projects only and the
 * spoken agent against the agents a headless start can run, picks the account
 * the way `run -p` picks it, and announces folder, account and agent with a
 * token. Two similar names are a question, an unknown one a refusal: never a
 * guess. The announcement records the token's hash in <root>/voice/start-tokens.json.
 * Step two (`--confirm <token>`) starts only a token this machine announced and
 * has not used yet, when resolving again gives what it was minted for, within
 * 2 minutes, through `run -p`
 * with the token as its idempotency key; a replay of the token answers the
 * first start from the headless start store and starts nothing.
 *
 * No mode, model, effort, account, permission or force reaches the start: the
 * headless run keeps the tool's default mode and denies what it would ask.
 *
 * With the `hint` voice setting on (3.10, OQ-V5, default off), a voice start of
 * Claude asks `run -p` for the fixed voice hint (`hint.ts`); the prompt is
 * unchanged. A start over the SSH door is not a voice start and never gets it.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { MESSAGE_MAX } from "../bridge/inbox.js";
import { findStart, keyHash, readStarts, TURN_INPUT_ENV, type PrintResult } from "../headless.js";
import { projectStart } from "../project-resolve.js";
import { withFileLockSync } from "../locks.js";
import { ROOT } from "../profiles.js";
import { loadProjects, ProjectError, type Project } from "../projects.js";
import type { ProviderId } from "../providers.js";
import type { Starter } from "../start-mode.js";
import { callerRefusal, startersHere } from "./deliver.js";
import { pickTarget, type TargetSession } from "./target.js";
import { CODEX_NO_HINT, VOICE_HINT, VOICE_HINT_ENV } from "./hint.js";
import { readVoiceSettings, type VoiceSettings } from "./settings.js";

/** How long an announcement can be confirmed. */
export const VOICE_START_TTL_MS = 120_000;
/** A token minted a little in the future (clock skew) is still taken. */
const SKEW_MS = 5_000;
export const TOKEN = /^vs1\.([0-9a-z]{1,12})\.([0-9a-f]{16})\.([0-9a-f]{32})$/;

/** The agents `run -p` can start, with the words a person may say for them. */
export interface VoiceAgent {
  id: Extract<ProviderId, "claude" | "codex">;
  labels: string[];
}
export const VOICE_AGENTS: readonly VoiceAgent[] = [
  { id: "claude", labels: ["claude", "claude code"] },
  { id: "codex", labels: ["codex", "openai codex"] },
];

export interface VoiceStartRequest {
  project: string;
  agent?: string;
  prompt: string;
  confirm?: string;
}

/** The start choice's answer for a provider in a folder (commands/routing.ts resolveDir's shape). */
export interface AccountPick {
  name: string | null;
  blocked?: string;
  ask?: string[];
}

export interface HeadlessChild {
  done: Promise<{ code: number | null; stdout: string; stderr?: string }>;
}

export interface VoiceStartDeps {
  projects?: () => Project[];
  agents?: readonly VoiceAgent[];
  account?: (provider: VoiceAgent["id"], cwd: string) => AccountPick;
  startedBy?: () => Starter[] | null;
  now?: () => number;
  runner?: { headless(argv: string[], o: { cwd: string; stdin: string; env: Record<string, string> }): HeadlessChild };
  startsFile?: string;
  /** The issued-token store; <root>/voice/start-tokens.json by default. */
  tokensFile?: string;
  /** The voice settings, read at each step; <root>/voice/settings.json by default. */
  settings?: () => VoiceSettings;
}

/** A start's place and agent, resolved from what was said; shared with the SSH door's start (remote-door.ts). */
export interface Resolved {
  project: Project;
  folder: string;
  agent: VoiceAgent["id"];
  account: string;
}

type Candidate = { id: string; name: string };
const base = { v: 1 as const, op: "voice.start" as const };

/** 3.10: what a voice start says about the voice hint. `hint` is the sentence it gives; `hintSkipped` why none although the setting is on. */
interface HintFields {
  hint?: string;
  hintSkipped?: string;
}

function hintFor(agent: VoiceAgent["id"], d: VoiceStartDeps): HintFields {
  if (!(d.settings ?? (() => readVoiceSettings(ROOT)))().hint) return {};
  return agent === "claude" ? { hint: VOICE_HINT } : { hintSkipped: CODEX_NO_HINT };
}

export type VoiceStartResult =
  | (typeof base & HintFields & { status: "announced"; project: Candidate; folder: string; agent: VoiceAgent["id"]; account: string; token: string; expiresAt: string })
  | (typeof base & { status: "question"; ask: "project" | "agent" | "account"; candidates: Candidate[]; reason: string })
  | (typeof base & { status: "refused"; reason: string })
  | (typeof base & HintFields & { status: "started"; key: string | null; replay: boolean; project?: Candidate; folder?: string; agent?: string; account?: string; result: PrintResult | null })
  | (typeof base & { status: "failed"; key: string | null; reason: string })
  | (typeof base & { status: "pending"; key: string | null; reason: string });

const refused = (reason: string): VoiceStartResult => ({ ...base, status: "refused", reason });
const question = (ask: "project" | "agent" | "account", candidates: Candidate[], reason: string): VoiceStartResult => ({ ...base, status: "question", ask, candidates, reason });

function defaultAccount(provider: VoiceAgent["id"], cwd: string): Promise<AccountPick> {
  return import("../commands/routing.js").then((m) => m.resolveDir(provider, false, cwd));
}

/**
 * The spoken project, agent and account, against the known projects only: a
 * unique match, a question, or a refusal. The SSH door's start reuses it.
 */
export async function resolveStart(req: Pick<VoiceStartRequest, "project" | "agent">, d: VoiceStartDeps): Promise<Resolved | VoiceStartResult> {
  const spoken = req.project.trim();
  if (!spoken) return refused("say which project to start in");
  const active = (d.projects ?? loadProjects)().filter((p) => !p.archived);
  const asTarget = (p: Project): TargetSession => ({ key: p.id, name: p.name, project: p.name, waiting: false });
  const pick = pickTarget(spoken, { sessions: active.map(asTarget) });
  if ("ask" in pick) {
    const cands = pick.ask.map((id) => active.find((p) => p.id === id)!).map((p) => ({ id: p.id, name: p.name }));
    return question("project", cands, `"${spoken}" fits ${cands.length} projects: ${cands.map((c) => c.name).join(", ")}; which one?`);
  }
  if ("none" in pick) return refused(`no known project is called "${spoken}"; a voice start goes only into a project Agent Nexus knows (agent-nexus project list)`);
  const project = active.find((p) => p.id === pick.target)!;
  let folder: string;
  try {
    folder = projectStart(project).cwd;
  } catch (err) {
    if (err instanceof ProjectError) return refused(err.message);
    throw err;
  }

  const agents = d.agents ?? VOICE_AGENTS;
  let agent: VoiceAgent["id"];
  if (req.agent !== undefined && req.agent.trim()) {
    const a = pickTarget(req.agent, { sessions: agents.map((x) => ({ key: x.id, name: x.labels[0] ?? x.id, project: x.labels.join(" "), waiting: false })) });
    if ("ask" in a) return question("agent", a.ask.map((id) => ({ id, name: id })), `"${req.agent}" fits ${a.ask.join(" and ")}; which one?`);
    if ("none" in a) return refused(`"${req.agent}" is not an agent a voice start can start (${agents.map((x) => x.id).join(", ")})`);
    agent = a.target as VoiceAgent["id"];
  } else {
    const preset = project.startDefaults?.tool;
    const known = agents.find((x) => x.id === preset);
    if (!known) return question("agent", agents.map((x) => ({ id: x.id, name: x.id })), `which agent starts in ${project.name}?`);
    agent = known.id;
  }

  const acct = await (d.account ? d.account(agent, folder) : defaultAccount(agent, folder));
  if (acct.blocked) return refused(`not starting ${agent} in ${project.name} — ${acct.blocked}`);
  if (acct.ask && acct.ask.length > 1) return question("account", acct.ask.map((n) => ({ id: `${agent}/${n}`, name: n })), `which ${agent} account starts in ${project.name}?`);
  if (!acct.name) return refused(`no ${agent} account to start on`);
  return { project, folder, agent, account: acct.name };
}

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

const boundOf = (issued: string, nonce: string, r: Resolved, prompt: string): string => sha(["agent-nexus voice start", issued, nonce, r.project.id, r.folder, r.agent, r.account, sha(prompt)].join("\u0000"));

const mac = (issued: string, nonce: string, r: Resolved, prompt: string): string => boundOf(issued, nonce, r, prompt).slice(0, 32);

export function tokensFile(root: string = ROOT): string {
  return path.join(root, "voice", "start-tokens.json");
}

interface IssuedToken {
  /** sha256 of the token. */
  hash: string;
  /** sha256 of what the token was minted for. */
  bound: string;
  /** Epoch ms after which it can no longer be confirmed. */
  until: number;
}

/** <file>'s folder, created when missing; refused when it is a symlink, so the store stays where it is named. */
function tokensDir(file: string): string {
  const dir = path.dirname(file);
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  let st: fs.Stats | undefined;
  try {
    st = fs.lstatSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  if (st?.isSymbolicLink()) throw new Error(`${dir} is a symlink; the voice start store stays inside the root`);
  if (st && !st.isDirectory()) throw new Error(`${dir} is not a folder`);
  if (!st) fs.mkdirSync(dir, { mode: 0o700 });
  return dir;
}

function readTokens(file: string, now: number): IssuedToken[] {
  let o: { v?: unknown; tokens?: unknown };
  try {
    o = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  if (!o || o.v !== 1 || !Array.isArray(o.tokens)) return [];
  return (o.tokens as IssuedToken[]).filter((t) => t && typeof t.hash === "string" && typeof t.bound === "string" && typeof t.until === "number" && t.until >= now);
}

/**
 * Reads, prunes the expired, applies `change`, and writes back atomically, under
 * the store's lock. The clock is read inside the lock, so `change` sees the time
 * at which it decides.
 */
function updateTokens<T>(file: string, clock: () => number, change: (tokens: IssuedToken[], now: number) => T): T {
  tokensDir(file);
  return withFileLockSync(file, () => {
    const now = clock();
    const tokens = readTokens(file, now);
    const out = change(tokens, now);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ v: 1, tokens })}\n`, { mode: 0o600, flag: "wx" });
    try {
      fs.renameSync(tmp, file);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    return out;
  });
}

function readStartRow(file: string, token: string, now: number) {
  let text: string | null = null;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  return findStart(readStarts(text), keyHash(token), now);
}

/** The first start of a token, as its receipt; null when the token started nothing yet. */
export function replayOf(file: string, token: string, now: number): VoiceStartResult | null {
  const row = readStartRow(file, token, now);
  if (!row) return null;
  if (row.status === "failed") return { ...base, status: "failed", key: row.key, reason: `this announcement's start failed at ${row.at}; announce again to try once more` };
  if (row.status === "accepted") return { ...base, status: "pending", key: row.key, reason: `this announcement's start began at ${row.at} and has not ended, or its end was not recorded; check the session list before starting again` };
  const [agent, account] = row.key?.split("/") ?? [];
  return { ...base, status: "started", key: row.key, replay: true, ...(agent ? { agent } : {}), ...(account ? { account } : {}), result: null };
}

function parseResult(stdout: string): PrintResult | null {
  const lines = stdout.split(/\r?\n/).filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const o = JSON.parse(lines[i]!) as PrintResult;
      if (o && o.v === 1 && o.op === "print" && typeof o.status === "string") return o;
    } catch {
      // not the result line
    }
  }
  return null;
}

const lastLine = (s: string | undefined): string => (s ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop()?.slice(0, 400) ?? "";

export async function voiceStart(req: VoiceStartRequest, d: VoiceStartDeps = {}): Promise<VoiceStartResult> {
  const caller = callerRefusal((d.startedBy ?? startersHere)());
  if (caller) return refused(caller);
  if (!req.prompt.trim()) return refused("a voice start needs a first prompt: say what the session should do");
  if (req.prompt.length > MESSAGE_MAX) return refused(`the first prompt is too long (at most ${MESSAGE_MAX} characters)`);
  const clock = d.now ?? Date.now;
  const now = clock();

  if (req.confirm === undefined) {
    const r = await resolveStart(req, d);
    if ("op" in r) return r;
    const issued = now.toString(36);
    const nonce = crypto.randomBytes(8).toString("hex");
    const token = `vs1.${issued}.${nonce}.${mac(issued, nonce, r, req.prompt)}`;
    const until = now + VOICE_START_TTL_MS;
    updateTokens(d.tokensFile ?? tokensFile(), () => now, (tokens) => tokens.push({ hash: sha(token), bound: boundOf(issued, nonce, r, req.prompt), until }));
    return { ...base, status: "announced", project: { id: r.project.id, name: r.project.name }, folder: r.folder, agent: r.agent, account: r.account, token, expiresAt: new Date(until).toISOString(), ...hintFor(r.agent, d) };
  }

  const m = TOKEN.exec(req.confirm);
  if (!m) return refused("that is not a voice start token; announce the start first");
  const [, issued, nonce, sum] = m as unknown as [string, string, string, string];
  const file = d.startsFile ?? (await import("../commands/headless.js")).startsFile();
  const first = replayOf(file, req.confirm, now);
  if (first) return first;
  const at = parseInt(issued, 36);
  if (!(now - at <= VOICE_START_TTL_MS)) return refused("the announcement expired (it holds for 2 minutes); announce the start again");
  if (at - now > SKEW_MS) return refused("that token is dated in the future; announce the start again");
  const store = d.tokensFile ?? tokensFile();
  const hash = sha(req.confirm);
  if (!readTokens(store, now).some((t) => t.hash === hash)) return refused("that token was not announced here, or it was already used; announce the start again");
  const r = await resolveStart(req, d);
  if ("op" in r) return r;
  const bound = boundOf(issued, nonce, r, req.prompt);
  if (bound.slice(0, 32) !== sum) return refused("what would start changed since it was announced (project, folder, agent, account or prompt); announce the start again");
  // Used up before the start runs: two confirms of one token never both start.
  const taken = updateTokens(store, clock, (tokens, t): "taken" | "expired" | "gone" => {
    if (t - at > VOICE_START_TTL_MS) return "expired";
    const i = tokens.findIndex((x) => x.hash === hash && x.bound === bound);
    if (i < 0) return "gone";
    tokens.splice(i, 1);
    return "taken";
  });
  if (taken === "expired") return refused("the announcement expired (it holds for 2 minutes); announce the start again");
  if (taken === "gone") return replayOf(file, req.confirm, now) ?? refused("that token was not announced here, or it was already used; announce the start again");

  return runResolvedStart(r, req.prompt, req.confirm, "voice", d, file);
}

/**
 * Starts `r` through `run -p` with `key` as its idempotency key and `label` as
 * the first turn's input (never typed, never seen). A key that already started
 * answers with the first start. Shared by `voice start --confirm` and the SSH
 * door's `session.start`.
 */
export async function runResolvedStart(r: Resolved, prompt: string, key: string, label: "voice" | "remote", d: VoiceStartDeps, file: string): Promise<VoiceStartResult> {
  const runner = d.runner ?? (await import("../link/act-runner.js")).selfActRunner;
  const argv = ["run", "-p", "-", r.account, "--provider", r.agent, "--cwd", r.folder, "--idempotency-key", key, "--output-format", "json"];
  // 3.10: only a voice start gets the hint, as a flag without text beside the turn label; the prompt stays the person's own words.
  const hint: HintFields = label === "voice" ? hintFor(r.agent, d) : {};
  let out: { code: number | null; stdout: string; stderr?: string };
  try {
    out = await runner.headless(argv, { cwd: r.folder, stdin: prompt, env: { [TURN_INPUT_ENV]: label, ...(hint.hint ? { [VOICE_HINT_ENV]: "1" } : {}) } }).done;
  } catch (err) {
    return { ...base, status: "failed", key: null, reason: `the start could not be run: ${(err as Error).message}` };
  }
  const now = (d.now ?? Date.now)();
  const result = parseResult(out.stdout);
  if (!result) return { ...base, status: "failed", key: null, reason: lastLine(out.stderr) || `the start ended without a result (exit ${out.code ?? "by a signal"})` };
  if (result.status === "refused" && result.code === "duplicate_start") return replayOf(file, key, now) ?? { ...base, status: "pending", key: result.key, reason: result.reason ?? (label === "voice" ? "this token is already starting" : "this request id is already starting") };
  if (result.status === "refused" || result.status === "failed") return { ...base, status: "failed", key: result.key, reason: result.reason ?? "the start failed" };
  return { ...base, status: "started", key: result.key, replay: false, project: { id: r.project.id, name: r.project.name }, folder: r.folder, agent: r.agent, account: r.account, result, ...hint };
}
