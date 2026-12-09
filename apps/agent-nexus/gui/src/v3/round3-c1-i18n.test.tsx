import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import { BatchBar, Later, age, checkedAgo, duration, resetIn } from "./kit.js";
import { Menu, OpenInButton, OpenInMenu, type OpenFacts } from "./menus.js";
import { NeedsZone, keysFor, type NeedItem } from "./needs.js";
import { AccountsPage, AllSessionsPage, LibraryPage, type LibraryRow, type PageAccount, type TableSession } from "./pages.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const MIN = 60_000;
const H = 60 * MIN;
const NOW = Date.UTC(2026, 10, 2, 12);

describe("kit helpers", () => {
  it("keep their English output", () => {
    expect(duration(2 * 24 * H + 5 * H + 7 * MIN)).toBe("2d 5h");
    expect(duration(H + 18 * MIN)).toBe("1h 18m");
    expect(duration(45_000)).toBe("45s");
    expect(resetIn(5 * MIN)).toBe("↻ 5m");
    expect(age(14 * MIN)).toBe("14m old");
    expect(checkedAgo(20_000)).toBe("checked just now");
    expect(checkedAgo(MIN)).toBe("checked 1m ago");
  });
  it("read German with the compact units (only the day differs: T)", () => {
    setLangForTests("de");
    expect(duration(2 * 24 * H + 5 * H)).toBe("2T 5h");
    expect(duration(H + 18 * MIN)).toBe("1h 18m");
    expect(duration(45_000)).toBe("45s");
    expect(age(14 * MIN)).toBe("14m alt");
    expect(checkedAgo(20_000)).toBe("soeben geprüft");
    expect(checkedAgo(MIN)).toBe("geprüft vor 1m");
  });
  it("the batch bar and Later are German", () => {
    setLangForTests("de");
    const a = { onClear: vi.fn(), onPin: vi.fn(), onArchive: vi.fn(), onClean: vi.fn(), onEnd: vi.fn() };
    const { container } = render(<><BatchBar count={2} actions={a} /><Later onClick={vi.fn()} /></>);
    expect(screen.getByText("2 ausgewählt")).toBeTruthy();
    expect(screen.getByText("Anheften")).toBeTruthy();
    expect(screen.getByText("Beenden…")).toBeTruthy();
    expect(container.querySelector('[aria-label="Auswahl aufheben  Esc"]')).toBeTruthy();
    expect(screen.getByTitle("Später (L) — zurückstellen, bis sich etwas ändert")).toBeTruthy();
  });
  it("the compact batch bar names the count, English unchanged", () => {
    const a = { onClear: vi.fn(), onPin: vi.fn(), onArchive: vi.fn(), onClean: vi.fn(), onEnd: vi.fn() };
    render(<BatchBar count={3} compact actions={a} />);
    expect(screen.getByLabelText("Pin 3 selected")).toBeTruthy();
    cleanup();
    render(<BatchBar count={0} compact actions={a} />);
    expect(screen.getByLabelText("Pin selected")).toBeTruthy();
  });
});

describe("menus", () => {
  const facts = (over: Partial<OpenFacts> = {}): OpenFacts => ({ targets: [{ target: "vscode", label: "VS Code", kind: "editor", installed: true }, { target: "zed", label: "Zed", kind: "editor", installed: false }] as OpenFacts["targets"], defaultTarget: "vscode", lastUsed: null, agentApp: null, pr: { number: 7, url: "https://x/pull/7" }, focusable: false, ...over });
  it("the Open-in button reads German", () => {
    setLangForTests("de");
    render(<OpenInButton def={{ label: "VS Code", mono: "VS" }} open={false} onDefault={vi.fn()} onMenu={vi.fn()} />);
    expect(screen.getByText("Öffnen")).toBeTruthy();
    expect(screen.getByLabelText("Öffnen in…")).toBeTruthy();
    expect(screen.getByTitle("In VS Code öffnen (Standard) · ⌘O")).toBeTruthy();
  });
  it("the Open-in menu reads German and keeps its English", () => {
    render(<OpenInMenu f={facts()} onPick={vi.fn()} />);
    expect(screen.getByText("default")).toBeTruthy();
    expect(screen.getByText("PR #7")).toBeTruthy();
    cleanup();
    setLangForTests("de");
    render(<OpenInMenu f={facts()} onPick={vi.fn()} />);
    expect(screen.getByText("Standard")).toBeTruthy();
    expect(screen.getByText("Dateien")).toBeTruthy();
    expect(screen.getByText("Ziele einrichten…")).toBeTruthy();
    fireEvent.click(screen.getByText("Editor"));
    expect(screen.getByText("PR auf GitHub öffnen")).toBeTruthy();
    expect(screen.getByText("nicht installiert")).toBeTruthy();
  });
  it("an empty submenu says nothing was found", () => {
    setLangForTests("de");
    render(<OpenInMenu f={facts()} onPick={vi.fn()} />);
    fireEvent.click(screen.getByText("Dateien"));
    expect(screen.getByText("Auf diesem Mac nichts gefunden.")).toBeTruthy();
    render(<Menu items={[]} />);
  });
});

describe("needs", () => {
  const item = (over: Partial<NeedItem> = {}): NeedItem => ({ id: "a", kind: "approval", subject: "a", who: "w", what: "x", verb: "Allow", since: "2026-11-02T10:00:00Z", version: "1", ...over });
  it("keys line is German", () => {
    setLangForTests("de");
    expect(keysFor(item({ verb: "Focus terminal" }))).toBe("↵ Terminal öffnen · L später");
    expect(keysFor(item({ kind: "question", verb: "Reply" }))).toBe("↵ antworten · Y ja · L später");
    expect(keysFor(item(), false)).toBe("↵ einmal · ⌫ ablehnen · L später");
  });
  it("the verb is shown in German, the item keeps the English verb dispatch reads", () => {
    setLangForTests("de");
    expect(keysFor(item({ verb: "Open chat" }), false)).toBe("↵ Chat öffnen · Y einmal · ⌫ ablehnen · L später");
    expect(keysFor(item({ kind: "limit", verb: "Decide" }))).toBe("↵ entscheiden · L später");
    const onVerb = vi.fn();
    const it0 = item({ kind: "ci", verb: "Open checks" });
    render(<NeedsZone full items={[it0]} away={null} onVerb={onVerb} onMore={vi.fn()} onAway={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Checks öffnen" }));
    expect(onVerb).toHaveBeenCalledWith(it0);
    expect(it0.verb).toBe("Open checks");
  });
  it("an unknown verb is shown as it came", () => {
    setLangForTests("de");
    expect(keysFor(item({ kind: "update", verb: "Frobnicate" }))).toBe("↵ frobnicate · L später");
  });
  it("keys line keeps its English", () => {
    expect(keysFor(item({ verb: "Open chat" }), false)).toBe("↵ open chat · Y once · ⌫ deny · L later");
    expect(keysFor(item({ kind: "limit", verb: "Decide" }))).toBe("↵ decide · L later");
  });
  it("the zone chrome is German, with plural updates", () => {
    setLangForTests("de");
    const away = (n: number) => ({ finishedTurns: n, stoppedOnError: 0, resolved: 0, mergedPrs: 0, ciBreaks: 0 });
    const { rerender } = render(<NeedsZone full items={[]} away={null} onVerb={vi.fn()} onMore={vi.fn()} onAway={vi.fn()} />);
    expect(screen.getByText("Gerade braucht dich nichts.")).toBeTruthy();
    rerender(<NeedsZone items={[item()]} away={away(1)} onVerb={vi.fn()} onMore={vi.fn()} onAway={vi.fn()} />);
    expect(screen.getByText("Während du weg warst · 1 Update ›")).toBeTruthy();
    expect(screen.getByText("Braucht dich")).toBeTruthy();
    rerender(<NeedsZone items={[item()]} away={away(3)} onVerb={vi.fn()} onMore={vi.fn()} onAway={vi.fn()} />);
    expect(screen.getByText("Während du weg warst · 3 Updates ›")).toBeTruthy();
  });
});

const acct = (over: Partial<PageAccount> = {}): PageAccount => ({ key: "claude/work", tool: "claude", name: "work", color: "teal", protect: 98, next: false, signIn: false, checkedMs: NOW - 30_000, windows: [{ label: "5h", used: 39, resetsAtMs: null, pace: null }], email: "me@example.com", label: null, isDefault: true, running: 2, ...over });
const actions = () => ({ add: vi.fn(), refresh: vi.fn(), start: vi.fn(), signIn: vi.fn(), terminal: vi.fn(), more: vi.fn() });
const sess = (key: string, over: Partial<TableSession> = {}): TableSession => ({ key, title: `session ${key}`, state: "idle", live: true, tool: "claude", account: { name: "work", color: "teal" }, branch: "main", pr: null, model: "Opus", thinking: "high", contextPct: 40, lastActiveMs: NOW - 60_000, ...over });
const lib = (key: string, over: Partial<LibraryRow> = {}): LibraryRow => ({ key, name: `entry ${key}`, summary: null, tags: [], color: "teal", project: "agent-switch", branch: "main", pr: null, lastMs: NOW - 3_600_000, pinned: false, archived: false, vault: { state: "none", cleanupInDays: 20 }, transcript: true, ...over });

describe("pages", () => {
  const accounts = () => render(<AccountsPage nowMs={NOW} nextRefreshMs={5 * MIN} view="accounts" onView={vi.fn()} history={null} pools={null} poolCount={0} on={actions()} accounts={[acct(), acct({ key: "claude/b", name: "b", isDefault: false, running: 1, next: true })]} />);
  it("the Accounts page reads German", () => {
    setLangForTests("de");
    accounts();
    expect(screen.getByText("Konten", { selector: "h1" })).toBeTruthy();
    expect(screen.getByText("Standard")).toBeTruthy();
    expect(screen.getByText("2 laufen")).toBeTruthy();
    expect(screen.getByText("1 läuft")).toBeTruthy();
    expect(screen.getByText("nächste Aktualisierung in 5m")).toBeTruthy();
    expect(screen.getByText("Aktualisieren")).toBeTruthy();
    expect(screen.getByText("Genutzt in")).toBeTruthy();
    expect(screen.getAllByText("soeben geprüft").length).toBe(2);
    expect(screen.getByRole("button", { name: "Neue Sitzung mit work" })).toBeTruthy();
    expect(screen.getByText(/startet mit/)).toBeTruthy();
  });
  it("the Accounts page keeps its English", () => {
    accounts();
    expect(screen.getByText("2 running")).toBeTruthy();
    expect(screen.getByText("1 running")).toBeTruthy();
    expect(screen.getByText("next refresh in 5m")).toBeTruthy();
    expect(screen.getByText(/starts on/)).toBeTruthy();
  });
  const all = () => render(<AllSessionsPage nowMs={NOW} sessions={[sess("a"), sess("b", { account: { name: "side", color: "teal" }, pr: { number: 3, ci: "FAILURE" }, state: "needs-you" })]} onOpen={vi.fn()} batch={() => ({ onClear: vi.fn(), onPin: vi.fn(), onArchive: vi.fn(), onClean: vi.fn(), onEnd: vi.fn() })} />);
  it("All sessions reads German and keeps the Active head right-aligned", () => {
    setLangForTests("de");
    const { container } = all();
    expect(screen.getByText("Alle Sitzungen")).toBeTruthy();
    expect(screen.getByPlaceholderText("Filtern…")).toBeTruthy();
    expect(screen.getByText("Alle 2")).toBeTruthy();
    expect(screen.getAllByText("CI schlägt fehl").length).toBe(1);
    expect(screen.getByLabelText("session a auswählen")).toBeTruthy();
    const head = [...container.querySelectorAll("span")].find((s) => s.textContent === "Aktiv" && s.className.includes("text-right"));
    expect(head, "the last head stays right-aligned in German").toBeTruthy();
  });
  it("All sessions keeps its English", () => {
    const { container } = all();
    expect(screen.getByText("All 2")).toBeTruthy();
    expect(screen.getByText("CI failing")).toBeTruthy();
    expect([...container.querySelectorAll("span")].find((s) => s.textContent === "Active" && s.className.includes("text-right"))).toBeTruthy();
  });
  const library = () => render(<LibraryPage rows={[lib("a", { pinned: true }), lib("b", { archived: true, transcript: false, vault: { state: "unavailable" } })]} vaultBytes={2 * 1_048_576} autoKeep nowMs={NOW} on={{ autoKeep: vi.fn(), pin: vi.fn(), resume: vi.fn(), archive: vi.fn() }} />);
  it("the Library reads German", () => {
    setLangForTests("de");
    library();
    expect(screen.getByText("Bibliothek")).toBeTruthy();
    expect(screen.getByText("Angeheftet 1")).toBeTruthy();
    expect(screen.getByText("Archiviert 1")).toBeTruthy();
    expect(screen.getByText("Tresor 2.0 MB")).toBeTruthy();
    expect(screen.getByLabelText("Lösen")).toBeTruthy();
    expect(screen.getByText("nicht fortsetzbar")).toBeTruthy();
    expect(screen.getByText("Gesichert?")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("Name, Zusammenfassung, Ordner, Branch, PR…"), { target: { value: "zzz" } });
    expect(screen.getByText("Kein Eintrag passt zu „zzz“.")).toBeTruthy();
  });
  it("the Library keeps its English", () => {
    library();
    expect(screen.getByText("Pinned 1")).toBeTruthy();
    expect(screen.getByText("vault 2.0 MB")).toBeTruthy();
    expect(screen.getByText("can't resume")).toBeTruthy();
  });
});
