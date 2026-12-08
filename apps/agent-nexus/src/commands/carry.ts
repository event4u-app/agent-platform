/**
 * `agent-nexus carry <session> [--prepare --kind handoff|note|none] [--json]`
 * (road-to-a-window-that-keeps-its-conversation Phase 4).
 *
 * Without --prepare: the plan, read-only — the ladder with a reason per step, the step chosen,
 * the pins with their token counts and whether each fits the budget. With --prepare: the chosen
 * step's side effects (agent-config's generator, or the note's 0600 file) and the `BridgeCarry`
 * object the window hands to the bridge's `clear`, printed as JSON. Nexus reads nothing back
 * from the generator and writes no summary. Pins are read from the transcripts only to count
 * them and to copy them verbatim into the note; their text is never stored.
 */

import { spawnSync as nodeSpawnSync } from "node:child_process";
import * as fs from "node:fs";

import {
  carryLadder,
  PIN_BUDGET_TOKENS,
  planPins,
  prepareCarry,
  type BridgeCarry,
  type CarryKind,
  type CarryRunner,
  type PlannedPin,
  type LadderStep,
} from "../carry.js";
import { sessionAgentConfigEnv } from "../agent-config-root.js";
import { handoffDir } from "../handoff.js";
import { listPins, messageTokens } from "../pins.js";
import { configDir, die, listProfiles, ROOT } from "../profiles.js";
import { readClearedEdges } from "../conversation-edges.js";
import { readContext } from "../telemetry.js";
import { readClaudeTranscript } from "../timeline/claude.js";
import { checkTooling, toolingSearchPath } from "../tooling.js";
import { Store, storeFile } from "../store/store.js";
import { StoreUnavailable } from "../store/driver.js";
import { conversationOf, type ClearedEdge } from "../vendor/agent-core/index.js";
import { planSpawn } from "../vendor/agent-sdk/spawn.js";
import { findTarget, type Target } from "./bridge.js";
import { resolveSession } from "./library.js";

/** Everything the commands read or run, so tests supply it. */
export interface CarryEnv {
  store: Store;
  /** The recorded clears of the account `key` is in. */
  edges: (key: string) => ClearedEdge[];
  target: (key: string) => Target | { error: string };
  /** The user and assistant messages of one session's transcript, id to text; null when it cannot be read. */
  messages: (key: string) => Map<string, string> | null;
  /** Tokens in the session's context now; null when unknown. */
  contextTokens: (t: Target) => number | null;
  agentConfigBin: () => string | null;
  run: CarryRunner;
  handoffDir: (t: Target) => string;
  agentEnv: (t: Target) => Record<string, string>;
}

const GENERATOR_TIMEOUT_MS = 30_000;

/** What the generator runner reads of the machine; the defaults are this process's, tests inject them. */
export interface GeneratorMachine {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  isFile: (p: string) => boolean;
  spawnSync: (command: string, args: readonly string[], o: Record<string, unknown>) => { status: number | null; stderr?: string | null; error?: Error };
}

const isFile = (p: string): boolean => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/**
 * agent-config's generator, run in the session's folder. Never more than one quiet, bounded
 * process, and never through `shell: true`: on Windows a `.cmd` shim goes through `cmd.exe /d /s /c`
 * with its path quoted and every argument escaped (the agent-sdk's `planSpawn`), so a resolved path
 * under `C:\Users\Jane Doe\...` stays one program.
 */
export function generatorRunner(m: GeneratorMachine = { platform: process.platform, env: process.env, isFile, spawnSync: nodeSpawnSync as unknown as GeneratorMachine["spawnSync"] }): CarryRunner {
  return (bin, args, o) => {
    const env = { ...m.env, ...o.env, PATH: toolingSearchPath(), GIT_TERMINAL_PROMPT: "0" };
    const plan = planSpawn(bin, args, { platform: m.platform, env, node: process.execPath, isFile: m.isFile });
    if (plan.error !== undefined) return { status: 1, stderr: plan.error };
    const r = m.spawnSync(plan.command, plan.args, {
      cwd: o.cwd,
      encoding: "utf8",
      timeout: GENERATOR_TIMEOUT_MS,
      env,
      windowsHide: true,
      windowsVerbatimArguments: plan.verbatim,
      stdio: ["ignore", "ignore", "pipe"],
    });
    return r.error || r.status === null ? null : { status: r.status, stderr: r.stderr ?? "" };
  };
}

/** The message texts of one Claude transcript, by id. */
export function transcriptMessages(file: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of readClaudeTranscript(file).events) if (e.t === "message") out.set(e.id, e.text);
  return out;
}

export async function openStoreOrDie(): Promise<Store> {
  try {
    return await Store.open(storeFile(ROOT));
  } catch (err) {
    if (err instanceof StoreUnavailable) die(`pins and carry-over need the event store: ${err.message}`);
    throw err;
  }
}

/** The environment of the real commands over `store`. */
export function realEnv(store: Store): CarryEnv {
  const cache = new Map<string, Map<string, string> | null>();
  return {
    store,
    edges: (key) => {
      const [provider, account] = key.split("/");
      return provider && account && listProfiles(provider as "claude").includes(account) ? readClearedEdges(provider, [account]) : [];
    },
    target: (key) => findTarget(key),
    messages: (key) => {
      if (!cache.has(key)) {
        // The part asked for, never followed to the tip: a pin names the part its message sits in (R3).
        let m: Map<string, string> | null = null;
        try {
          const part = resolveSession(key, { part: true });
          if (part?.key.startsWith("claude/") && part.files.transcript) m = transcriptMessages(part.files.transcript);
        } catch {
          m = null;
        }
        cache.set(key, m);
      }
      return cache.get(key)!;
    },
    contextTokens: (t) => (t.transcript && (t.provider === "claude" || t.provider === "codex") ? (readContext(t.provider, t.transcript)?.contextTokens ?? null) : null),
    agentConfigBin: () => {
      const s = checkTooling({ ids: ["agent-config"] })[0];
      return s?.present ? (s.path ?? "agent-config") : null;
    },
    run: generatorRunner(),
    handoffDir: (t) => handoffDir(configDir(t.provider, t.account)),
    agentEnv: (t) => sessionAgentConfigEnv(t.provider, t.account),
  };
}

export interface CarryPlan {
  ladder: LadderStep[];
  chosen: CarryKind;
  pins: PlannedPin[];
  budget: { tokens: number; used: number };
}

interface Resolved {
  tip: Target;
  root: string;
}

function resolve(key: string, env: CarryEnv): Resolved {
  const conv = conversationOf(key, env.edges(key));
  const t = env.target(conv.tip);
  if ("error" in t) throw new Error(t.error);
  return { tip: t, root: conv.root };
}

function plannedPins(root: string, env: CarryEnv): PlannedPin[] {
  const pins = listPins(env.store, root).map((p) => {
    const text = env.messages(p.key)?.get(p.id);
    return { id: p.id, key: p.key, tokens: text === undefined ? null : messageTokens(text) };
  });
  return planPins(pins, PIN_BUDGET_TOKENS).pins;
}

/** The plan for clearing the conversation `key` is a part of. Read-only. */
export function carryPlan(key: string, env: CarryEnv): CarryPlan {
  const { tip, root } = resolve(key, env);
  const { ladder, chosen } = carryLadder({ provider: tip.provider, agentConfig: env.agentConfigBin() !== null, cwd: tip.cwd || null });
  const pins = plannedPins(root, env).map((p) => {
    // The first characters, for this plan's display only: the store keeps references, never text.
    const text = p.missing ? undefined : env.messages(p.key)?.get(p.id);
    return text === undefined ? p : { ...p, label: text.slice(0, 60) };
  });
  return { ladder, chosen, pins, budget: { tokens: PIN_BUDGET_TOKENS, used: pins.reduce((n, p) => n + (p.fits ? p.tokens : 0), 0) } };
}

/** Do the side effects of `kind` and return the carry for the bridge. Throws one plain sentence when the step cannot be used. */
export function carryPrepare(key: string, kind: CarryKind, env: CarryEnv): BridgeCarry {
  const { tip, root } = resolve(key, env);
  const bin = env.agentConfigBin();
  const step = carryLadder({ provider: tip.provider, agentConfig: bin !== null, cwd: tip.cwd || null }).ladder.find((s) => s.kind === kind)!;
  if (!step.available) throw new Error(step.reason);
  const planned = plannedPins(root, env);
  const texts = planned.filter((p) => p.fits).map((p) => ({ id: p.id, text: env.messages(listPins(env.store, root).find((x) => x.id === p.id)!.key)!.get(p.id)! }));
  return prepareCarry(
    kind,
    {
      key: tip.key,
      root,
      provider: tip.provider,
      account: tip.account,
      sessionId: tip.sessionId ?? tip.key.split("/")[2]!,
      cwd: tip.cwd || null,
      contextTokens: env.contextTokens(tip),
      handoffDir: kind === "note" ? env.handoffDir(tip) : "",
      env: env.agentEnv(tip),
    },
    texts,
    { run: env.run, agentConfigBin: bin },
  );
}

const KINDS: readonly string[] = ["handoff", "note", "none"];
const USAGE = "usage: agent-nexus carry <session> [--json] | carry <session> --prepare --kind handoff|note|none --json";

export async function cmdCarry(key: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  if (!key) die(USAGE);
  if (flags.prepare && (typeof flags.kind !== "string" || !KINDS.includes(flags.kind))) die(USAGE);
  const store = await openStoreOrDie();
  try {
    const env = realEnv(store);
    if (flags.prepare) return void console.log(JSON.stringify(carryPrepare(key, flags.kind as CarryKind, env)));
    const plan = carryPlan(key, env);
    if (flags.json) return void console.log(JSON.stringify(plan));
    console.log("What a clear carries over:");
    for (const s of plan.ladder) console.log(`  ${s.kind === plan.chosen ? "*" : " "} ${s.kind}${s.available ? "" : " (not available)"}: ${s.reason}${s.cost ? ` — costs ${s.cost}` : ""}`);
    console.log(plan.pins.length === 0 ? "No pinned messages." : `Pinned messages (${plan.budget.used} of ${plan.budget.tokens} tokens):`);
    for (const p of plan.pins) console.log(`  ${p.id}  ${p.tokens} tokens  ${p.missing ? "not found in its transcript" : p.fits ? "fits" : "does not fit"}`);
  } catch (err) {
    die((err as Error).message);
  } finally {
    store.close();
  }
}
