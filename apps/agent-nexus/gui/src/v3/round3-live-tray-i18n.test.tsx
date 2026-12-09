/** Round 3b: the live sessions board and the tray speak the app language, and the reply location
 *  of a session outside Nexus ("your terminal") is translated where it is shown. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { setLangForTests, t } from "../i18n/index.js";
import { LivePage } from "./live.js";
import { V3Tray } from "./tray.js";
import type { RowSession } from "./sessions.js";
import type { BarSession } from "./workbench.js";
import type { RunRow } from "./runs.js";
import type { AsEvent } from "./timeline.js";
import type { LimitAccount } from "./limits.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const s = (key: string, over: Partial<RowSession> = {}): RowSession => ({ key, title: `session ${key}`, state: "idle", account: { name: key.split("/")[1], nearLimit: false, color: "teal" }, branch: "main", pr: null, children: [], needsYou: false, ...over });
const bar = (key: string): BarSession | null => ({ key, hosted: key.endsWith("1"), where: "your terminal", chatAvailable: true, view: "terminal", account: { name: "work", color: "teal", fiveH: 40, protect: 90 }, model: "Opus 5.5", thinking: "High", contextPct: 85, contextTokens: 120_000, windowTokens: 1_000_000, startedMs: 0 });
const sessions = [
  s("claude/work/1", { state: "working", pr: { number: 7, ci: "SUCCESS", mergeable: "MERGEABLE" }, children: [{ id: "a", label: "Explore", kind: "subagent", state: "working", source: "hook" }] }),
  s("claude/work/2", { state: "needs-you", needsYou: true }),
  s("claude/side/3"),
];
const runs: RunRow[] = [{ id: "board:claude/work/1|arena", kind: "arena", label: "Arena · x", sessionKey: "claude/work/1", sessionTitle: "", running: true }];
const run = (id: string, kind: RunRow["kind"]): RunRow => ({ id: `board:claude/work/1|${id}`, kind, label: `${kind} ${id}`, sessionKey: "claude/work/1", sessionTitle: "", running: true });
const events: AsEvent[] = [
  { t: "message", id: "u1", role: "user", text: "fix it", images: 0 },
  { t: "usage", id: "m1", input: 10, output: 200, cacheRead: 5000, cacheWrite: 300 },
  { t: "tool.started", id: "t2", name: "Bash", summary: "npm test", input: {}, parentToolId: null },
  { t: "tool.finished", id: "t2", ok: false, summary: "1 failed" },
  { t: "notice", id: "c", kind: "compacted", text: "" },
  { t: "turn.end", ok: true, durationMs: 90_000, costUsd: null },
];

describe("the live sessions board in German", () => {
  it("the header, counts and filter speak German", () => {
    setLangForTests("de");
    render(<LivePage sessions={sessions} bar={bar} runs={runs} nowMs={0} onOpen={vi.fn()} />);
    expect(screen.getByText("Live-Sitzungen")).toBeTruthy();
    const head = within(screen.getByRole("banner"));
    expect(head.getByText("1 arbeitet")).toBeTruthy();
    expect(head.getByText("1 braucht dich")).toBeTruthy();
    expect(head.getByText("1 untätig")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Sitzungen" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Alle 3" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Braucht dich 1" })).toBeTruthy();
    expect(screen.getByText("Gehostet")).toBeTruthy();
    expect(screen.getByTitle("1 Subagent, 1 aktiv")).toBeTruthy();
    expect(screen.getByTitle("1 Arena aktiv")).toBeTruthy();
    expect(screen.getByTitle("session claude/work/1 — Details anzeigen")).toBeTruthy();
  });
  it("run counts agree with their noun in both languages", () => {
    const two = [run("a1", "arena"), run("a2", "arena"), run("c1", "council"), run("c2", "council"), run("p1", "panel"), run("p2", "panel")];
    render(<LivePage sessions={sessions} bar={bar} runs={two} nowMs={0} onOpen={vi.fn()} />);
    expect(screen.getByTitle("2 arenas running")).toBeTruthy();
    expect(screen.getByTitle("2 councils running")).toBeTruthy();
    expect(screen.getByTitle("2 panels running")).toBeTruthy();
    cleanup();
    setLangForTests("de");
    render(<LivePage sessions={sessions} bar={bar} runs={two} nowMs={0} onOpen={vi.fn()} />);
    expect(screen.getByTitle("2 Arenen aktiv")).toBeTruthy();
    expect(screen.getByTitle("2 Councils aktiv")).toBeTruthy();
    expect(screen.getByTitle("2 Panels aktiv")).toBeTruthy();
  });
  it("the flyout lists run kinds with agreeing plurals and the terminal badge stands alone", async () => {
    setLangForTests("de");
    const two = [run("a1", "arena"), run("a2", "arena"), run("c1", "council")];
    const ext = (k: string) => ({ ...bar(k)!, hosted: false, where: t("v3app.yourTerminal") });
    render(<LivePage sessions={sessions} bar={ext} runs={two} nowMs={0} onOpen={vi.fn()} />);
    expect(screen.queryByText("deinem Terminal")).toBeNull();
    expect(screen.getAllByText("Dein Terminal").length).toBeGreaterThan(0);
    await act(async () => fireEvent.click(document.querySelector<HTMLElement>('[data-live-session="claude/work/1"]')!));
    expect(screen.getByText("2 Arenen · 1 Council")).toBeTruthy();
  });
  it("English singular grammar", async () => {
    render(<LivePage sessions={sessions} bar={bar} runs={runs} nowMs={0} onOpen={vi.fn()} />);
    const head = within(screen.getByRole("banner"));
    expect(head.getByText("1 needs you")).toBeTruthy();
    expect(screen.getByTitle("1 subagent, 1 running")).toBeTruthy();
    expect(screen.getByTitle("1 arena running")).toBeTruthy();
  });
  it("the info flyout speaks German", async () => {
    setLangForTests("de");
    render(<LivePage sessions={sessions} bar={bar} runs={runs} nowMs={3 * 3600_000} onOpen={vi.fn()} read={async () => events} />);
    await act(async () => fireEvent.click(document.querySelector<HTMLElement>('[data-live-session="claude/work/1"]')!));
    const info = within(screen.getByRole("dialog", { name: "session claude/work/1 — Details" }));
    expect(info.getByText("Läuft in")).toBeTruthy();
    expect(info.getByText("120,000 Tokens")).toBeTruthy();
    expect(info.getByRole("button", { name: "Sitzung anzeigen" })).toBeTruthy();
    const conv = within(info.getByRole("region", { name: "Gespräch" }));
    expect(conv.getByText("Deine Nachrichten")).toBeTruthy();
    expect(conv.getByText("Verdichtet").nextElementSibling?.textContent).toBe("einmal");
    expect(conv.getByText(/1 fehlgeschlagen/)).toBeTruthy();
    expect(within(info.getByRole("region", { name: "Tokens bisher" })).getByText("Ausgabe")).toBeTruthy();
    expect(within(info.getByRole("region", { name: "Arbeit" })).getByText("Pull Request").nextElementSibling?.textContent).toContain("CI erfolgreich");
  });
});

describe("the tray in German", () => {
  const acc: LimitAccount = { key: "claude/work", tool: "claude", name: "work", color: "teal", protect: 98, next: false, signIn: false, checkedMs: 0, windows: [{ label: "5h", used: 20, resets: 0 }] } as unknown as LimitAccount;
  const on = { verb: vi.fn(), moreNeeds: vi.fn(), away: vi.fn(), session: vi.fn(), moreSessions: vi.fn(), account: vi.fn(), signIn: vi.fn(), start: vi.fn(), open: vi.fn() };
  it("buttons, tab label, limits and the more-link speak German", () => {
    setLangForTests("de");
    const many = [1, 2, 3, 4, 5, 6, 7].map((i) => s(`claude/work/${i}`));
    render(<V3Tray nowMs={0} needs={[]} away={null} sessions={many} accounts={[acc]} on={on} />);
    expect(screen.getByTitle("Agent Nexus öffnen")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Agent Nexus öffnen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sitzung starten" })).toBeTruthy();
    expect(screen.getByText("2 weitere ›")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Limits" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Tool" })).toBeTruthy();
  });
  it("English keeps today's wording", () => {
    render(<V3Tray nowMs={0} needs={[]} away={null} sessions={[]} accounts={[]} on={on} />);
    expect(screen.getByRole("button", { name: "Start session" })).toBeTruthy();
  });
});
