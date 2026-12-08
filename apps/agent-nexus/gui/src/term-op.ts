/**
 * The embedded terminal's operations (src-tauri/src/pty.rs `TermOp`). The GUI
 * describes a terminal run as `agent-nexus` arguments; `termOp` reads them as
 * one of these operations, and Rust builds the arguments again from it. A run
 * that is no operation is refused here, before anything reaches Rust.
 */

import { CONTINUE_TEXT } from "./ipc.js";

export type TermProvider = "claude" | "codex" | "antigravity";
export type SignIn = { kind: "defaultBrowser" } | { kind: "browser"; id: string; isolated?: true };

export type TermOp =
  | { kind: "add" | "login"; profile: string; provider: TermProvider; signIn?: SignIn }
  | { kind: "run"; profile: string; provider: TermProvider; cwd?: string; model?: string; effort?: string; worktree?: true }
  | { kind: "takeover"; session: string; to: string; provider?: TermProvider; from?: string; keepSource?: true; stopSource?: true; continuePrompt?: true }
  | { kind: "resumeRun"; profile: string; provider: "claude" | "codex"; session: string; fork?: true; prompt?: string }
  | { kind: "handoffSeed"; to: string; provider: TermProvider; brief: string }
  | { kind: "compact"; target: string; clear?: true }
  | { kind: "tooling"; action: "install" | "upgrade"; tool: string }
  | { kind: "hostAttach"; key: string }
  | { kind: "sessionsResume"; key: string; how?: ResumeHow; to?: string; expectTarget?: ResumeTarget }
  | { kind: "agentsInstall"; id: string }
  | { kind: "openApp"; app: string; profile: string };

export type ResumeHow = "continue" | "fork" | "account" | "brief";
const RESUME_HOWS: readonly string[] = ["continue", "fork", "account", "brief"];
/** Where the preflight said the session would run; the plan the person confirmed. */
export type ResumeTarget = "same_cwd" | "worktree" | "new_worktree";
const RESUME_TARGETS: readonly string[] = ["same_cwd", "worktree", "new_worktree"];

const PROVIDERS: readonly string[] = ["claude", "codex", "antigravity"];

function provider(v: string | undefined): TermProvider {
  if (v === undefined || !PROVIDERS.includes(v)) throw new Error();
  return v as TermProvider;
}

/** Reads `flags` from `tail` in this order, each at most once; anything left over is not an operation. */
function flags(tail: readonly string[], spec: readonly (readonly [flag: string, value: boolean])[]): Map<string, string | true> {
  const out = new Map<string, string | true>();
  let i = 0;
  for (const [flag, value] of spec) {
    if (tail[i] !== flag) continue;
    if (value) {
      const v = tail[i + 1];
      if (v === undefined) throw new Error();
      out.set(flag, v);
      i += 2;
    } else {
      out.set(flag, true);
      i += 1;
    }
  }
  if (i !== tail.length) throw new Error();
  return out;
}

function str(m: Map<string, string | true>, flag: string): string | undefined {
  const v = m.get(flag);
  return typeof v === "string" ? v : undefined;
}

function parse(a: readonly string[]): TermOp {
  const n = a.length;
  switch (a[0]) {
    case "add":
    case "login": {
      if (a[2] !== "--provider" || !a[1]) break;
      const op: TermOp = { kind: a[0], profile: a[1], provider: provider(a[3]) };
      const rest = a.slice(4);
      if (rest.length === 2 && rest[0] === "--window" && rest[1] === "browser") return { ...op, signIn: { kind: "defaultBrowser" } };
      if ((rest.length === 2 || (rest.length === 3 && rest[2] === "--isolated")) && rest[0] === "--browser" && rest[1])
        return { ...op, signIn: { kind: "browser", id: rest[1], ...(rest.length === 3 ? { isolated: true as const } : {}) } };
      if (rest.length === 0) return op;
      break;
    }
    case "run": {
      const profile = a[1];
      if (!profile) break;
      const dash = a.indexOf("--");
      if (dash >= 0) {
        const tail = a.slice(dash + 1);
        if (dash === 2 && tail[0] === "--resume" && tail[1]) {
          const fork = tail[2] === "--fork-session";
          const rest = tail.slice(fork ? 3 : 2);
          if (rest.length > 1) break;
          return { kind: "resumeRun", profile, provider: "claude", session: tail[1], ...(fork ? { fork: true as const } : {}), ...(rest[0] !== undefined ? { prompt: rest[0] } : {}) };
        }
        if (dash === 4 && a[2] === "--provider" && a[3] === "codex" && tail[0] === "resume" && tail[1] && tail.length <= 3)
          return { kind: "resumeRun", profile, provider: "codex", session: tail[1], ...(tail[2] !== undefined ? { prompt: tail[2] } : {}) };
        break;
      }
      if (a[2] !== "--provider") break;
      const f = flags(a.slice(4), [["--cwd", true], ["--model", true], ["--effort", true], ["--worktree", false]]);
      const cwd = str(f, "--cwd");
      const model = str(f, "--model");
      const effort = str(f, "--effort");
      return { kind: "run", profile, provider: provider(a[3]), ...(cwd !== undefined ? { cwd } : {}), ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}), ...(f.has("--worktree") ? { worktree: true as const } : {}) };
    }
    case "takeover": {
      if (!a[1] || a[2] !== "--to" || !a[3]) break;
      const f = flags(a.slice(4), [["--provider", true], ["--from", true], ["--keep-source", false], ["--stop-source", false], ["--prompt", true]]);
      const prompt = str(f, "--prompt");
      if (prompt !== undefined && prompt !== CONTINUE_TEXT) break;
      const p = str(f, "--provider");
      const from = str(f, "--from");
      return {
        kind: "takeover",
        session: a[1],
        to: a[3],
        ...(p !== undefined ? { provider: provider(p) } : {}),
        ...(from !== undefined ? { from } : {}),
        ...(f.has("--keep-source") ? { keepSource: true as const } : {}),
        ...(f.has("--stop-source") ? { stopSource: true as const } : {}),
        ...(prompt !== undefined ? { continuePrompt: true as const } : {}),
      };
    }
    case "handoff":
      if (n === 8 && a[1] === "seed" && a[2] === "--to" && a[4] === "--provider" && a[6] === "--brief") return { kind: "handoffSeed", to: a[3]!, provider: provider(a[5]), brief: a[7]! };
      break;
    case "compact":
      if (n === 2) return { kind: "compact", target: a[1]! };
      // The clear dialog's answer replaces the CLI's `--force`: both flags or none.
      if (n === 4 && a[2] === "--clear" && a[3] === "--confirmed") return { kind: "compact", target: a[1]!, clear: true };
      break;
    case "tooling":
      if (n === 3 && (a[1] === "install" || a[1] === "upgrade")) return { kind: "tooling", action: a[1], tool: a[2]! };
      break;
    case "host":
      if (n === 3 && a[1] === "attach") return { kind: "hostAttach", key: a[2]! };
      break;
    case "sessions":
      if (a[1] === "resume" && a[n - 1] === "--yes") {
        let i = 3;
        let how: ResumeHow | undefined;
        let to: string | undefined;
        let expectTarget: ResumeTarget | undefined;
        if (a[i] === "--how" && RESUME_HOWS.includes(a[i + 1]!)) {
          how = a[i + 1] as ResumeHow;
          i += 2;
          // `--to` goes with "another account" and with nothing else; that way needs it.
          if (how === "account") {
            if (a[i] !== "--to" || a[i + 1] === undefined) break;
            to = a[i + 1];
            i += 2;
          }
        }
        if (a[i] === "--expect-target" && RESUME_TARGETS.includes(a[i + 1]!)) {
          expectTarget = a[i + 1] as ResumeTarget;
          i += 2;
        }
        if (i === n - 1) return { kind: "sessionsResume", key: a[2]!, ...(how !== undefined ? { how } : {}), ...(to !== undefined ? { to } : {}), ...(expectTarget !== undefined ? { expectTarget } : {}) };
      }
      break;
    case "agents":
      if (n === 3 && a[1] === "install") return { kind: "agentsInstall", id: a[2]! };
      break;
    case "open":
      if (n === 3) return { kind: "openApp", app: a[1]!, profile: a[2]! };
      break;
  }
  throw new Error();
}

/** The operation `agent-nexus <args>` is, or an error naming the run. */
export function termOp(args: readonly string[]): TermOp {
  try {
    return parse(args);
  } catch {
    throw new Error(`The app's terminal does not run "agent-nexus ${args.join(" ")}".`);
  }
}
