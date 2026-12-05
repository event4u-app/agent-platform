// Privacy roadmap 4.2: Settings › General shows the classes of the stores
// Agent Nexus keeps, which of them hold session text, the credential check's
// hits and what its quarantine holds, with a re-arm when something is held.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setLangForTests } from "../../../i18n/index.js";
import { parsePrivacyStatus, type PrivacyStatus } from "../../../ipc.js";
import { AcRoot } from "../../../ui/AcRoot.js";
import { emptyViewModel } from "../../../vm/load.js";
import { ASProvider, useAS } from "../../../vm/store.js";
import { StoredDataGroup } from "./privacy.js";
import { installMemoryStorage } from "../../engines/test-storage.js";
import { readSnapshot, saveSnapshot } from "../../../vm/snapshot.js";

const ipcMock = vi.hoisted(() => ({ privacyStatus: vi.fn(), privacyRearm: vi.fn() }));
vi.mock("../../../ipc.js", async (orig) => ({ ...(await orig<typeof import("../../../ipc.js")>()), ...ipcMock }));

/** The shape `agent-nexus privacy status --json` prints (src/privacy-status.ts), trimmed. */
const REPORT = {
  schema: 1,
  product: "agent-nexus",
  stores: [
    { name: "claude-credentials", path: ".agent-switch/<provider>/<name>/config/.credentials.json", privacy: "secret", owner: "user", root: "home", written: true, guard: "none: a credential", status: "active", session_text: false },
    { name: "vault", path: ".agent-switch/library/<key>/", privacy: "personal", owner: "user", root: "home", written: true, guard: "none: a verbatim copy", status: "active", session_text: true },
    { name: "attention", path: ".agent-switch/attention.json", privacy: "personal", owner: "machine", root: "home", written: true, guard: "secret-guard", status: "active", session_text: true },
    { name: "activity", path: ".agent-switch/activity.jsonl", privacy: "personal", owner: "machine", root: "home", written: true, guard: "secret-guard", status: "active", session_text: false },
    { name: "pr-cache", path: ".agent-switch/pr-cache.json", privacy: "project", owner: "machine", root: "home", written: true, guard: "secret-guard", status: "active", session_text: false },
    { name: "protection", path: ".agent-switch/protection.json", privacy: "public", owner: "machine", root: "home", written: true, guard: "none: numbers", status: "active", session_text: false },
  ],
  totals: { stores: 6, written: 6, guarded: 3, unguarded: 3, by_privacy: { secret: 1, personal: 3, project: 1, public: 1 } },
  unguarded: [],
  hits: [
    { store: "activity", count: 3, categories: { "aws-access-key": 3 }, last: "2026-12-05T10:00:00.000Z", in_manifest: true },
    { store: "hook-events", count: 1, categories: { jwt: 1 }, last: "", in_manifest: true },
  ],
  quarantine: { stores: { activity: 2 }, total: 2, hint: "agent-nexus privacy rearm" },
};

const status = (over: Partial<PrivacyStatus> = {}): PrivacyStatus => ({ ...parsePrivacyStatus(REPORT), ...over });

function Toasts() {
  const s = useAS();
  return <ul data-testid="toasts">{s.toasts.map((x) => <li key={x.id}>{x.text}</li>)}</ul>;
}

function mount() {
  return render(
    <AcRoot>
      <ASProvider initial={emptyViewModel(1_800_000_000_000)} actions={() => ({})}>
        <StoredDataGroup />
        <Toasts />
      </ASProvider>
    </AcRoot>,
  );
}

beforeEach(() => {
  ipcMock.privacyStatus.mockResolvedValue(status());
  ipcMock.privacyRearm.mockResolvedValue({ working: true, replayed: 2, refused: 0, superseded: 0, held: 0 });
});
afterEach(() => {
  cleanup();
  setLangForTests("en");
  vi.clearAllMocks();
});

describe("parsePrivacyStatus", () => {
  it("keeps counts, session-text stores, hits and the quarantine; no path or guard text", () => {
    const p = parsePrivacyStatus(REPORT);
    expect(p).toEqual({
      byClass: { secret: 1, personal: 3, project: 1, public: 1 },
      sessionText: [
        { name: "vault", privacy: "personal" },
        { name: "attention", privacy: "personal" },
      ],
      hits: [
        { store: "activity", count: 3 },
        { store: "hook-events", count: 1 },
      ],
      quarantine: { total: 2, stores: { activity: 2 } },
    });
    expect(JSON.stringify(p)).not.toContain(".agent-switch");
  });

  it("reads an older report without session_text as no session-text store", () => {
    const old = { ...REPORT, stores: REPORT.stores.map(({ session_text: _, ...rest }) => rest) };
    expect(parsePrivacyStatus(old).sessionText).toEqual([]);
    expect(parsePrivacyStatus({})).toEqual({ byClass: {}, sessionText: [], hits: [], quarantine: { total: 0, stores: {} } });
  });
});

describe("Stored data", () => {
  it("shows the classes, the session-text stores, the hits and what is held", async () => {
    mount();
    expect(await screen.findByText("Secret 1 · Personal 3 · Project 1 · Public 1")).toBeTruthy();
    expect(screen.getByText("Stores that keep session text")).toBeTruthy();
    expect(screen.getByText("2 stores keep text from your sessions (prompts, transcripts, titles, summaries, messages): vault, attention")).toBeTruthy();
    expect(screen.getByText("The check kept a credential out of a store 4 times: activity 3, hook-events 1")).toBeTruthy();
    expect(
      screen.getByText("2 entries were written while the credential check was not working and stay held until they are checked: activity 2"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
    expect(document.body.textContent).not.toContain(".agent-switch");
  });

  it("re-arms the check, says what came of it and reads the status again", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    await waitFor(() => expect(ipcMock.privacyRearm).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("The credential check works: 2 written, 0 refused, 0 no longer needed.")).toBeTruthy();
    await waitFor(() => expect(ipcMock.privacyStatus).toHaveBeenCalledTimes(2));
  });

  it("says so when the check still does not work after a re-arm", async () => {
    ipcMock.privacyRearm.mockResolvedValue({ working: false, replayed: 0, refused: 0, superseded: 0, held: 1 });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    expect(await screen.findByText("The credential check still does not work; 1 entry stays held.")).toBeTruthy();
  });

  it("offers no re-arm when nothing is held, and names the empty cases", async () => {
    ipcMock.privacyStatus.mockResolvedValue(status({ sessionText: [], hits: [], quarantine: { total: 0, stores: {} } }));
    mount();
    expect(await screen.findByText("Nothing held back: every write passed the credential check.")).toBeTruthy();
    expect(screen.getByText("No store keeps text from your sessions.")).toBeTruthy();
    expect(screen.getByText("The check has not had to keep a credential out of a store on this machine.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  });

  it("shows that the list could not be read instead of guessing", async () => {
    ipcMock.privacyStatus.mockRejectedValue(new Error("no cli"));
    mount();
    expect(await screen.findByText("The list of stores could not be read.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  });

  it("clears the window's cached snapshots now, leaves the settings, and says how many went", async () => {
    installMemoryStorage();
    saveSnapshot("vm", { sessions: ["Release notes"] }, Date.now());
    localStorage.setItem("agent-switch.theme", "dark");
    mount();
    expect(await screen.findByText("Cached view of the last read")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear now" }));
    expect(await screen.findByText("Cleared 1 cached entry. The app fills it again from what it reads next.")).toBeTruthy();
    expect(readSnapshot("vm")).toBeNull();
    expect(localStorage.getItem("agent-switch.theme")).toBe("dark");
    fireEvent.click(screen.getByRole("button", { name: "Clear now" }));
    expect(await screen.findByText("Nothing cached to clear.")).toBeTruthy();
  });

  it("offers the clear even when the list of stores could not be read", async () => {
    ipcMock.privacyStatus.mockRejectedValue(new Error("no cli"));
    mount();
    expect(await screen.findByText("The list of stores could not be read.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear now" })).toBeTruthy();
  });

  it("speaks German when German is chosen", async () => {
    setLangForTests("de");
    mount();
    expect(await screen.findByText("Geheim 1 · Persönlich 3 · Projekt 1 · Öffentlich 1")).toBeTruthy();
    expect(screen.getByText("Gespeicherte Daten")).toBeTruthy();
    expect(screen.getByText("Speicher mit Sitzungstext")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Erneut prüfen" })).toBeTruthy();
    expect(screen.getByText("Zwischengespeicherte Ansicht")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Jetzt leeren" }));
    expect(await screen.findByText("Nichts zwischengespeichert, das geleert werden könnte.")).toBeTruthy();
  });
});
