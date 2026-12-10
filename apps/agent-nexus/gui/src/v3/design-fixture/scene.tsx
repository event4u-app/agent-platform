/**
 * Design fixture scene: the real v3 window (V3Window) with the demo data of the
 * reference boards, plus the screens that live outside it (tray, first run,
 * markdown, hints, Claude settings). No IPC, no engine. Used by design.html
 * (main.tsx) and by the Claude Design embed (embed.tsx). Not shipped.
 */
import { runRows } from "../runs.js";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import "../../index.css";
import { AcRoot } from "../../ui/AcRoot.js";
import { themeById } from "../themes/registry.js";
import { DEFAULT_APPEARANCE, resolveTheme, type Accent } from "../themes/resolve.js";
import { SESSION_MENU, V3Window, type V3Action, type V3Data, type V3Slots } from "../window.js";
import type { WindowLayout } from "../layout.js";
import { V3Tray } from "../tray.js";
import { FirstRun } from "../firstrun.js";
import { ChatTimeline, PromptStrip } from "../chat.js";
import { Composer } from "../composer.js";
import { ImageEditor } from "../image-editor/ImageEditor.js";
import { SAMPLE_IMAGE, SAMPLE_MARKS } from "./image-sample.js";
import { THEME_SHOTS } from "./theme-shots.js";
import { addTerminalImages, forgetTerminalImages } from "../terminal-images.js";
import type { TerminalImageIo } from "../workbench.js";
import { t } from "../../i18n/index.js";

/** Demo data a person or an agent wrote (session titles, paths, commands, branches, product names): shown as it is in every language, so it never goes through t(). */
const demo = <S extends string>(s: S): S => s;

/** The canvas's terminals read every image as the sample and "save" an edit under a made-up path (no Tauri). */
const FIXTURE_IMAGE_IO: TerminalImageIo = {
  read: async () => SAMPLE_IMAGE,
  save: async (png) => `/Users/you/Library/Caches/agent-switch/edited-images/edited-${png.length.toString(16)}.png`,
};
import { LoginMailView } from "../login-mail.js";

/** Settings › Login mail on made-up mailboxes (no IPC): Mail on this Mac, an IMAP box, one that lost its sign-in. */
const LOGIN_MAILBOXES = [
  { id: "mail-app", kind: "mail-app" as const, address: null, signedIn: true, addedAt: "2026-11-28T09:12:00Z" },
  { id: "imap-work", kind: "imap" as const, address: "work@example.com", signedIn: true, addedAt: "2026-11-29T14:40:00Z", host: "imap.example.com", port: 993, user: "work@example.com" },
  { id: "imap-old", kind: "imap" as const, address: "old@example.org", signedIn: false, addedAt: "2026-11-02T08:00:00Z", host: "imap.example.org", port: 993, user: "old@example.org" },
];
const LOGIN_MAIL_ON = {
  add: async () => ({ event: "error" as const, message: t("scene.mailNone") }),
  test: async () => ({ ok: true as const, detail: t("scene.mailSignedIn") }),
  remove: async () => {},
  openUrl: () => {},
};
import { EarlierNotShown } from "../subagent-view.js";
import { BoardPage } from "../board/BoardPage.js";
import { BOARD_FIXTURE, BOARD_WON, fixtureExchangeFile } from "./board-fixture.js";
import type { AsEvent } from "../timeline.js";
import CHAT from "../fixtures/timeline-claude-2.1.316.json";
import { cannedReply, longChat } from "./long-chat.js";
import { ToolsPage, allNeeds } from "../tools.js";
import { ExternalBody, HostedTerminal } from "../workbench.js";
import type { LimitAccount } from "../limits.js";
import type { RowSession } from "../sessions.js";
import type { PageAccount, TableSession } from "../pages.js";
import type { ChangedFile, SummaryFacts } from "../panels.js";
import type { ShelfEntry, StashEntry } from "../changes.js";
import { Review } from "../review.js";
import type { ReviewFileJson } from "../../ipc.js";
import type { TermBackend } from "../../terminal.js";
import { TERMINALS, promptAboveRow, transcriptScreen } from "./terminal.js";
import { fold } from "../timeline.js";
import { promptContext } from "../chat.js";
import { Bubble } from "../chat.js";
import { FIXTURES } from "../markdown/fixtures.js";
import { Markdown } from "../markdown/Markdown.js";
import { HintStrip, type BarSession } from "../workbench.js";
import { ClaudeSettings } from "../../redesign/screens/settings/claude.js";
import { SettingsPage } from "../settings.js";
import { ASProvider, useAS } from "../../vm/store.js";
import { OverlayHost } from "../../redesign/Hosts.js";
import type { Account, ViewModel } from "../../vm/types.js";
import { emptyViewModel } from "../../vm/load.js";

const NOW = Date.now();
const MIN = 60_000;
const H = 60 * MIN;

const L = (label: string, used: number | null, resetsIn: number | null, pace: number | null) => ({ label, used, resetsAtMs: resetsIn == null ? null : NOW + resetsIn, pace });

const LIMITS: LimitAccount[] = [
  { identity: "work@example.com", plan: "Max", key: "claude/work", tool: "claude", name: "work", color: "teal", protect: 95, next: true, signIn: false, checkedMs: NOW - MIN, windows: [L("5h", 39, 2 * H + 10 * MIN, 45), L("week", 62, 118 * H, 30), L("week · Opus", 71, 118 * H, 30)] },
  { identity: "me@example.com", plan: "Pro", key: "claude/personal", tool: "claude", name: "personal", color: "pink", protect: 98, next: false, signIn: false, checkedMs: NOW - 2 * MIN, windows: [L("5h", 12, 4 * H, 20), L("week", 23, 53 * H, 70)] },
  { identity: "side@example.com", plan: "Pro", key: "claude/side", tool: "claude", name: "side", color: "purple", protect: 98, next: false, signIn: false, checkedMs: NOW, windows: [L("5h", 94, H + 18 * MIN, 74), L("week", 29, 53 * H, 70)] },
  // More Claude accounts than the strip's box shows (owner, 2026-11-25): it scrolls, and follows the open session's account.
  { identity: "studio@example.com", plan: "Max", key: "claude/studio", tool: "claude", name: "studio", color: "blue", protect: 95, next: false, signIn: false, checkedMs: NOW - 3 * MIN, windows: [L("5h", 21, 3 * H + 40 * MIN, 30), L("week", 44, 90 * H, 50)] },
  { identity: "oss@example.com", plan: "Pro", key: "claude/oss", tool: "claude", name: "oss", color: "green", protect: 98, next: false, signIn: false, checkedMs: NOW - 5 * MIN, windows: [L("5h", 8, 4 * H + 30 * MIN, 10), L("week", 15, 120 * H, 20)] },
  { identity: "lab@example.com", plan: "Pro", key: "claude/lab", tool: "claude", name: "lab", color: "orange", protect: 98, next: false, signIn: false, checkedMs: NOW - MIN, windows: [L("5h", 57, 2 * H + 45 * MIN, 50), L("week", 33, 70 * H, 40)] },
  { identity: "work@example.com", plan: "Plus", key: "codex/work", tool: "codex", name: "work", color: "teal", protect: 90, next: false, signIn: false, checkedMs: NOW - 14 * MIN, windows: [L("5h", 30, 3 * H + 12 * MIN, 35), L("week", 22, 97 * H, 40)] },
  { identity: "me@example.com", plan: null, key: "codex/personal", tool: "codex", name: "personal", color: "pink", protect: 90, next: false, signIn: true, checkedMs: null, windows: [] },
];

/** A row as the adapter builds it: the tool from the key, the account's colour from its limits entry. */
const S = (s: Partial<RowSession> & Pick<RowSession, "key" | "title" | "state">): RowSession => {
  const tool = s.key.split("/")[0] as "claude" | "codex";
  const account = s.account ?? { name: "work", nearLimit: false };
  return { branch: null, pr: null, children: [], needsYou: false, ...s, tool, account: { ...account, color: LIMITS.find((l) => l.key === `${tool}/${account.name}`)?.color } };
};

/** The subagents' own transcripts, by agent id: what the subagent board opens. */
const SUBAGENT_RUNS: Record<string, AsEvent[]> = {
  c2: [
    { t: "tool.started", id: "t1", name: "Edit", summary: demo("src/engine/stores.ts"), input: { file_path: "src/engine/stores.ts" }, parentToolId: null },
    { t: "tool.finished", id: "t1", ok: true, summary: "" },
    { t: "message", id: "m1", role: "assistant", text: demo("Moved sessions.json and arms.json into the event store; the JSON files stay as a read-only fallback. Running the store tests."), images: 0 },
    { t: "tool.started", id: "t2", name: "Bash", summary: demo("npm test -- store"), input: { command: "npm test -- store" }, parentToolId: null },
  ],
};

const SESSIONS: RowSession[] = [
  S({ key: "claude/work/s-store", title: demo("v3 engine: event store + ingest"), state: "working", branch: "feat/event-store", pr: { number: 142, ci: "PENDING", mergeable: "MERGEABLE" },
    children: [
      { id: "c1", label: demo("Explore · schema of sessions.json"), kind: "subagent", state: "done", source: "hook" },
      { id: "c2", label: demo("general-purpose · migrate JSON stores"), kind: "subagent", state: "working", source: "files", doing: "Bash · npm test -- store", startedMs: NOW - 6 * MIN },
      { id: "c3", label: demo("code-reviewer · ingest dedupe"), kind: "subagent", state: "working", source: "hook", doing: "Read · src/engine/ingest.ts", startedMs: NOW - 2 * MIN },
    ] }),
  S({ key: "claude/personal/s-themes", title: demo("Theme system, Darcula default"), state: "needs-you", account: { name: "personal", nearLimit: false }, branch: "feat/themes", pr: { number: 145, ci: "SUCCESS", mergeable: "MERGEABLE" }, needsYou: true }),
  S({ key: "codex/work/s-hook", title: demo("as-hook p95 benchmark"), state: "idle", branch: "perf/as-hook", children: [{ id: "c9", label: t("scene.rollouts"), kind: "subagent", state: "done", source: "counted", count: 2 }] }),
  S({ key: "claude/work/s-council", title: demo("Release plan agent-config 1.9"), state: "working", branch: "main", account: { name: "lab", nearLimit: false },
    children: [
      { id: "k1", label: t("scene.seatArchitect"), kind: "council-seat", state: "done", source: "lineage" },
      { id: "k2", label: t("scene.seatSkeptic"), kind: "council-seat", state: "working", source: "lineage" },
      { id: "k3", label: t("scene.seatRelease"), kind: "council-seat", state: "working", source: "lineage" },
      { id: "board:claude/work/s-council|council", label: t("scene.councilLive"), kind: "council-board", state: "working", source: "files" },
    ] }),
  S({ key: "claude/work/s-arena", title: demo("Signing arena: stable TCC identity"), state: "working", branch: "dev/v3",
    children: [
      { id: "board:claude/work/s-arena|arena:tcc-signing", label: t("scene.arenaBoard"), kind: "arena-board", state: "working", source: "files",
        children: [
          { id: "board:claude/work/s-arena|workflow:wf_r3", label: demo("tcc-signing-arena-judge · 1/2 · Judge"), kind: "workflow", state: "working", source: "files" },
          { id: "board:claude/work/s-arena|workflow:wf_r2", label: demo("tcc-signing-arena-judge · 4/4"), kind: "workflow", state: "done", source: "files" },
          { id: "board:claude/work/s-arena|workflow:wf_lines", label: demo("tcc-signing-arena-lines · 10/10"), kind: "workflow", state: "done", source: "files" },
        ] },
      { id: "board:claude/work/s-arena|council", label: t("scene.council"), kind: "council-board", state: "done", source: "files" },
    ] }),
  S({ key: "claude/side/s-wedge", title: demo("Fix wedge on daemon restart"), state: "working", account: { name: "side", nearLimit: true }, branch: "fix/wedge-restart", pr: { number: 88, ci: "SUCCESS", mergeable: "MERGEABLE" },
    children: [{ id: "board:claude/side/s-wedge|workflow:wf_panel_wedge", label: demo("panel-decide · 2/4 · Lenses"), kind: "workflow", state: "working", source: "files" }] }),
  S({ key: "claude/personal/s-notes", title: demo("Release notes 2.11"), state: "done", account: { name: "personal", nearLimit: false }, branch: "docs/release-2.11", pr: { number: 140, ci: "SUCCESS", mergeable: "MERGEABLE" }, lastWeek: true,
    children: [{ id: "board:claude/personal/s-notes|workflow:wf_panel_notes", label: demo("panel-review · 25/25"), kind: "workflow", state: "done", source: "files" }] }),
  S({ key: "claude/personal/s-checkout", title: demo("Checkout flow accessibility"), state: "needs-you", account: { name: "personal", nearLimit: false }, branch: "a11y/checkout", pr: { number: 311, ci: "FAILURE", mergeable: "CONFLICTING" }, needsYou: true,
    children: [{ id: "u1", label: demo("claude --print in /tmp/tmp.k2J9"), kind: "unknown", state: "done", source: "unknown" }] }),
  // Ended yesterday: the status grouping's "Older" group.
  S({ key: "claude/work/s-spike", title: demo("Spike: tmux control mode"), state: "done", lastActiveMs: NOW - 26 * 60 * MIN, lastWeek: true }),
];

const BAR: Record<string, { model: string; thinking: string; ctx: number; hosted: boolean; acct: string; color: "teal" | "pink" | "purple" | "orange"; five: number; protect: number }> = {
  "claude/work/s-store": { model: "Opus 5.5", thinking: "High", ctx: 58, hosted: true, acct: "work", color: "teal", five: 39, protect: 95 },
  "claude/work/s-spike": { model: "Sonnet 5.5", thinking: "Medium", ctx: 9, hosted: false, acct: "work", color: "teal", five: 39, protect: 95 },
  "claude/personal/s-themes": { model: "Opus 5.5", thinking: "High", ctx: 21, hosted: true, acct: "personal", color: "pink", five: 12, protect: 98 },
  "codex/work/s-hook": { model: "default", thinking: "medium", ctx: 33, hosted: false, acct: "work", color: "teal", five: 30, protect: 90 },
  "claude/work/s-arena": { model: "Opus 5.5", thinking: "High", ctx: 61, hosted: true, acct: "work", color: "teal", five: 39, protect: 95 },
  "claude/work/s-council": { model: "Opus 5.5", thinking: "High", ctx: 44, hosted: true, acct: "lab", color: "orange", five: 57, protect: 98 },
  "claude/side/s-wedge": { model: "Sonnet 5.5", thinking: "Medium", ctx: 47, hosted: true, acct: "side", color: "purple", five: 94, protect: 98 },
  "claude/personal/s-notes": { model: "Sonnet 5.5", thinking: "Low", ctx: 12, hosted: true, acct: "personal", color: "pink", five: 12, protect: 98 },
  "claude/personal/s-checkout": { model: "Opus 5.5", thinking: "High", ctx: 71, hosted: true, acct: "personal", color: "pink", five: 12, protect: 98 },
};

/** The Changes window's list; Summary's count is its length, as in the app. */
const CHANGES: ChangedFile[] = [
  { status: "M", path: "src/engine/ingest.ts", added: 38, removed: 6 },
  { status: "A", path: "src/engine/store.ts", added: 112, removed: 0 },
  { status: "A", path: "src/engine/schema.sql", added: 64, removed: 0 },
  { status: "M", path: "src/engine/projection.ts", added: 21, removed: 4 },
  { status: "A", path: "tests/engine/ingest.test.ts", added: 77, removed: 0 },
];

/** Each session's own changed files, so Summary, Changes and Review follow the selected session. */
const CHANGES_OF: Record<string, ChangedFile[]> = {
  "claude/work/s-store": CHANGES,
  "claude/personal/s-themes": [
    { status: "M", path: "gui/src/v3/themes/registry.ts", added: 3, removed: 3 },
    { status: "M", path: "gui/src/v3/themes/resolve.ts", added: 8, removed: 2 },
    { status: "A", path: "gui/src/v3/themes/darcula.test.ts", added: 41, removed: 0 },
  ],
  "claude/personal/s-checkout": [
    { status: "M", path: "src/checkout/PaymentStep.vue", added: 24, removed: 9 },
    { status: "M", path: "tests/e2e/checkout.spec.ts", added: 6, removed: 2 },
  ],
  "claude/side/s-wedge": [{ status: "M", path: "src/daemon/lease.ts", added: 12, removed: 4 }],
  "claude/personal/s-notes": [{ status: "A", path: "docs/release-2.11.md", added: 86, removed: 0 }],
};
const changesOf = (key: string) => CHANGES_OF[key] ?? [];

/** The spike runs in a scratch folder without git: its Changes compare against a local snapshot (owner, 2026-11-27). */
CHANGES_OF["claude/work/s-spike"] = [
  { status: "M", path: "spike/control-mode.ts", added: 31, removed: 7 },
  { status: "A", path: "spike/notes.md", added: 18, removed: 0 },
];
const LOCAL = new Set(["s-spike"]);
const STASHES_OF: Record<string, StashEntry[]> = {
  "claude/personal/s-themes": [
    { ref: "stash@{0}", message: demo("try the warmer Darcula accent"), ago: "2h ago", files: 2, branch: "theme/darcula" },
    { ref: "stash@{1}", message: demo("WIP contrast check"), ago: "1d ago", files: 4, branch: "main" },
  ],
  "claude/work/s-store": [{ ref: "stash@{0}", message: demo("projection rewrite, half done"), ago: "3h ago", files: 3, branch: "feat/event-store" }],
};
const SHELF_OF: Record<string, ShelfEntry[]> = {
  "claude/personal/s-themes": [{ id: "lq2x-a1", message: demo("Theme picker experiment"), ago: "40m ago", files: 3, kind: "git" }],
  "claude/work/s-spike": [
    { id: "lq1a-b2", message: demo("Before the second approach"), ago: "1h ago", files: 12, kind: "local" },
    { id: "lq0z-c3", message: demo("Start"), ago: "4h ago", files: 9, kind: "local" },
  ],
};

/** Review files for the fixture: one small hunk per changed file. */
const reviewFiles = (key: string): ReviewFileJson[] =>
  changesOf(key).map((f, i) => ({
    path: f.path,
    status: f.status as ReviewFileJson["status"],
    added: f.added,
    removed: f.removed,
    hunks: [
      {
        oldStart: 12,
        newStart: 12,
        layer: i === 0 ? "turn" : "unstaged",
        hash: `h${i}`,
        header: "@@ -12,4 +12,5 @@",
        lines: f.status === "A" ? ["+// new file", `+export const added = ${f.added};`] : [" const before = true;", "-const old = load();", `+const next = load({ dedupe: true }); // +${f.added} −${f.removed}`, " export { next };"],
      },
    ],
  }));

const iso = (ago: number) => new Date(NOW - ago).toISOString();

const resetsText = (ms: number | null) => {
  if (ms === null) return "unknown";
  const mins = Math.max(0, Math.round((ms - NOW) / MIN));
  return mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
};

/** The decision sheet for the subject it is opened for, as the adapter's decisionFor builds it:
 *  an account (`claude/side`) moves its live sessions, a session (`claude/work/<id>`) only itself. */
function decisionFor(subject: string): ReturnType<V3Data["decision"]> {
  const [tool, name] = subject.split("/");
  const only = subject.split("/").length === 3 ? subject : null;
  const acct = LIMITS.find((l) => l.key === `${tool}/${name}`);
  const w = acct?.windows.find((x) => x.label === "5h") ?? acct?.windows[0];
  if (!acct || !w) return null;
  const others = LIMITS.filter((l) => l.tool === acct.tool && l.key !== acct.key && !l.signIn).sort((a, b) => (a.windows[0]?.used ?? 100) - (b.windows[0]?.used ?? 100));
  const target = others[0]?.name ?? "";
  const moving = SESSIONS.filter((s) => (only ? s.key === only : s.key.startsWith(`${acct.key}/`) && s.state !== "done"));
  return {
    account: acct.name,
    tool: acct.tool,
    nearLimit: acct.windows.some((x) => (x.used ?? 0) >= 90),
    targets: others.map((l) => ({ name: l.name, color: l.color })),
    pctUsed: w.used ?? 0,
    window: w.label,
    resetsIn: resetsText(w.resetsAtMs),
    sessions: moving.map((s) => ({ key: s.key, title: s.title, model: BAR[s.key]?.model ?? null, target, state: s.state })),
    suggestion: target,
    suggestionWhy: "the most room left",
  };
}

export function makeData(o: { theme: string; accent: Accent; health?: string; away?: boolean; chat?: (key: string) => boolean }): V3Data {
  const THEME = o.theme;
  const ACCENT = o.accent;
  return {
  nowMs: NOW,
  health: o.health === "down" ? { state: "down", sinceMs: NOW - 2 * MIN, hostedRunning: 4 } : { state: "ready" },
  needs: [
    { id: "n1", kind: "approval", subject: "claude/personal/s-themes", who: "Theme system", what: "wants to run", detail: demo("npx vitest run src/v3"), verb: "Allow", since: iso(MIN), version: "1" },
    { id: "n5", kind: "question", subject: "claude/personal/s-checkout", who: "Checkout flow", what: "asks you", detail: demo("“Rebase first?”"), verb: "Reply", since: iso(12 * MIN), version: "1" },
    { id: "n2", kind: "limit", subject: "claude/side", who: "side", what: "94% of 5h", detail: t("scene.limitDetail"), verb: "Decide", since: iso(3 * MIN), version: "1" },
    { id: "n6", kind: "ci", subject: "claude/personal/s-checkout", who: "#311", what: "CI failing", detail: demo("e2e (chromium) · Checkout flow"), verb: "Fix", since: iso(20 * MIN), version: "1" },
    { id: "n3", kind: "signin", subject: "codex/personal", who: "Codex · personal", what: "sign in", detail: t("scene.loginExpired"), verb: "Sign in", since: iso(41 * MIN), version: "1" },
  ],
  away: o.away ? { finishedTurns: 3, stoppedOnError: 1, resolved: 2, mergedPrs: 1, ciBreaks: 1 } : null,
  history: [
    { id: "h1", who: "Fix wedge on daemon restart", what: "finished", doneAt: iso(2 * H) },
    { id: "h2", who: "v3 engine", what: "subagent “Explore” done", doneAt: iso(12 * MIN) },
    { id: "h3", who: "work", what: "refreshed its sign-in", doneAt: iso(H) },
  ],
  // The CLI's activity log as the History sheet reads it (activityFromEntries), newest first.
  activity: [
    { id: "a1", at: NOW - 4 * MIN, kind: "start" as const, text: t("scene.actStarted"), detail: t("scene.actRule") },
    { id: "a2", at: NOW - 21 * MIN, kind: "switch" as const, text: t("scene.actMoved"), detail: t("scene.actReached") },
    { id: "a3", at: NOW - 28 * MIN, kind: "limit" as const, text: t("scene.actNear"), detail: t("scene.actUsed") },
    { id: "a4", at: NOW - H, kind: "refresh" as const, text: t("scene.actRefreshed") },
    { id: "a5", at: NOW - 2 * H, kind: "login" as const, text: t("scene.actFailed"), detail: t("scene.loginExpired"), ok: false },
    { id: "a6", at: NOW - 5 * H, kind: "update" as const, text: t("scene.actUpdated") },
    { id: "a7", at: NOW - 26 * H, kind: "guard" as const, text: t("scene.actGuard"), detail: t("scene.actRules") },
  ],
  sessions: SESSIONS,
  runs: runRows(SESSIONS),
  limits: LIMITS,
  accounts: LIMITS.map((a, i) => ({ ...a, email: a.tool === "codex" ? null : `${a.name}@example.com`, label: ["Work", "Personal", "Other", "Work", "Personal"][i], isDefault: a.name === "work", running: [2, 2, 1, 1, 0][i] })),
  table: SESSIONS.map((s, i) => ({ key: s.key, title: s.title, state: s.state, live: s.state !== "done", tool: s.key.startsWith("codex") ? "codex" : "claude", account: { name: s.account.name, color: BAR[s.key].color }, branch: s.branch, pr: s.pr && { number: s.pr.number, ci: s.pr.ci }, model: BAR[s.key].model, thinking: BAR[s.key].thinking, contextPct: BAR[s.key].ctx, lastActiveMs: s.lastActiveMs ?? NOW - i * 7 * MIN, project: "agent-switch" })),
  library: [
    { key: "l1", name: "Rebind ADR discussion", summary: demo("Why live rebind stays explicit; provider/version checks; recovery path"), tags: ["adr", "rebind"], color: "teal", project: "agent-switch", branch: "docs/adr-003", pr: { number: 120, lifecycle: "merged" }, lastMs: NOW - 6 * 24 * H, pinned: true, archived: false, vault: { state: "saved", bytes: 2_400_000 }, transcript: true },
    { key: "l2", name: "v3 engine: event store + ingest", summary: demo("M1 schema, WAL, dedupe per producer"), tags: ["v3", "engine"], color: "teal", project: "agent-switch", branch: "feat/event-store", pr: { number: 142, lifecycle: "open" }, lastMs: NOW, pinned: true, archived: false, vault: { state: "saved", bytes: 8_100_000 }, transcript: true },
    { key: "l3", name: "Release notes 2.11", summary: demo("Changelog, screenshots, store text"), tags: [], color: "pink", project: "agent-switch", branch: "main", pr: null, lastMs: NOW - 29 * 24 * H, pinned: false, archived: false, vault: { state: "none", cleanupInDays: 3 }, transcript: true },
    { key: "l4", name: "Pools migration spike", summary: demo("Tags → pools suggestion, never auto-created"), tags: ["pools"], color: "purple", project: "agent-switch", branch: "spike/pools", pr: null, lastMs: NOW - 52 * 24 * H, pinned: true, archived: true, vault: { state: "unavailable" }, transcript: false },
  ],
  vaultBytes: 11_600_000,
  autoKeep: true,
  tools: [
    { id: "claude", name: "Claude Code", role: "agent", present: true, version: "2.4.1", latest: "2.4.1", healthy: true, path: "/usr/local/bin/claude" },
    { id: "codex", name: "Codex CLI", role: "agent", present: true, version: "0.148.0", latest: "0.150.0", healthy: true, path: "/opt/homebrew/bin/codex" },
  ],
  palette: [
    { id: "claude/work/s-store", group: "sessions", title: demo("v3 engine: event store + ingest"), meta: "work · feat/event-store", state: "working" },
    { id: "lib:l1", group: "sessions", title: demo("Rebind ADR discussion"), meta: t("scene.metaLibraryKept", { date: demo("Oct 28") }), state: "idle", old: true },
    { id: "pr:claude/work/s-store", group: "branches", title: demo("#142 engine: SQLite event store (M1)"), meta: "open · agent-switch" },
    { id: "cmd:move", group: "commands", title: t("scene.cmdMove"), meta: t("scene.metaOpensDecision"), hint: "⌘⇧M" },
  ],
  appearance: { ...DEFAULT_APPEARANCE, ...(themeById(THEME).mode === "dark" ? { dark: THEME } : { light: THEME }), mode: themeById(THEME).mode, accent: ACCENT },
  prefersDark: true,
  openIn: {
    targets: [
      { target: "vscode", label: "VS Code", kind: "editor", installed: true, app: null, launcher: "/usr/local/bin/code" },
      { target: "phpstorm", label: demo("PhpStorm"), kind: "editor", installed: true, app: "/Applications/PhpStorm.app", launcher: "/usr/local/bin/phpstorm" },
      { target: "cursor", label: "Cursor", kind: "editor", installed: false },
      { target: "idea", label: demo("IntelliJ IDEA"), kind: "editor", installed: false },
      { target: "terminal", label: "Terminal", kind: "terminal", installed: true },
      { target: "finder", label: demo("Finder"), kind: "files", installed: true },
    ],
    defaultTarget: "phpstorm",
    lastUsed: "vscode",
    perRepo: { "~/code/event4u-web": "vscode" },
    focusTerminal: true,
    agentApps: [
      { id: "claude-desktop", label: "Claude Desktop", tool: "claude" },
      { id: "codex-desktop", label: demo("Codex Desktop"), tool: "codex" },
    ],
  },
  agents: {
    rows: [
      { id: "claude", name: "Claude Code", binary: "claude", cls: "deep", enabled: true, version: "2.4.1", local: null },
      { id: "codex", name: "Codex", binary: "codex", cls: "deep", enabled: true, version: "0.150.0", local: null },
      { id: "opencode", name: "OpenCode", binary: "opencode", cls: "acp", enabled: true, version: "2.2.5", local: { runner: "ollama", model: "qwen3-coder:30b" } },
    ],
    suggestions: [{ id: "goose", name: "Goose", install: ["brew", "install", "block-goose-cli"] }],
  },
  remote: { remoteControl: [], ssh: false },
  newSession: {
    initial: { folder: "~/code/agent-switch", gitState: "main · clean", worktree: false, tool: "claude", model: "Opus 5.5", thinking: "High", where: "terminal", remembered: true },
    facts: { terminalApp: "Terminal.app", hosting: "persistent", thinkingLevels: { claude: ["Low", "Medium", "High", "Max"], codex: ["low", "medium", "high"], antigravity: ["default"] }, account: { name: "work", color: "teal", reason: t("scene.mostRoomDay"), limits: LIMITS[0], why: ["Folder rule: ~/code/agent-switch → pool day", "work has the most room in day"], paceText: "At today's pace: about 3h of Opus · High before the 5h window is full" }, command: "agent-switch run --provider claude --cwd ~/code/agent-switch --model opus --effort high --new-window", nowMs: NOW, models: { claude: [{ id: "opus", label: demo("Opus") }, { id: "sonnet", label: demo("Sonnet") }, { id: "haiku", label: demo("Haiku") }], codex: [], antigravity: [] }, folders: ["~/code/agent-switch"], home: null, accounts: { claude: [{ name: "work", color: "teal" }, { name: "personal", color: "pink" }], codex: [], antigravity: [] } },
  },
  decision: decisionFor,
  // The adapter's menuFor with this fixture's persistent hosting: Detach never; End and Compact
  // only hosted; Take over only a session in your own terminal.
  menu: (key) => SESSION_MENU.filter((item) => item !== "Detach" && (item === "End…" || item === "Compact" ? !!BAR[key]?.hosted : item === "Take over here…" ? !BAR[key]?.hosted : true)),
  models: (key) =>
    key.startsWith("codex")
      ? { models: [], current: null, thinking: ["minimal", "low", "medium", "high"], currentThinking: "medium" }
      : {
          models: [
            { id: "opus", label: demo("Opus 5.5"), hint: t("scene.hintDeepest") },
            { id: "sonnet", label: demo("Sonnet 5.5"), hint: t("scene.hintBalanced") },
            { id: "haiku", label: demo("Haiku 5.5"), hint: t("scene.hintFast") },
          ],
          current: BAR[key]?.model.startsWith("Sonnet") ? "sonnet" : "opus",
          thinking: ["low", "medium", "high", "max"],
          currentThinking: BAR[key]?.thinking.toLowerCase() ?? null,
        },
  bar: (key) => {
    const b = BAR[key];
    return b ? { key, hosted: b.hosted, chatAvailable: b.hosted, view: o.chat?.(key) && b.hosted ? "chat" : "terminal", account: { name: b.acct, color: b.color, fiveH: b.five, protect: b.protect }, model: b.model, thinking: b.thinking, contextPct: b.ctx, contextTokens: Math.round(b.ctx * 10_000), windowTokens: 1_000_000, startedMs: NOW - (40 + (key.length % 7) * 35) * MIN, cache: { state: b.ctx > 50 ? "cold" : "warm", ttl: "1h", lastResponseAt: null, expiresAt: new Date(NOW + 38 * MIN).toISOString(), resendTokens: Math.round(b.ctx * 10_000), source: "transcript" }, tool: key.startsWith("codex") ? "codex" : "claude", place: placeOf(key) } : null;
  },
  summary: (key) =>
    !key.endsWith("s-checkout") && !key.endsWith("s-store")
      ? otherSummary(key)
      : key.endsWith("s-checkout")
      ? { next: { text: t("scene.nextCheckout"), action: "Send to agent" }, pr: { number: 311, url: "#", ci: "FAILURE", lifecycle: "OPEN", mergeable: "CONFLICTING", review: "CHANGES_REQUESTED", failingChecks: ["e2e (chromium)"] }, git: { branch: "a11y/checkout", worktree: false, changed: changesOf("claude/personal/s-checkout").length, ahead: 5, behind: 9 }, limit: null, more: { id: "claude:personal/7a1c…e02", host: "tmux · as-personal-2", library: "not pinned", children: "1 related session" } }
      : { next: { text: t("scene.nextReview"), action: "Request review" }, pr: { number: 142, url: "#", ci: "PENDING", lifecycle: "OPEN", mergeable: "MERGEABLE", review: "REVIEW_REQUIRED", failingChecks: [] }, git: { branch: "feat/event-store", worktree: true, changed: changesOf("claude/work/s-store").length, ahead: 3, behind: 0 }, limit: null, more: { id: "claude:work/9f2c…e41a", host: "tmux · as-work-3", library: "pinned · in vault", children: "3 subagents" } },
  changes: (key) => changesOf(key),
  // The arena's session works on dev/v3, pushed without a PR: the Changes button's dot and Create PR.
  withoutPr: (key) => (key.endsWith("s-arena") ? { ahead: 8, branch: "dev/v3" } : null),
  changesSource: (key) => (LOCAL.has(key.split("/").pop()!) ? { kind: "local", snapshot: "1h ago" } : { kind: "git" }),
  stashes: (key) => STASHES_OF[key] ?? [],
  shelves: (key) => SHELF_OF[key] ?? [],
  next: (key) => (key.endsWith("s-checkout") ? { text: t("scene.nextCheckout"), action: "Send to agent" } : null),
  };
}

/** Where each session works: the status bar under the chat — the same folders its recorded terminal shows. */
const CWD_OF: Record<string, string> = {
  "s-store": "agent-switch.worktrees/event-store",
  "s-themes": "agent-switch.worktrees/themes",
  "s-wedge": "agent-switch.worktrees/wedge",
  "s-council": "agent-config",
  "s-checkout": "event4u-web",
};
function placeOf(key: string) {
  const s = SESSIONS.find((x) => x.key === key);
  const id = key.split("/").pop()!;
  const dir = CWD_OF[id] ?? "agent-switch";
  const project = dir.split(".worktrees")[0];
  if (LOCAL.has(id)) return { cwd: "/Users/matze/scratch/tmux-spike", project: "tmux-spike", projectRoot: "/Users/matze/scratch/tmux-spike", branch: null, worktree: false, changed: changesOf(key).length };
  return {
    cwd: `/Users/matze/code/${dir}`,
    project,
    projectRoot: `/Users/matze/code/${project}`,
    branch: s?.branch ?? null,
    worktree: dir.includes(".worktrees/"),
    changed: changesOf(key).length,
    ahead: id === "s-checkout" ? 5 : id === "s-store" ? 3 : 0,
    behind: id === "s-checkout" ? 9 : 0,
  };
}

/** A pty that prints a recorded Claude Code screen and then idles. */
const fakeBackend = (key: string, screen?: string): TermBackend => ({
  async open(_args, _rows, _cols, onEvent) {
    setTimeout(() => onEvent({ kind: "data", data: screen ?? TERMINALS[key] ?? TERMINALS.default }), 50);
    return 1;
  },
  async write() {},
  async resize() {},
  async close() {},
});

/** Summary for a session without a hand-written one, from its row. */
function otherSummary(key: string): SummaryFacts | null {
  const s = SESSIONS.find((x) => x.key === key);
  if (!s) return null;
  const pr = s.pr && { number: s.pr.number, url: "#", ci: s.pr.ci, lifecycle: "OPEN", mergeable: s.pr.mergeable ?? "MERGEABLE", review: "NONE", failingChecks: [] };
  const next = s.needsYou ? { text: t("scene.nextWaits"), action: "Focus terminal" } : s.state === "done" ? { text: t("scene.nextGreen", { n: s.pr?.number ?? "" }), action: "Open PR" } : null;
  return { next, pr, git: s.branch ? { branch: s.branch, worktree: false, changed: changesOf(key).length, ahead: 1, behind: 0 } : null, limit: null, more: { id: key, host: BAR[key]?.hosted ? "tmux · as-" + BAR[key].acct : "Terminal.app · tab 3", library: "not pinned", children: s.children.length ? `${s.children.length} related` : "none" } };
}

export interface SceneOptions {
  /** A board name (embed.tsx) or one of the fixture's own: markdown, claude-settings, hints, tray, tray-codex, firstrun. */
  view?: string;
  theme?: string;
  accent?: Accent;
  health?: string;
  away?: boolean;
  /** Hosted sessions open in the Chat view (the recorded Claude transcript). */
  chat?: boolean;
  /** Key glyphs and shortcuts; the embed pins mac so every board reads alike. */
  platform?: "mac" | "other";
  /** The window's remembered view (density, order, grouping), so a board names its state instead of toggling the default. */
  layout?: Partial<WindowLayout>;
  /** The orchestration boards read: the running fixture, or the same arena won. */
  board?: "live" | "won";
  /** The chat is a long one (40 turns, a long last reply); a message sent gets a streamed reply (owner, 2026-11-29). */
  long?: boolean;
  /** The chat's image editor is open, a sub-view in place of the chat, on a marked screenshot (owner, 2026-11-30);
   *  "selected" shows the curved arrow selected with its own bar, "docked" the tool bar docked at the left. */
  image?: boolean | "selected" | "docked";
  /** The hosted terminals hold a dropped screenshot in their image strip; a click opens the editor (owner, 2026-11-30). */
  terminalImages?: boolean;
}

const THEMES_KEY = "claude/personal/s-themes";
const STORE_KEY = "claude/work/s-store";
/** The Claude Code header of the sessions with a long chat, as their recorded screens show it. */
const HEAD_OF: Record<string, { model: string; acct: string; cwd: string }> = {
  [STORE_KEY]: { model: "Opus 5.5", acct: "work", cwd: "~/code/agent-switch.worktrees/event-store" },
  [THEMES_KEY]: { model: "Opus 5.5", acct: "personal", cwd: "~/code/agent-switch.worktrees/themes" },
};

/** A long chat in the Terminal view (owner, 2026-11-29: "wo ist der lange Chat"): the same turns as Claude Code
 *  prints them, drawn at the terminal's width when it opens. */
function longTerminal(key: string, events: AsEvent[], cols: number) {
  const rows = fold(events).rows;
  return { rows, ...transcriptScreen(rows, HEAD_OF[key] ?? HEAD_OF[STORE_KEY], Math.max(40, cols - 1)) };
}

/** The long chat's events and its live message box: what you send is answered in pieces, so following the end
 *  can be tried. Kept by the scene, so the strip under the session bar shows the message just sent. */
function useLongChat(topic: Parameters<typeof longChat>[1] = "store") {
  const [events, setEvents] = useState<AsEvent[]>(() => longChat(40, topic));
  const [running, setRunning] = useState(false);
  const sent = useRef(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const send = (text: string) => {
    if (!text.trim() || running) return;
    const r = cannedReply(++sent.current, text);
    setRunning(true);
    setEvents((e) => [...e, ...r.start]);
    r.deltas.forEach((d, i) => timers.current.push(setTimeout(() => setEvents((e) => [...e, { t: "message.delta", id: `sent-${sent.current}-reply`, text: d }]), 600 + i * 60)));
    timers.current.push(
      setTimeout(() => {
        setEvents((e) => [...e, ...r.end]);
        setRunning(false);
      }, 700 + r.deltas.length * 60),
    );
  };
  return { events, running, send };
}

/** A message's screenshots as the transcript gives them (the Theme system chat's four); a click opens one in the editor. */
const CHAT_IMAGES = (open: (e: { src: string; name: string }) => void) => ({
  loadImage: async (_id: string, index: number) => THEME_SHOTS[index]?.src ?? null,
  openImage: (src: string) => open({ src, name: THEME_SHOTS.find((x) => x.src === src)?.name ?? "image.png" }),
});

/** The tokens each reply used, as Claude Code's transcript reports them (made up, steady per reply). */
function withUsage(events: readonly AsEvent[]): AsEvent[] {
  const out: AsEvent[] = [];
  let i = 0;
  for (const e of events) {
    out.push(e);
    if (e.t === "message" && e.role === "assistant") {
      i += 1;
      out.push({ t: "usage", id: `${e.id}#u`, input: 6 + (i % 5), output: 420 + ((i * 137) % 900), cacheRead: 18_000 + i * 4_200, cacheWrite: 900 + ((i * 53) % 700) });
    }
  }
  return out;
}

/** The hosted terminal on a board: a long chat's turns where the session has one, else its recorded screen.
 *  The strip stands in for Claude Code's sticky line: it names the latest prompt above the view's top row, and
 *  is gone while that prompt is on screen — as the app shows it (owner, 2026-11-29). */
function FixtureTerminal({ sessionKey: key, vars, events }: { sessionKey: string; vars: Record<string, string>; events: AsEvent[] | null }) {
  const screen = useRef<ReturnType<typeof longTerminal> | null>(null);
  const [strip, setStrip] = useState<ReturnType<typeof promptContext> | null>(null);
  // Read once per session: the fake pty prints its screen when it opens, as an attach would.
  const evs = useRef(events);
  const backend = useMemo<TermBackend>(() => {
    if (!evs.current) return fakeBackend(key);
    return {
      async open(_args, _rows, cols, onEvent) {
        const s = (screen.current = longTerminal(key, evs.current!, cols));
        setTimeout(() => onEvent({ kind: "data", data: s.text }), 50);
        return 1;
      },
      async write() {},
      async resize() {},
      async close() {},
    };
  }, [key]);
  const onViewTop = (top: number) => {
    const s = screen.current;
    if (!s) return;
    const id = promptAboveRow(s.prompts, top);
    const row = id && s.rows.find((r) => r.id === id);
    const next = row && row.k === "user" ? promptContext(s.rows, row) : null;
    setStrip((cur) => (cur?.numbers.at(-1) === next?.numbers.at(-1) ? cur : next));
  };
  return (
    <HostedTerminal sessionKey={key} vars={vars} followTheme backend={backend} onExit={() => {}} imageIo={FIXTURE_IMAGE_IO} title={SESSIONS.find((x) => x.key === key)?.title} onViewTop={events ? onViewTop : undefined} promptStrip={() => (strip ? <PromptStrip key={strip.numbers.at(-1)} recent={strip.recent} first={strip.first} latest={strip.latest} numbers={strip.numbers} /> : null)} />
  );
}

/** One board: the real v3 window, or one of the screens that live outside it, on fixture data. */
export function Scene({ view = "main", theme = "darcula", accent = "theme", health, away, chat, platform, layout, board, long, image, terminalImages }: SceneOptions) {
  // Back leaves the editor for the chat, as in the app.
  // The image open in the editor, in place of the chat: the board's marked screenshot, or one a message was sent with.
  const [editing, setEditing] = useState<{ src: string; name: string; seed?: typeof SAMPLE_MARKS } | null>(image ? { src: SAMPLE_IMAGE, name: "limits.png", seed: SAMPLE_MARKS } : null);
  const closeEditor = () => setEditing(null);
  const chatImages = useMemo(() => CHAT_IMAGES(setEditing), []);
  // Every board starts with empty strips; this one with a screenshot dropped on each hosted terminal.
  useState(() => {
    forgetTerminalImages();
    if (terminalImages) for (const x of SESSIONS) addTerminalImages(x.key, ["/Users/you/Desktop/limits.png"]);
    return null;
  });
  // The Terminal / Chat switch is live: the window asks for a view, the fixture keeps it per session.
  const [views, setViews] = useState<Record<string, "terminal" | "chat">>({});
  const inChat = (key: string) => (views[key] ?? (chat ? "chat" : "terminal")) === "chat";
  const data = makeData({ theme, accent, health, away, chat: inChat });
  const def = themeById(theme);
  const { vars } = resolveTheme(def, accent);
  const noop = () => {};
  // The open session (Theme system) has a long chat of its own on every board, to scroll and try the prompt strip
  // (owner, 2026-11-29); the other hosted sessions keep the recorded short one.
  // The event store session (v3 engine) has one too, about its own work (owner, 2026-11-29: "der erste Chat").
  const themesRun = useLongChat("themes");
  const storeRun = useLongChat("store");
  const runOf = (key: string) => (key === STORE_KEY ? storeRun : key === THEMES_KEY || long ? themesRun : null);
  const chatOf = (key: string) => runOf(key)?.events ?? (CHAT.transcript as AsEvent[]);
  const slots: V3Slots = {
    // The Live sessions info sums a session's whole conversation: the long chats where there is one, else a shorter one.
    conversation: async (key) => withUsage(runOf(key)?.events ?? longChat(6 + (key.length % 9), key.includes("themes") ? "themes" : "store")),
    // A subagent's own transcript, never its parent's; the end of a long run, as the real view reads it.
    subagent: (_parent, agentId) => <ChatTimeline events={SUBAGENT_RUNS[agentId] ?? []} notice={<EarlierNotShown />} />,
    board: (key, focus) => <BoardPage sessionKey={key} title={SESSIONS.find((x) => x.key === key)?.title ?? key} live focus={focus} read={async () => (board === "won" ? BOARD_WON : BOARD_FIXTURE)} readExchange={async (_k, run, matchId, name) => fixtureExchangeFile(run, matchId, name)} readLine={async (_k, run, id) => `# ${id}\n\n${run}: the line's rationale, then its diff.\n\n\`\`\`diff\n+ export function signBundle(app: string): SignResult {\n\`\`\`\n`} transcript={(agentId) => <ChatTimeline events={SUBAGENT_RUNS[agentId] ?? SUBAGENT_RUNS.c2} notice={<EarlierNotShown />} />} speak={async () => undefined} />,
    review: (key, focus) => (
      <Review
        title={SESSIONS.find((x) => x.key === key)?.title ?? key}
        scope={demo("worktree")}
        files={reviewFiles(key)}
        shared={[]}
        running={SESSIONS.find((x) => x.key === key)?.state === "working"}
        loading={false}
        error={null}
        undoable={false}
        focus={focus}
        comments={{ drafts: [], target: "chat", sending: false, error: null, add: noop, edit: noop, remove: noop, send: noop }}
        on={{ setScope: noop, stage: noop, unstage: noop, discard: noop, undo: noop, commit: noop, createPr: noop }}
      />
    ),
    body: (key) =>
      BAR[key]?.hosted === false ? (
        key.endsWith("/s-spike") ? (
          // The spike runs in a scratch folder without git, as its status bar and Changes say.
          <ExternalBody facts={<p>{t("scene.spikeFacts")}</p>} lastLine={demo("Control mode keeps one connection per server; notes in spike/notes.md.")} />
        ) : (
          <ExternalBody facts={<p>{demo("as-hook p95 benchmark · ~/code/agent-switch · perf/as-hook")}</p>} lastLine={demo("as-hook is 6.7× faster at p95 (6.2 ms vs 41.8 ms).")} />
        )
      ) : inChat(key) && editing ? (
        <ImageEditor key={editing.src} src={editing.src} name={editing.name} parentTitle={SESSIONS.find((x) => x.key === key)?.title ?? key} seed={editing.seed} showcase={image === "selected" ? { selected: "arrow" } : image === "docked" ? { bars: { tools: { dock: "left" }, options: { attached: true } } } : undefined} onBack={closeEditor} onApply={closeEditor} onSend={closeEditor} />
      ) : inChat(key) ? (
        // As the app's ChatView: the timeline, then the message box (copy is in ⋯, proposal C).
        <div className="flex h-full min-h-0 flex-col bg-ac-bg">
          <ChatTimeline events={chatOf(key)} copyBar={false} on={chatImages} />
          <Composer running={!!runOf(key)?.running} queued={0} mode="default" onMode={() => {}} onSend={runOf(key)?.send ?? (() => {})} onStop={() => {}} />
        </div>
      ) : (
        <FixtureTerminal key={key} sessionKey={key} vars={vars} events={runOf(key) && HEAD_OF[key] ? runOf(key)!.events : null} />
      ),
    usageHistory: <p className="text-[13px] text-ac-muted">{t("scene.usageHistory")}</p>,
    pools: <p className="text-[13px] text-ac-muted">{t("scene.pools")}</p>,
    poolCount: 4,
    tools: (
      <ToolsPage
        checking={false}
        on={{ check: () => {}, update: () => {}, install: () => {} }}
        rows={[
          { id: "claude", name: "Claude Code", where: "/usr/local/bin/claude", version: "2.4.1", status: "ok", latest: "2.4.1" },
          { id: "codex", name: "Codex CLI", where: "/opt/homebrew/bin/codex", version: "0.148.0", status: "update", latest: "0.150.0" },
          { id: "agent-config", name: "agent-config", where: "npm · global", version: "16.5.0", status: "ok", latest: "16.5.0" },
          { id: "tmux", name: "tmux", where: "/opt/homebrew/bin/tmux", version: "3.5a", status: "ok", latest: "3.5a" },
          { id: "gh", name: "gh", where: "/opt/homebrew/bin/gh · signed in", version: "2.62.0", status: "ok", latest: "2.62.0" },
        ]}
      />
    ),
    settings: (s) =>
      s === "Login mail" ? (
        <LoginMailView rows={LOGIN_MAILBOXES} mailApp={{ running: true, accounts: ["me@example.com", "team@example.net"], error: null }} apps={{ microsoft: true, google: false }} on={LOGIN_MAIL_ON} />
      ) : (
        <p className="text-[13px] text-ac-muted">{t("scene.section", { name: s })}</p>
      ),
  };
  if (view === "markdown") {
    // Agent markdown (road-to-a-chat-that-reads-well 2.4): every fixture as an assistant reply.
    return (
      <AcRoot className="h-full" mode={def.mode} style={vars as CSSProperties}>
        <div className="h-full space-y-4 overflow-y-auto bg-ac-bg px-6 py-4">
          <Bubble>{demo("Zeige mir die letzten 4 Änderungen als Tabelle")}</Bubble>
          {Object.entries(FIXTURES).map(([k, src]) => (
            <Markdown key={k} source={src} className="max-w-[86%]" />
          ))}
        </div>
      </AcRoot>
    );
  }
  if (view === "claude-settings") {
    // Settings › Claude Code with a made-up settings file (no IPC).
    const fake = async () => ({
      file: "~/.claude/settings.json",
      exists: true,
      valid: true,
      withheld: [],
      settings: {
        env: { CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "1", DISABLE_AUTOUPDATER: "1" },
        permissions: { allow: ["Read(**)", "Bash(git *)", "Bash(ls *)", "Bash(cat *)", "Bash(grep *)", "Bash(rg *)", "Bash(npm *)", "Bash(npx *)", "Bash(gh pr view*)", "Bash(gh pr list*)", "Bash(gh run view*)", "Bash(make *)"], defaultMode: "auto" },
        model: "opus[1m]",
        enabledPlugins: { "typescript-lsp@claude-plugins-official": true },
        hooks: { Stop: [{ hooks: [{ type: "command", command: "x" }] }], PreToolUse: [{ hooks: [{}, {}] }] },
        theme: "dark",
        skipAutoPermissionPrompt: true,
      },
      profiles: [
        { name: "work", state: "in-sync" as const, extras: [] },
        { name: "side", state: "pending" as const, extras: ["permissions.allow (+17)", "enabledPlugins.typescript-lsp@claude-plugins-official"] },
        { name: "home", state: "linked" as const, extras: [] },
      ],
    });
    return (
      <AcRoot className="h-full" mode={def.mode} style={vars as CSSProperties}>
        <ASProvider initial={emptyViewModel()} actions={() => ({})}>
          <div className="flex h-full bg-ac-bg">
            <SettingsPage current="Claude Code" onSection={() => {}}>
              <div className="flex min-w-0 flex-col gap-5">
                <ClaudeSettings load={fake} />
              </div>
            </SettingsPage>
          </div>
        </ASProvider>
      </AcRoot>
    );
  }
  if (view === "hints") {
    // Usage hints (road-to-a-chat-that-reads-well 6.2), one strip per kind.
    const b = (o: Partial<BarSession>): BarSession => ({ key: "k", hosted: true, chatAvailable: true, view: "chat", account: { name: "work", color: "teal", fiveH: 20, protect: 95 }, model: "Opus 4.7", thinking: null, contextPct: 10, tool: "claude", contextTokens: 20_000, cache: null, ...o });
    const variants = [
      b({ account: { name: "work", color: "teal", fiveH: 97, protect: 95 } }),
      b({ contextPct: 66, contextTokens: 660_200 }),
      b({ contextPct: 88, contextTokens: 176_000 }),
      b({ cache: { state: "warm", ttl: "5m", lastResponseAt: null, expiresAt: new Date(Date.now() + 42_000).toISOString(), resendTokens: null, source: "transcript" }, contextTokens: 182_000 }),
      b({ cache: { state: "cold", ttl: null, lastResponseAt: "2026-11-05T08:00:00Z", expiresAt: null, resendTokens: 240_000, source: "transcript" } }),
    ];
    return (
      <AcRoot className="h-full" mode={def.mode} style={vars as CSSProperties}>
        <div className="h-full space-y-3 bg-ac-bg p-4">
          {variants.map((v, i) => (
            <div key={i} className="overflow-hidden rounded-[10px] border border-ac-line">
              <HintStrip s={v} dismissed={new Set()} onDismiss={() => {}} onAction={() => {}} />
            </div>
          ))}
        </div>
      </AcRoot>
    );
  }
  if (view === "tray" || view === "tray-codex") {
    const noop = () => {};
    return (
      <AcRoot className="h-full" mode={def.mode} style={vars as CSSProperties}>
        <div className="flex h-full items-start justify-center bg-ac-bg p-5">
          <V3Tray needs={allNeeds(data)} away={data.away} sessions={data.sessions} accounts={data.limits} nowMs={data.nowMs} ready appFor={(a) => (a.signIn ? undefined : { name: a.tool === "claude" ? "Claude Desktop" : "Codex Desktop", onOpen: noop })} on={{ verb: noop, moreNeeds: noop, away: noop, session: noop, moreSessions: noop, account: noop, signIn: noop, start: noop, open: noop }} />
        </div>
      </AcRoot>
    );
  }
  if (view === "firstrun") {
    const noop = () => {};
    return (
      <AcRoot className="h-full" mode={def.mode} style={vars as CSSProperties}>
        <FirstRun
          tools={[
            { id: "claude", name: "Claude Code", detail: t("scene.toolSignedIn", { dir: "~/.claude" }), signedIn: true, installed: true },
            { id: "codex", name: "Codex CLI", detail: t("scene.toolSignedIn", { dir: "~/.codex" }), signedIn: true, installed: true },
            { id: "antigravity", name: "Antigravity", detail: t("scene.notInstalled"), signedIn: false, installed: false },
          ]}
          shell={{ file: "~/.zshrc", lines: ['eval "$(agent-switch shell-init zsh)"'] }}
          on={{ add: noop, install: noop, addAll: noop, addAnother: noop, applyShell: noop, done: noop }}
        />
      </AcRoot>
    );
  }
  return (
    <AcRoot className="h-full" mode={def.mode} style={vars as CSSProperties}>
      {/* The app's 2.11 sheets (the account's profile flyout) read the store: the window gets one built from the fixture's accounts. */}
      <ASProvider initial={fixtureViewModel(data.accounts)} actions={() => ({})}>
        <FixtureWindow data={data} slots={slots} platform={platform} layout={layout} onView={(key, v) => setViews((p) => ({ ...p, [key]: v }))} />
        <OverlayHost />
      </ASProvider>
    </AcRoot>
  );
}

/** The window with the act the canvas answers: a view switch, and Accounts › More opening the profile flyout as in the app. */
function FixtureWindow({ data, slots, platform, layout, onView }: { data: V3Data; slots: V3Slots; platform: SceneOptions["platform"]; layout: SceneOptions["layout"]; onView: (key: string, view: "chat" | "terminal") => void }) {
  const s = useAS();
  const act = (a: V3Action) => {
    if (a.type === "view") return onView(a.key, a.view);
    if (a.type === "account" && a.op === "more" && a.key) return s.open({ kind: "account", id: a.key });
    console.log("[act]", JSON.stringify(a).slice(0, 200));
  };
  return <V3Window data={data} slots={slots} platform={platform} layout={layout && { load: () => layout, save: () => {} }} act={act} />;
}

const WINDOW_KEY: Record<string, string> = { "5h": "five_hour", week: "seven_day", "week · Opus": "seven_day_opus" };

/** The fixture's page accounts as the store's accounts, keyed by the page's key (the flyout opens by it). Pure. */
export function fixtureViewModel(accounts: readonly PageAccount[]): ViewModel {
  const vm = emptyViewModel(NOW);
  return {
    ...vm,
    accounts: accounts.map(
      (p): Account => ({
        id: p.key,
        tool: p.tool,
        name: p.name,
        identity: p.email ?? p.identity ?? null,
        plan: p.plan ?? null,
        label: p.label === "Work" || p.label === "Personal" || p.label === "Other" ? p.label : null,
        color: p.color,
        isDefault: p.isDefault,
        state: p.signIn ? "signed-out" : p.windows.some((w) => (w.used ?? 0) >= p.protect) ? "near-limit" : "ready",
        windows: p.windows.map((w) => ({ key: WINDOW_KEY[w.label] ?? w.label, label: w.label, utilization: w.used, resetsAt: w.resetsAtMs == null ? null : new Date(w.resetsAtMs).toISOString() })),
        checkedAt: p.checkedMs,
        resetCredits: null,
        threshold: p.protect,
        protection: { enabled: p.protectOn ?? true, thresholdPct: p.protect },
        auth: null,
        surfaces: [],
        liveSessions: p.running,
        pools: [],
      }),
    ),
  };
}
