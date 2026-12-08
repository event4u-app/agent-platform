/** The window's action labels and toasts built in actions.ts go through t(): every
 *  scenario is run in English and in German and no German text may equal its English
 *  twin or carry English words (AGENTS.md § Languages). The tsx lint does not read
 *  .ts files, so this is what keeps actions.ts honest. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";

import type { SessionRow } from "../../transforms.js";
import { setLangForTests } from "../../i18n/index.js";
import type { NeedItem } from "../needs.js";
import type { V3Action } from "../window.js";
import { cleanupToast, dispatchV3, type DispatchDeps, type DispatchIpc } from "./actions.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const row = (id: string): SessionRow => ({ provider: "claude", profile: "work", sessionId: id, projectDir: "-r", cwd: "/r", mtimeMs: 0, live: true });
const boom = () => vi.fn(async () => {
  throw new Error("boom");
});
const plan = {
  branch: "feat/x", head: "aaaaaaa1", base: "main", baseRemote: "origin", bases: ["main"], remote: "origin", ref: "refs/heads/feat/x",
  pushUrl: "git@github.com:o/r.git", repo: "o/r", upstream: null, setsUpstream: true, ahead: 2, title: "feat: x", uncommitted: 1, existing: null, problem: null,
};

/** Every string a scenario shows: toast texts, dialog titles/bodies/buttons, terminal and prompt titles. */
function shown(calls: unknown[][]): string[] {
  const out: string[] = [];
  for (const [o] of calls) {
    if (!o || typeof o !== "object") continue;
    const r = o as Record<string, unknown>;
    for (const k of ["text", "title", "confirm", "body"]) if (typeof r[k] === "string") out.push(r[k] as string);
    const run = r.run as { title?: unknown } | undefined;
    if (run && typeof run.title === "string") out.push(run.title);
  }
  return out;
}

async function play(lang: "en" | "de", a: V3Action, opts: { confirm?: boolean; submit?: boolean; clipboard?: boolean } = {}): Promise<string[]> {
  setLangForTests(lang);
  const ipc = new Proxy({} as DispatchIpc, { get: (_t, name) => (name === "prCreatePlan" ? vi.fn(async () => plan) : name === "prCreate" ? vi.fn(async () => "https://x/pull/1") : boom()) });
  const rows = new Map<string, SessionRow>([["claude/work/a", row("a")], ["claude/work/h", row("h")]]);
  const open = vi.fn();
  const toast = vi.fn();
  const prompt = vi.fn();
  const d: DispatchDeps = {
    ipc,
    act: { rebind: boom(), armRebind: boom(), refreshUsage: boom(), setDefault: boom() } as never,
    open, toast, prompt,
    openUrl: vi.fn(), refresh: vi.fn(), rows: () => rows,
    needs: () => [{ id: "n1", kind: "limit", subject: "claude/work", who: "w", what: "x", verb: "v", since: "", version: "" } as NeedItem],
    hosted: (k) => k === "claude/work/h" || k === "codex/work/c",
    setAppearance: vi.fn(), setFocusTerminal: vi.fn(),
    ...(opts.clipboard ? { copyText: boom() } : {}),
  };
  await dispatchV3(a, d);
  await new Promise((r) => setTimeout(r, 0));
  if (opts.confirm) {
    const c = open.mock.calls.map((x) => x[0]).find((o) => o?.onConfirm);
    await c?.onConfirm();
    await new Promise((r) => setTimeout(r, 0));
  }
  if (opts.submit) {
    await (prompt.mock.calls[0]?.[0] as { onSubmit: (v: string) => void }).onSubmit("x");
    await new Promise((r) => setTimeout(r, 0));
  }
  return [...shown(open.mock.calls), ...shown(toast.mock.calls), ...shown(prompt.mock.calls)];
}

const sess = "claude/work/a";
const hosted = "claude/work/h";
const SCENARIOS: [string, V3Action, { confirm?: boolean; submit?: boolean; clipboard?: boolean }?][] = [
  ["away", { type: "away" }],
  ["need-later", { type: "need-later", id: "n1" }],
  ["needs-later-all", { type: "needs-later-all" }],
  ["keep-account", { type: "keep-account", account: "work" }],
  ["end", { type: "end", key: hosted }],
  ["batch pin", { type: "batch", op: "onPin", keys: [sess] }],
  ["batch archive", { type: "batch", op: "onArchive", keys: [sess] }],
  ["batch clean dialog", { type: "batch", op: "onClean", keys: [sess, hosted] }],
  ["batch clean run", { type: "batch", op: "onClean", keys: [sess] }, { confirm: true }],
  ["batch end none hosted", { type: "batch", op: "onEnd", keys: [sess] }],
  ["batch end dialog", { type: "batch", op: "onEnd", keys: [hosted] }, { confirm: true }],
  ["clean-up", { type: "clean-up" }, { confirm: true }],
  ["open-in focus", { type: "open-in", key: sess, pick: { kind: "focus" } }],
  ["open-in attach", { type: "open-in", key: sess, pick: { kind: "attach" } }],
  ["open-in default", { type: "open-in", key: sess, pick: { kind: "default" } }],
  ["open-in pr as account", { type: "open-in", key: sess, pick: { kind: "target", target: "t" } }],
  ["set-model", { type: "set-model", key: hosted, model: "opus" }],
  ["set-thinking", { type: "set-thinking", key: hosted, level: "high" }],
  ["set-model codex", { type: "set-model", key: "codex/work/c", model: "gpt" }],
  ["set-thinking codex", { type: "set-thinking", key: "codex/work/c", level: "high" }],
  ...(["rollback", "shelve", "stash", "snapshot", "stash-apply", "stash-pop", "stash-drop", "unshelve", "shelf-drop"] as const).map((op) => [`changes ${op}`, { type: "changes", key: sess, op, files: [], message: "", ref: "r", id: "i" } as unknown as V3Action] as [string, V3Action]),
  ["account refresh", { type: "account", op: "refresh" }],
  ["end-lease", { type: "end-lease", borrower: "work" }],
  ["auto-keep", { type: "library", op: "auto-keep", value: true }],
  ["library pin", { type: "library", op: "pin", key: sess, value: true }],
  ["library archive", { type: "library", op: "archive", key: sess, value: true }],
  // A plain resume only opens the Resume dialog, which brings its own text; the vault one can still toast here.
  ["library resume vault", { type: "library", op: "resume", key: sess, fromVault: true }],
  ["launch dismiss", { type: "launch", op: "dismiss", id: "l" }],
  ["open-default", { type: "open-default", target: "code" }],
  ["open-terminal", { type: "open-terminal", id: "iterm" }],
  ["agent on", { type: "agent-enabled", id: "a", value: true }],
  ["agent off", { type: "agent-enabled", id: "a", value: false }],
  ["remote-rc", { type: "remote-rc", account: "work", value: true }],
  ["remote-ssh", { type: "remote-ssh", value: true }],
  ["terminal-sync on", { type: "terminal-sync", value: true }],
  ["terminal-sync off", { type: "terminal-sync", value: false }],
  ["agent-install", { type: "agent-install", id: "gemini" }],
  ["restart-engine", { type: "restart-engine" }],
  ["create-pr dialog", { type: "create-pr", key: sess }, { confirm: true }],
  ["session rename", { type: "session-menu", key: sess, item: "Rename…" }, { submit: true }],
  ["session pin", { type: "session-menu", key: sess, item: "Pin" }],
  ["session compact", { type: "session-menu", key: sess, item: "Compact" }],
  ["context compact", { type: "context", key: hosted, kind: "compact" }],
  ["move after-turn", { type: "move", how: "now", moves: [{ key: sess, target: "other" }] }],
  ["need-answer deny", { type: "need-answer", item: { id: "a1", kind: "approval", subject: sess, who: "w", what: "x", verb: "v", since: "", version: "v1" } as NeedItem, decision: "deny" }],
  ["need-answer allow", { type: "need-answer", item: { id: "a1", kind: "approval", subject: sess, who: "w", what: "x", verb: "v", since: "", version: "v1" } as NeedItem, decision: "allow" }],
  ["start", { type: "start", plan: { folder: "/r", gitState: null, worktree: false, tool: "claude", model: "", thinking: "", where: "hosted" } }],
];

describe("actions.ts text is translated", () => {
  it.each(SCENARIOS)("%s: German differs from English and carries no English", async (_n, a, opts) => {
    const en = await play("en", a, opts);
    const de = await play("de", a, opts);
    expect(en.length, "the scenario showed nothing").toBeGreaterThan(0);
    expect(de).toHaveLength(en.length);
    en.forEach((e, i) => {
      expect(de[i], `English text shown in German: ${JSON.stringify(e)}`).not.toBe(e);
      expect(de[i]).not.toMatch(/\bfailed\b|\bfrom the next turn\b|\bclean up\b/i);
    });
  });

  it("the Clean up toast is translated", () => {
    const cases = [
      { removed: [], skipped: [] },
      { removed: [], skipped: [{ path: "/p", reason: "has changes" }] },
      { removed: ["a"], skipped: [] },
      { removed: ["a", "b"], skipped: [{ path: "/p", reason: "x" }] },
    ];
    for (const c of cases) {
      setLangForTests("en");
      const en = cleanupToast(c).text;
      setLangForTests("de");
      const de = cleanupToast(c).text;
      expect(de).not.toBe(en);
      expect(de).not.toMatch(/\bRemoved\b|\bSkipped\b|worktree to remove/);
    }
  });

  it("the reasons the CLI gives for a kept worktree are translated; an unknown one stays as given", () => {
    const reasons = ["it has changes", "a live session works in it (a1, b2)", "git kept it: fatal: locked"];
    for (const reason of reasons) {
      setLangForTests("de");
      const de = cleanupToast({ removed: [], skipped: [{ path: "/p", reason }] }).text;
      expect(de, reason).not.toMatch(/it has changes|live session|git kept|\bfatal\b.*\bkept\b/);
    }
    setLangForTests("de");
    expect(cleanupToast({ removed: [], skipped: [{ path: "/p", reason: "a live session works in it (a1, b2)" }] }).text).toContain("a1, b2");
    expect(cleanupToast({ removed: [], skipped: [{ path: "/p", reason: "git kept it: fatal: locked" }] }).text).toContain("fatal: locked");
    expect(cleanupToast({ removed: [], skipped: [{ path: "/p", reason: "something new" }] }).text).toContain("something new");
  });
});
