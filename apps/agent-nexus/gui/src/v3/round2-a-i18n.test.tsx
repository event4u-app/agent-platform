import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { setLangForTests, tables } from "../i18n/index.js";
import { Stripe, TitleBar, leftItems, rightItems } from "./frame.js";
import { SummaryWindow, ChildrenWindow, prLine } from "./panels.js";
import { McpView } from "./mcp.js";
import { ToolsPage, updateNeeds } from "./tools.js";
import { TranscriptTerminal } from "./transcript-terminal.js";
import { TerminalImageStrip, addTerminalImages, forgetTerminalImages } from "./terminal-images.js";
import { EarlierNotShown } from "./subagent-view.js";

afterEach(() => {
  cleanup();
  forgetTerminalImages();
  setLangForTests("en");
});

const noop = vi.fn();

describe("frame, panels, MCP, tools and transcript pieces in German", () => {
  it("the title bar and stripes speak German", () => {
    setLangForTests("de");
    render(<TitleBar health="down" inbox={{ count: 2, ciFailing: false }} onHistory={noop} onSearch={noop} onStart={noop} onSettings={noop} onInbox={noop} onRestart={noop} />);
    expect(screen.getByText("Sitzung starten")).toBeTruthy();
    expect(screen.getByText("Engine angehalten")).toBeTruthy();
    expect(screen.getByLabelText("Verlauf")).toBeTruthy();
    expect(screen.getByLabelText("Benachrichtigungen")).toBeTruthy();
    cleanup();
    render(<Stripe side="left" items={leftItems(false, { arena: 0, council: 1, panel: 0 }, 3)} onSelect={noop} />);
    expect(screen.getByLabelText("Werkzeugfenster")).toBeTruthy();
    expect(screen.getByLabelText("Live-Sitzungen · 3 aktiv")).toBeTruthy();
    expect(rightItems(false, "8 commits").map((i) => i.label)).toContain("Änderungen · 8 commits");
  });
  it("English keeps today's wording", () => {
    expect(leftItems(false).map((i) => i.label)).toContain("Last 7 days");
    expect(rightItems(false, "x").map((i) => i.label)).toContain("Changes · x");
  });
  it("the summary window and prLine speak German", () => {
    setLangForTests("de");
    render(<SummaryWindow f={{ next: null, pr: null, git: { branch: null, worktree: false, changed: 0, ahead: null, behind: null }, limit: null, more: { id: "1", host: "h", library: "l", children: "c" } }} onNext={noop} onCreatePr={noop} onOpenPr={noop} onHide={noop} moreOpen={false} onToggleMore={noop} />);
    expect(screen.getByText("Noch kein PR")).toBeTruthy();
    expect(screen.getByText("sauber")).toBeTruthy();
    expect(prLine({ lifecycle: "OPEN", mergeable: "CONFLICTING", review: "APPROVED" })).toBe("offen · Konflikt · genehmigt");
  });
  it("the children window speaks German", () => {
    setLangForTests("de");
    render(<ChildrenWindow noun="Unteragenten" children={[]} onHide={noop} />);
    expect(screen.getByLabelText("Untergeordnete")).toBeTruthy();
  });
  it("the MCP view speaks German", () => {
    setLangForTests("de");
    render(<McpView accounts={[]} loading={false} onReveal={noop} />);
    expect(screen.getByText("Noch kein Claude- oder Codex-Konto.")).toBeTruthy();
  });
  it("the tools page and update items speak German", () => {
    setLangForTests("de");
    render(<ToolsPage rows={[{ id: "claude", name: "Claude Code", where: null, version: "1", status: "ok", latest: null }]} checking={false} on={{ check: noop, update: noop, install: noop }} />);
    expect(screen.getByText("Jetzt prüfen")).toBeTruthy();
    expect(screen.getByText("aktuell")).toBeTruthy();
    const [n] = updateNeeds([{ id: "claude", name: "Claude Code", role: "agent", present: true, version: "1", latest: "2", healthy: true }], "2026-11-02T12:00:00Z");
    expect(n!.detail).toBe("Laufende Sitzungen behalten die Version, mit der sie gestartet sind.");
  });
  it("the terminal transcript, image strip and subagent notice speak German", () => {
    setLangForTests("de");
    render(<TranscriptTerminal events={[]} />);
    expect(screen.getByText("Noch nichts im Transkript.")).toBeTruthy();
    cleanup();
    addTerminalImages("s1", ["/tmp/a.png", "/tmp/b.png"]);
    render(<TerminalImageStrip session="s1" read={async () => "data:,"} onOpen={noop} />);
    expect(screen.getByText("2 Bilder")).toBeTruthy();
    cleanup();
    render(<EarlierNotShown />);
    expect(screen.getByRole("status").textContent).toMatch(/^Frühere Schritte/);
  });
  it("every key of the four namespaces exists in both languages with the same placeholders", () => {
    const { en, de } = tables();
    const own = (k: string) => /^(frame|panels|mcpView|transcript)\./.test(k);
    const keys = Object.keys(en).filter(own);
    expect(keys.length).toBeGreaterThan(50);
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
    for (const k of keys) {
      expect(de[k], k).toBeTruthy();
      expect(ph(de[k]!), k).toBe(ph(en[k]!));
    }
  });
});

describe("review fixes", () => {
  it("a draft PR reads Entwurf in German and draft in English", () => {
    setLangForTests("de");
    expect(prLine({ lifecycle: "DRAFT", mergeable: "UNKNOWN", review: "" })).toBe("Entwurf");
    setLangForTests("en");
    expect(prLine({ lifecycle: "DRAFT", mergeable: "UNKNOWN", review: "" })).toBe("draft");
  });
});
