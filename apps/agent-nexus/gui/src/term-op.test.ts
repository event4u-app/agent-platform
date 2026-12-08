import { describe, expect, it, vi } from "vitest";
import casesJson from "../src-tauri/term-ops.cases.json?raw";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async () => 1) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));

import { termOp } from "./term-op.js";
import { tauriBackend } from "./terminal.js";
import { CONTINUE_TEXT, compactArgs, handoffSeedArgs, loginArgs, reloginArgs, sessionArgs, takeoverArgs } from "./ipc.js";
import { resumeArgs } from "./vm/switch-requests.js";
import { updateRun } from "./redesign/screens/update-sheet.js";
import { terminalRun } from "./redesign/screens/terminal-sheet.js";

const cases = JSON.parse(casesJson) as { valid: { op: unknown; argv: string[] }[] };

describe("the embedded terminal runs typed operations", () => {
  it("reads every operation's argument list as exactly that operation (Rust builds the same list back: pty.rs op_tests)", () => {
    expect(cases.valid.length).toBeGreaterThan(10);
    for (const c of cases.valid) expect(termOp(c.argv), c.argv.join(" ")).toEqual(c.op);
  });

  it("refuses a run that is no operation", () => {
    for (const args of [
      ["uninstall", "--force"],
      ["run", "work", "--", "--dangerously-skip-permissions"],
      ["run", "work", "--provider", "claude", "--worktree", "--cwd", "/x"],
      ["run", "work", "--provider", "claude", "--yolo"],
      ["takeover", "s-1", "--to", "home", "--prompt", "rm -rf ~"],
      ["add", "work", "--provider", "claude", "--browser"],
      ["tooling", "uninstall", "claude"],
      ["handoff", "seed", "--to", "home", "--provider", "claude"],
      ["gui"],
      [],
    ])
      expect(() => termOp(args), args.join(" ")).toThrow(/does not run/);
  });

  it("every terminal run the GUI builds is an operation", () => {
    const runs: string[][] = [
      loginArgs("claude", "work"),
      loginArgs("codex", "work", "default"),
      loginArgs("claude", "work", "chrome"),
      loginArgs("claude", "work", "chrome", true),
      loginArgs("claude", "work", "agent-switch"),
      reloginArgs("claude", "work", "brave", true),
      reloginArgs("codex", "work", "default"),
      sessionArgs("claude", "work"),
      sessionArgs("codex", "work", "/Users/me/a b"),
      sessionArgs("claude", "work", "/x", { model: "opus", effort: "high", worktree: true }),
      takeoverArgs("s-1", "home"),
      takeoverArgs("s-1", "home", true, "codex"),
      handoffSeedArgs("claude", "home", "/x/brief.md"),
      compactArgs("work"),
      compactArgs("claude/work/s-1", { clear: true }),
      // v3 adapter (actions.ts) and the legacy view model (vm/actions.ts)
      ["takeover", "s-1", "--to", "home", "--provider", "claude", "--stop-source", "--prompt", CONTINUE_TEXT],
      ["takeover", "s-1", "--to", "home", "--provider", "codex", "--prompt", CONTINUE_TEXT],
      ["takeover", "s-1", "--to", "home", "--provider", "claude", "--from", "work", "--prompt", CONTINUE_TEXT],
      ["compact", "claude/work/s-1"],
      sessionArgs("codex", "work"),
      ["sessions", "resume", "claude/work/s-1", "--yes"],
      ["agents", "install", "gemini"],
      updateRun("claude", "install").args,
      updateRun("agent-config", "update").args,
      terminalRun({ kind: "terminal", toolId: "agent-config", action: "install" }).args,
      terminalRun({ kind: "terminal", toolId: "codex", action: "update" }).args,
      // the resume commands a finished switch request names (CLI link/execute.ts, commands/takeover.ts)
      resumeArgs("agent-nexus handoff seed --to home --provider claude --brief '/Users/me/.agent-switch/briefs/b 1.md'")!,
      resumeArgs("agent-nexus run home -- '--resume' 's-1' '--fork-session' 'Continue where you left off.'")!,
      resumeArgs("agent-nexus run home -- '--resume' 's-1'")!,
      resumeArgs("agent-nexus run home --provider codex -- 'resume' 's-1' 'Continue where you left off.'")!,
      resumeArgs("agent-nexus open claude-desktop home")!,
    ];
    for (const args of runs) expect(() => termOp(args), args.join(" ")).not.toThrow();
  });

  it("the backend sends Rust the operation, never an argument list", async () => {
    invoke.mockClear();
    await tauriBackend.open(["run", "work", "--provider", "claude"], 24, 80, () => {});
    expect(invoke).toHaveBeenCalledTimes(1);
    const [cmd, payload] = invoke.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(cmd).toBe("term_open");
    expect(payload.op).toEqual({ kind: "run", profile: "work", provider: "claude" });
    expect(payload).not.toHaveProperty("args");
  });

  it("a run that is no operation never reaches Rust", async () => {
    invoke.mockClear();
    await expect(tauriBackend.open(["uninstall", "--force"], 24, 80, () => {})).rejects.toThrow(/does not run/);
    expect(invoke).not.toHaveBeenCalled();
  });
});
