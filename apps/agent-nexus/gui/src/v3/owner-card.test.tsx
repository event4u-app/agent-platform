/**
 * The owner card on every approval surface (harness roadmap 4.6): the chat's
 * approval card and the Needs-you row. Action, target and how it was resolved,
 * loss in numbers, undoable or not, the quoted owner sentence, the doubt and
 * the reach of "always" — in English and in German.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import { ChatTimeline } from "./chat.js";
import { NeedRow, type NeedItem } from "./needs.js";
import { OwnerCardView, type OwnerCard } from "./owner-card.js";
import { fold, type AsEvent } from "./timeline.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const RM: OwnerCard = {
  tool: "Bash",
  summary: "rm -rf build",
  verbs: ["delete"],
  class: "C",
  target: { class: "local", source: "none" },
  loss: { untracked: 2, modified: 1, orphanedCommits: 0, stashEntries: 0, planDestroy: 0, statement: null, outward: false },
  lossState: "computed",
  undoable: "no",
  quote: { text: "löschen den Ordner build", found: false, reason: "the sentence was spoken and not seen on screen", mode: "voice" },
  doubt: ["quote-not-typed"],
  reach: "project",
  shadow: "ask",
};

const PUSH: OwnerCard = {
  tool: "Bash",
  summary: "git push origin main",
  verbs: ["push"],
  class: "C",
  target: { class: "production", source: "flag", value: "main" },
  loss: null,
  lossState: "not-computed",
  undoable: "no",
  quote: null,
  doubt: ["target-production", "no-quote"],
  reach: null,
  shadow: "ask",
};

const card = () => screen.getByRole("group", { name: "What this would do" });

describe("owner card (harness 4.6)", () => {
  it("says the action, the target and how it was resolved, the loss in numbers, undo, the quote, the doubt and the reach", () => {
    render(<OwnerCardView card={RM} />);
    const c = within(card());
    expect(c.getByText("Deletes")).toBeTruthy();
    expect(c.getByText("This computer")).toBeTruthy();
    expect(c.getByText("no environment named it")).toBeTruthy();
    expect(c.getByText("2 untracked files · 1 changed file")).toBeTruthy();
    expect(c.getByText("Cannot be undone")).toBeTruthy();
    expect(c.getByText("“löschen den Ordner build”")).toBeTruthy();
    expect(c.getByText("Spoken and not seen on screen: not your typed words")).toBeTruthy();
    expect(c.getByText("The sentence was not typed by you")).toBeTruthy();
    expect(c.getByText("Always would allow it in this project")).toBeTruthy();
  });

  it("production, no quote, no reach: each said, nothing invented", () => {
    render(<OwnerCardView card={PUSH} />);
    const c = within(card());
    expect(c.getByText("Production")).toBeTruthy();
    expect(c.getByText("from a flag: main")).toBeTruthy();
    expect(c.getByText("Not computed")).toBeTruthy();
    expect(c.getByText("No sentence of yours asks for this")).toBeTruthy();
    expect(c.getByText("The target is production")).toBeTruthy();
    expect(c.getByText("Always is not offered without a known reach")).toBeTruthy();
  });

  it("a read: nothing lost, undoable, no doubt row", () => {
    render(<OwnerCardView card={{ ...PUSH, verbs: ["read"], class: "A", target: { class: "local", source: "none" }, lossState: "none", undoable: "yes", doubt: [], reach: "session" }} />);
    const c = within(card());
    expect(c.getByText("Nothing is lost")).toBeTruthy();
    expect(c.getByText("Can be undone")).toBeTruthy();
    expect(c.queryByText("Doubt")).toBeNull();
    expect(c.getByText("Always would allow it for this session")).toBeTruthy();
  });

  it("in German, every text of the card is German", () => {
    setLangForTests("de");
    render(<OwnerCardView card={RM} />);
    const c = within(screen.getByRole("group", { name: "Was das tun würde" }));
    expect(c.getByText("Löscht")).toBeTruthy();
    expect(c.getByText("Dieser Computer")).toBeTruthy();
    expect(c.getByText("2 nicht erfasste Dateien · 1 geänderte Datei")).toBeTruthy();
    expect(c.getByText("Nicht rückgängig zu machen")).toBeTruthy();
    expect(c.getByText("Immer würde es in diesem Projekt erlauben")).toBeTruthy();
  });

  it("the chat's approval card carries the owner card; an approval.card event replaces it", () => {
    const events: AsEvent[] = [{ t: "approval.requested", id: "r1", tool: "Bash", summary: "rm -rf build", input: {}, card: { ...RM, loss: null, lossState: "computing", undoable: "unknown" } }];
    const { unmount } = render(<ChatTimeline events={events} on={{ approve: vi.fn(), deny: vi.fn() }} />);
    expect(within(card()).getByText("Being computed")).toBeTruthy();
    unmount();
    const next = [...events, { t: "approval.card", id: "r1", card: RM } as AsEvent];
    expect((fold(next).rows[0] as { card?: OwnerCard }).card).toEqual(RM);
    render(<ChatTimeline events={next} on={{ approve: vi.fn(), deny: vi.fn() }} />);
    expect(within(card()).getByText("2 untracked files · 1 changed file")).toBeTruthy();
    // The person's buttons are the same as without a card.
    expect(screen.getByRole("button", { name: /Allow once/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Deny" })).toBeTruthy();
  });

  it("an approval without a card (a transcript, an older agent) shows as before", () => {
    render(<ChatTimeline events={[{ t: "approval.requested", id: "r1", tool: "Bash", summary: "ls", input: {} }]} on={{ approve: vi.fn(), deny: vi.fn() }} />);
    expect(screen.queryByRole("group", { name: "What this would do" })).toBeNull();
    expect(screen.getByText(/Claude wants to run a command/)).toBeTruthy();
  });

  it("the Needs-you row shows the card when it is open, and not when it is not", () => {
    const n: NeedItem = { id: "a", kind: "approval", subject: "s", who: "w", what: "wants to run", verb: "Allow", since: "", version: "1", card: RM };
    const { unmount } = render(<NeedRow n={n} top onVerb={vi.fn()} />);
    expect(within(card()).getByText("Cannot be undone")).toBeTruthy();
    unmount();
    render(<NeedRow n={n} onVerb={vi.fn()} />);
    expect(screen.queryByRole("group", { name: "What this would do" })).toBeNull();
  });

  describe("a browser call with uncertain writes (road-to-a-browser-the-agent-enters-by-its-own-door 4.4)", () => {
    const CLICK: OwnerCard = {
      ...RM,
      tool: "mcp__playwright__browser_click",
      summary: "click",
      verbs: ["write"],
      loss: null,
      lossState: "none",
      undoable: "unknown",
      quote: null,
      doubt: [],
      reach: null,
      browser: { family: "playwright", verb: "click", cls: "C", leg: "public", place: { origin: "https://example.com", class: "unknown", listed: false }, origins: 0, verdict: "ask", openUncertain: 2 },
    };

    it("says how many writes are uncertain and that none is retried", () => {
      render(<OwnerCardView card={CLICK} />);
      const row = screen.getByRole("status", { name: "2 browser writes in this session are uncertain — not retried" });
      expect(row.textContent).toBe("2 uncertain — not retried");
    });

    it("one, and in German", () => {
      render(<OwnerCardView card={{ ...CLICK, browser: { ...CLICK.browser!, openUncertain: 1 } }} />);
      expect(screen.getByRole("status", { name: "1 browser write in this session is uncertain — not retried" })).toBeTruthy();
      cleanup();
      setLangForTests("de");
      render(<OwnerCardView card={CLICK} />);
      const row = screen.getByRole("status", { name: "2 Browser-Schreibvorgänge in dieser Sitzung sind ungewiss — nicht wiederholt" });
      expect(row.textContent).toBe("2 ungewiss — nicht wiederholt");
    });

    it("none uncertain, or no browser part: no marker", () => {
      render(<OwnerCardView card={{ ...CLICK, browser: { ...CLICK.browser!, openUncertain: 0 } }} />);
      expect(screen.queryByRole("status", { name: /uncertain/ })).toBeNull();
      cleanup();
      render(<OwnerCardView card={RM} />);
      expect(screen.queryByRole("status", { name: /uncertain/ })).toBeNull();
    });

    it("the chat's approval card shows it from the card the bridge sends", () => {
      render(<ChatTimeline events={[{ t: "approval.requested", id: "r1", tool: CLICK.tool, summary: "click", input: {}, card: CLICK }]} on={{ approve: vi.fn(), deny: vi.fn() }} />);
      expect(screen.getByRole("status", { name: "2 browser writes in this session are uncertain — not retried" })).toBeTruthy();
    });
  });
});
