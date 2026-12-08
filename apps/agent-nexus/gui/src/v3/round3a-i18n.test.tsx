import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { setLangForTests, tables } from "../i18n/index.js";
import { ChangesWindow, WithoutPr, withoutPrText } from "./changes.js";
import type { ChangedFile } from "./panels.js";
import { Bubble, CopyConversation, ToolCard, EarlierTurns, PromptStrip, QuestionCard, SubagentRow, earlierLabel, staleCard } from "./chat.js";
import { noticeFor } from "./adapter/chats.js";
import { ModelPopover, StatusBar, SubviewBar, afterTurnDownWhy, engineDownText, hostedHint } from "./workbench.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const noop = vi.fn();
const F = (path: string): ChangedFile => ({ status: "M", path, added: 1, removed: 0 });
const files = [F("src/a.ts"), F("src/b.ts"), F("README.md")];

describe("the Changes window in German", () => {
  it("speaks German and keeps the English originals away", () => {
    setLangForTests("de");
    render(<ChangesWindow files={files} onReview={noop} onCommit={noop} onHide={noop} reviewAvailable={false} onRun={noop} withoutPr={{ ahead: 3, branch: "dev/v3" }} onCreatePr={noop} />);
    expect(screen.getByLabelText("Alle Dateien einbeziehen")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Änderungen prüfen" })).toBeTruthy();
    expect(screen.getByText("3 Commits auf dev/v3 ohne PR")).toBeTruthy();
    expect(screen.getByRole("tree", { name: "Geänderte Dateien" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Änderungen prüfen" }).getAttribute("title")).toBe("Review kommt mit der nächsten Version");
    expect(screen.queryByText("Review changes")).toBeNull();
    expect(screen.queryByLabelText("Include all files")).toBeNull();
  });
  it("plural counts come from tp()", () => {
    setLangForTests("de");
    expect(withoutPrText({ ahead: 1, branch: "x" })).toBe("1 Commit auf x ohne PR");
    render(<WithoutPr withoutPr={{ ahead: 2, branch: "x" }} onCreatePr={noop} />);
    expect(screen.getByText("PR erstellen…")).toBeTruthy();
    setLangForTests("en");
    expect(withoutPrText({ ahead: 1, branch: "x" })).toBe("1 commit on x without a PR");
    expect(withoutPrText({ ahead: 2, branch: "x" })).toBe("2 commits on x without a PR");
  });
});

describe("the chat pane in German", () => {
  it("strips, cards and notices speak German", () => {
    setLangForTests("de");
    render(<EarlierTurns prompts={3} load={async () => {}} />);
    expect(screen.getByText("Die Unterhaltung beginnt früher.")).toBeTruthy();
    expect(screen.getByText("3 frühere Prompts — mehr laden")).toBeTruthy();
    cleanup();
    render(<CopyConversation rows={[]} />);
    expect(screen.getByLabelText("Unterhaltung kopieren")).toBeTruthy();
    cleanup();
    render(<PromptStrip recent={["a", "b"]} first={null} latest />);
    expect(screen.getByRole("status", { name: "Deine letzte Nachricht" })).toBeTruthy();
    expect(screen.getByText("Kontext zeigen")).toBeTruthy();
    cleanup();
    render(<SubagentRow row={{ k: "subagent", id: "1", type: "Explore", description: "d", state: "failed" } as never} />);
    expect(screen.getByText("fehlgeschlagen")).toBeTruthy();
    expect(screen.getByText("Unteragent · aus dem Transkript")).toBeTruthy();
    cleanup();
    render(<QuestionCard row={{ k: "question", id: "q", questions: [{ question: "Welche?", options: ["A"], multiSelect: true }] } as never} onAnswer={noop} onSkip={noop} />);
    expect(screen.getByText("Antworten")).toBeTruthy();
    expect(screen.getByText("Überspringen")).toBeTruthy();
    expect(screen.getByPlaceholderText("Andere…")).toBeTruthy();
    expect(screen.queryByText("Skip")).toBeNull();
  });
  it("plurals and the notices", () => {
    setLangForTests("de");
    expect(earlierLabel(1)).toBe("1 früherer Prompt — mehr laden");
    expect(earlierLabel(0)).toBe("Frühere Schritte — mehr laden");
    expect(staleCard()).toMatch(/^Vor dem Öffnen dieses Chats gefragt/);
    expect(noticeFor({ t: "turn.end", ok: true, durationMs: 1, costUsd: null }, "Store")).toEqual({ kind: "success", title: "Store ist fertig", message: "Die Antwort ist beendet." });
    render(<Bubble images={2}>x</Bubble>);
    expect(screen.getByText("2 Bilder")).toBeTruthy();
    cleanup();
    render(<Bubble images={1}>x</Bubble>);
    expect(screen.getByText("1 Bild")).toBeTruthy();
    setLangForTests("en");
    expect(earlierLabel(2)).toBe("2 earlier prompts — load more");
    expect(staleCard()).toMatch(/^Asked before this chat opened/);
  });
});

describe("the tool card in German", () => {
  it("an edit tool keeps its language-independent label", () => {
    setLangForTests("de");
    const row = { k: "tool", name: "Edit", summary: "a.ts", state: "ok", diffs: [], result: "" } as never;
    render(<ToolCard row={row} />);
    expect(screen.getByText("Update")).toBeTruthy();
    expect(screen.queryByText("Ändern")).toBeNull();
  });
});

describe("the workbench in German", () => {
  it("the status bar, the sub-view bar and the model popover speak German", () => {
    setLangForTests("de");
    render(<StatusBar place={{ cwd: "/p/x", project: "x", branch: "main", worktree: true, ahead: 2, changed: 3 }} />);
    expect(screen.getByRole("contentinfo", { name: "Sitzungsstatus" })).toBeTruthy();
    expect(screen.getByLabelText("Arbeitsordner /p/x, Pfad kopieren")).toBeTruthy();
    expect(screen.getByText("3 geändert")).toBeTruthy();
    expect(screen.getByTitle("Branch main · in einem Worktree")).toBeTruthy();
    cleanup();
    render(<SubviewBar parentTitle="Store" onBack={noop} label="Review" />);
    expect(screen.getByText("Zurück zu Store")).toBeTruthy();
    cleanup();
    render(<ModelPopover c={{ models: [], current: null, thinking: ["low", "high"], currentThinking: "low" }} tool="codex" onModel={noop} onThinking={noop} />);
    expect(screen.getByRole("dialog", { name: "Modell und Denkstufe" })).toBeTruthy();
    expect(screen.getByText(/^Gilt ab der nächsten Antwort\./)).toBeTruthy();
    expect(screen.queryByText(/Applies from/)).toBeNull();
  });
  it("the texts built in code speak German and English keeps today's wording", () => {
    setLangForTests("de");
    expect(engineDownText(0, 2 * 60_000, 2)).toMatch(/^Die Engine wurde vor 2 Min\. angehalten\. Gehostete Sitzungen laufen in tmux weiter;/);
    expect(afterTurnDownWhy()).toMatch(/^Der Hintergrunddienst ist angehalten/);
    expect(hostedHint()).toBe("hier tippen oder aus deinem Terminal anhängen");
    setLangForTests("en");
    expect(hostedHint()).toBe("type here, or attach from your terminal");
  });
});

describe("the three namespaces", () => {
  it("every key exists in both languages with the same placeholders", () => {
    const { en, de } = tables();
    const own = (k: string) => /^(changesView|chatPane|workbench)\./.test(k);
    const keys = Object.keys(en).filter(own);
    expect(keys.length).toBeGreaterThan(100);
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
    for (const k of keys) {
      expect(de[k], k).toBeTruthy();
      expect(ph(de[k]!), k).toBe(ph(en[k]!));
    }
    expect(Object.keys(de).filter(own).sort()).toEqual(keys.sort());
  });
});
