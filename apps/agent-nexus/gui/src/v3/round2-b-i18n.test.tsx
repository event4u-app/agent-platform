import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import type { PrPlanJson } from "../ipc.js";
import { PrConfirm } from "./adapter/PrConfirm.js";
import { ReadOnlyTimeline } from "./adapter/slots.js";
import { Markdown } from "./markdown/Markdown.js";
import { data, slots } from "./window-fixture.js";
import type { TimelineState } from "./adapter/useTimeline.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const plan = (over: Partial<PrPlanJson> = {}): PrPlanJson => ({
  branch: "feat/x", head: "abcdef1234", base: "main", baseRemote: "origin", bases: ["main"], remote: "origin", ref: "refs/heads/feat/x",
  pushUrl: null, repo: "o/r", upstream: null, setsUpstream: true, ahead: 2, title: "T", uncommitted: 1, existing: null, problem: null,
  ...over,
} as PrPlanJson);

describe("PrConfirm", () => {
  it("reads German", () => {
    setLangForTests("de");
    const p = plan();
    render(<PrConfirm initial={p} state={{ plan: p, title: p.title }} replan={vi.fn()} />);
    expect(screen.getByText(/Pull Request/)).toBeTruthy();
    expect(screen.getByText("Titel")).toBeTruthy();
    expect(screen.getByLabelText("Titel des Pull Requests")).toBeTruthy();
    expect(screen.getByText(/1 nicht committete Datei/)).toBeTruthy();
  });
  it("keeps its English wording", () => {
    const p = plan();
    render(<PrConfirm initial={p} state={{ plan: p, title: p.title }} replan={vi.fn()} />);
    expect(screen.getByText(/Pushes/).textContent).toContain("2 commits");
    expect(screen.getByText(/1 uncommitted file stays out of it\./)).toBeTruthy();
  });
});

describe("Markdown chrome", () => {
  it("translates the copy button and the details fallback", () => {
    setLangForTests("de");
    render(<Markdown source={"```ts\nx\n```\n\n<details>\n<summary></summary>\nbody\n</details>"} />);
    expect(screen.getByLabelText("Code kopieren")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Code kopieren"));
  });
});

describe("session slots", () => {
  const loading = { loaded: false } as unknown as TimelineState;
  it("the read-only timeline loading line is German", () => {
    setLangForTests("de");
    render(<ReadOnlyTimeline t={loading} />);
    expect(screen.getByText("Die Unterhaltung wird gelesen…")).toBeTruthy();
  });
  it("a read error is German", () => {
    setLangForTests("de");
    render(<ReadOnlyTimeline t={{ loaded: true, error: "boom", events: [], earlier: null, hidden: {}, cut: false, newerThanFixtures: false, version: null } as unknown as TimelineState} terminal />);
    expect(screen.getByText("Die Unterhaltung konnte nicht gelesen werden: boom")).toBeTruthy();
  });
});

describe("window fixture", () => {
  it("its stand-in views read German", () => {
    setLangForTests("de");
    const { container } = render(<>{slots.usageHistory}{slots.pools}{slots.body("k")}</>);
    expect(container.textContent).toContain("Nutzungsverlauf");
  });
});

describe("fixture data", () => {
  it("keeps the demo session title as data in German", () => {
    setLangForTests("de");
    expect(data().sessions[0]!.title).toBe("Event store");
  });
});
