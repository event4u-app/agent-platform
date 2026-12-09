import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import type { BrowserListJson } from "../ipc.js";
import { InboxPopover, PeekCard, Switcher, type RecentSession } from "./overlays.js";
import { BrowserSeatSheet, seatText } from "./web-seat.js";
import { makeData } from "./design-fixture/scene.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const recent: RecentSession[] = [
  { key: "a", title: "Demo", state: "working", account: "work", color: "teal", branch: null, needsYou: true },
];

describe("overlays", () => {
  it("the switcher reads German", () => {
    setLangForTests("de");
    render(<Switcher recent={recent} pick={0} onClose={vi.fn()} />);
    expect(screen.getByLabelText("Zuletzt genutzte Sitzungen")).toBeTruthy();
    expect(screen.getByText("braucht dich")).toBeTruthy();
    expect(screen.getByText(/kein Repo/)).toBeTruthy();
  });
  it("the switcher keeps its English wording", () => {
    render(<Switcher recent={recent} pick={0} onClose={vi.fn()} />);
    expect(screen.getByLabelText("Recent sessions")).toBeTruthy();
    expect(screen.getByText("needs you")).toBeTruthy();
  });
  it("the peek card counts children with a plural", () => {
    setLangForTests("de");
    const f = { title: "T", lastActiveMs: null, tool: "claude", account: "work", color: "teal", model: null, thinking: null, branch: null, pr: null, children: 1, lastLine: null } as const;
    const { rerender } = render(<PeekCard f={f} nowMs={0} />);
    expect(screen.getByText(/1 Untereintrag$/)).toBeTruthy();
    rerender(<PeekCard f={{ ...f, children: 3 }} nowMs={0} />);
    expect(screen.getByText(/3 Untereinträge$/)).toBeTruthy();
  });
  it("the empty inbox reads German", () => {
    setLangForTests("de");
    render(<InboxPopover items={[]} history={[]} focusedId={null} nowMs={0} onVerb={vi.fn()} onAllLater={vi.fn()} />);
    expect(screen.getByLabelText("Braucht dich")).toBeTruthy();
    expect(screen.getByText("Im Moment braucht dich nichts.")).toBeTruthy();
  });
});

describe("web seat", () => {
  const list = { browsers: [], seats: [] } as unknown as BrowserListJson;
  const a = { key: "claude/work", tool: "claude", name: "work" };
  it("the seat sheet reads German", () => {
    setLangForTests("de");
    render(<BrowserSeatSheet a={a} color="teal" list={list} onPick={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("Browser für dieses Konto")).toBeTruthy();
    expect(screen.getByText("Fertig")).toBeTruthy();
    expect(screen.getByText(/Es ist kein unterstützter Browser installiert/)).toBeTruthy();
    expect(screen.getByText(/Die Trennung der Browserdaten/)).toBeTruthy();
  });
  it("the seat sheet keeps its English wording", () => {
    render(<BrowserSeatSheet a={a} color="teal" list={list} onPick={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("Done")).toBeTruthy();
    expect(screen.getByText(/No supported browser is installed\. Install Chrome/)).toBeTruthy();
  });
  it("seatText translates every seat kind and keeps the English one", () => {
    const names = (id: string) => id;
    expect(seatText(null, names)).toBe("Not chosen yet — the first open makes a folder of its own");
    expect(seatText({ kind: "own-folder", browser: "brave" } as never, names)).toBe("Its own folder in brave");
    expect(seatText({ kind: "linked", browser: "brave", profileName: "Me", profileDirectory: "Default", profileEmail: "me@x.io" } as never, names)).toBe("brave profile “Me” · me@x.io");
    setLangForTests("de");
    expect(seatText(null, names)).toBe("Noch nicht gewählt — beim ersten Öffnen entsteht ein eigener Ordner");
    expect(seatText({ kind: "own-folder", browser: "brave" } as never, names)).toBe("Eigener Ordner in brave");
    expect(seatText({ kind: "linked", browser: "brave", profileName: "Me", profileDirectory: "Default" } as never, names)).toBe("brave-Profil „Me“");
    expect(seatText({ kind: "none" } as never, names)).toBe("Absichtlich kein Browser");
  });
});

describe("design fixture scene", () => {
  it("chrome copy translates; the English fixture stays as the boards expect it", () => {
    const en = makeData({ theme: "darcula", accent: "theme" });
    expect(en.activity?.map((x) => x.text)).toContain("Guard policy loaded");
    expect(en.sessions[0]!.title).toBe("v3 engine: event store + ingest");
    setLangForTests("de");
    const de = makeData({ theme: "darcula", accent: "theme" });
    expect(de.activity?.map((x) => x.text)).toContain("Guard-Richtlinie geladen");
    expect(de.sessions[0]!.title).toBe("v3 engine: event store + ingest");
  });
});
