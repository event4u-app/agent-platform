import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { setLangForTests, t } from "../i18n/index.js";
import { LimitsPopover, LimitsStrip, paceFor, type LimitAccount } from "./limits.js";
import { runRows } from "./runs.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});
const NOW = Date.UTC(2026, 10, 2, 12);
const H = 3_600_000;
const acct = (over: Partial<LimitAccount> = {}): LimitAccount => ({
  key: "claude/side",
  tool: "claude",
  name: "side",
  color: "teal",
  protect: 98,
  next: false,
  signIn: false,
  checkedMs: NOW - 30_000,
  windows: [
    { label: "5h", used: 94, resetsAtMs: NOW + H, pace: paceFor("5h", NOW + H, NOW) },
    { label: "week · Opus", used: 97, resetsAtMs: NOW + 3 * 86_400_000, pace: 40 },
  ],
  ...over,
});

describe("limits in German", () => {
  it("a stale tooltip reads the bare age once, never 'alt' after 'vor'", () => {
    setLangForTests("de");
    render(<LimitsStrip accounts={[acct({ checkedMs: NOW - 20 * 60_000 })]} nowMs={NOW} openKey={null} onOpen={vi.fn()} onSignIn={vi.fn()} />);
    const tip = screen.getByText("side").closest("[role=button]")!.getAttribute("title")!;
    expect(tip).toMatch(/Gelesen vor 20m —/);
    expect(tip).not.toMatch(/alt/);
  });
  it("a stale tooltip in English keeps its wording", () => {
    render(<LimitsStrip accounts={[acct({ checkedMs: NOW - 20 * 60_000 })]} nowMs={NOW} openKey={null} onOpen={vi.fn()} onSignIn={vi.fn()} />);
    expect(screen.getByText("side").closest("[role=button]")!.getAttribute("title")).toMatch(/Read 20m old — refreshing/);
  });
  it("the weekly window says Woche in the strip, tooltip and popover; 5h and model stay", () => {
    setLangForTests("de");
    render(<LimitsStrip accounts={[acct()]} nowMs={NOW} openKey={null} onOpen={vi.fn()} onSignIn={vi.fn()} />);
    const row = screen.getByText("side").closest("[role=button]")!;
    expect(row.getAttribute("title")).toMatch(/Woche · Opus/);
    expect(row.getAttribute("title")).not.toMatch(/week/);
    expect(row.textContent).toMatch(/Woche Opus/);
    expect(row.textContent).not.toMatch(/week/);
    cleanup();
    render(<LimitsPopover a={acct()} nowMs={NOW} onMove={vi.fn()} onAccounts={vi.fn()} />);
    expect(document.body.textContent).not.toMatch(/week/);
    expect(document.body.textContent).toMatch(/Woche Opus/);
  });
  it("the weekly window in English is unchanged", () => {
    render(<LimitsStrip accounts={[acct()]} nowMs={NOW} openKey={null} onOpen={vi.fn()} onSignIn={vi.fn()} />);
    const row = screen.getByText("side").closest("[role=button]")!;
    expect(row.getAttribute("title")).toMatch(/week · Opus/);
    expect(row.textContent).toMatch(/week Opus/);
  });
  it("the near-limit badge fits the tray row", () => {
    setLangForTests("de");
    expect(t("limits.word.nearLimit")).toBe("Nahe am Limit");
  });
});

describe("run names come from the data, not from translated copy", () => {
  it("a panel row carries its own display name in German", () => {
    setLangForTests("de");
    const rows = runRows([{ key: "p", title: "x", panels: [{ command: "panel:decide", args: "plan.md", running: false }, { command: "panel:review", args: "", running: true }] }]);
    expect(rows.map((r) => r.name)).toEqual(["decide · plan.md", "review"]);
  });
});
