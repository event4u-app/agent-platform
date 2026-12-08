vi.mock("@tauri-apps/api/path", () => ({ homeDir: async () => "/Users/x" }));

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AgentSeatJson, BrowserListJson } from "../ipc.js";
import { AcRoot } from "../ui/AcRoot.js";
import { en } from "../i18n/en/index.js";
import { AgentSeatSection, type AgentSeatIpc } from "./agent-seat.js";
import { BrowserSeatSheet } from "./web-seat.js";

vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });

// Read through Vite (no @types/node in this browser bundle's typecheck); CRLF-safe by splitting on \r?\n.
const SOURCES = import.meta.glob("./agent-seat.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const base: AgentSeatJson = {
  provider: "claude",
  account: "work",
  seat: { browser: "chrome", path: "/f/agent", createdBy: "agent-nexus", origins: [], evaluate: false, openedByUser: null },
  folder: "/f/agent",
  folderExists: true,
  problems: [],
  lock: null,
  actAllowed: false,
};
const show = (over: Partial<AgentSeatJson> = {}): AgentSeatJson => ({ ...base, ...over });
const origins = [{ origin: "https://example.com", mode: "read" as const }, { origin: "https://docs.example.org", mode: "read" as const }];

function fakeIo(data: AgentSeatJson) {
  return {
    agentSeatShow: vi.fn(async () => data),
    agentSeatNew: vi.fn(async () => {}),
    agentSeatOpen: vi.fn(async () => {}),
    agentSeatOriginAdd: vi.fn(async () => {}),
    agentSeatOriginRm: vi.fn(async () => {}),
    agentSeatRemove: vi.fn(async () => {}),
  } satisfies AgentSeatIpc;
}

const list: BrowserListJson = {
  seats: [],
  browsers: [{ id: "chrome", name: "Chrome", isolatable: true, opens: "", profiles: [] }],
};
const mount = (io: ReturnType<typeof fakeIo>, toast = vi.fn()) =>
  render(
    <AcRoot>
      <BrowserSeatSheet
        a={{ key: "claude:work", tool: "claude", name: "work", identity: null }}
        color="blue"
        list={list}
        onPick={() => {}}
        onClose={() => {}}
        extra={<AgentSeatSection provider="claude" name="work" io={io} toast={toast} />}
      />
    </AcRoot>,
  );
const section = async () => within(await screen.findByRole("region", { name: en["agentSeat.title"] }));

afterEach(cleanup);

describe("Agent's browser section", () => {
  it("no seat: offers to create it, and creating reads again", async () => {
    const io = fakeIo(show({ seat: null, folderExists: false }));
    mount(io);
    const s = await section();
    fireEvent.click(s.getByRole("button", { name: en["agentSeat.create"] }));
    await waitFor(() => expect(io.agentSeatNew).toHaveBeenCalledWith("claude", "work"));
    await waitFor(() => expect(io.agentSeatShow).toHaveBeenCalledTimes(2));
    expect(s.queryByRole("button", { name: en["agentSeat.openSignIn"] })).toBeNull();
  });

  it("seat with origins: one row each with a read/act switch, add and remove", async () => {
    const io = fakeIo(show({ seat: { ...base.seat!, origins } }));
    mount(io);
    const s = await section();
    expect(s.getAllByRole("switch")).toHaveLength(2);
    fireEvent.change(s.getByPlaceholderText(en["agentSeat.originInput"]), { target: { value: "https://new.example.net" } });
    fireEvent.click(s.getByRole("button", { name: en["agentSeat.originAdd"] }));
    await waitFor(() => expect(io.agentSeatOriginAdd).toHaveBeenCalledWith("claude", "work", "https://new.example.net"));
    fireEvent.click(s.getByRole("button", { name: "Remove https://example.com" }));
    await waitFor(() => expect(io.agentSeatOriginRm).toHaveBeenCalledWith("claude", "work", "https://example.com"));
    fireEvent.click(s.getByRole("button", { name: en["agentSeat.openSignIn"] }));
    await waitFor(() => expect(io.agentSeatOpen).toHaveBeenCalledWith("claude", "work"));
  });

  it("the act switch is disabled with the owner-decision explanation, and never acts", async () => {
    const io = fakeIo(show({ seat: { ...base.seat!, origins } }));
    mount(io);
    const s = await section();
    for (const sw of s.getAllByRole("switch")) {
      expect((sw as HTMLButtonElement).disabled).toBe(true);
      expect(sw.getAttribute("aria-checked")).toBe("false");
      fireEvent.click(sw);
    }
    expect(s.getByText(en["agentSeat.actWaits"])).toBeTruthy();
    expect(io.agentSeatOriginAdd).not.toHaveBeenCalled();
  });

  it("a held lock shows who holds it", async () => {
    const io = fakeIo(show({ lock: { pid: 4242, session: "sess-9", startedAt: "2026-12-08T10:00:00Z" } }));
    mount(io);
    const s = await section();
    expect(s.getByText(/sess-9/)).toBeTruthy();
    expect(s.getByText(/4242/)).toBeTruthy();
  });

  it("problems and a missing folder are rows", async () => {
    const io = fakeIo(show({ folderExists: false, problems: [{ code: "agent-folder-missing", message: "The folder is gone" }] }));
    mount(io);
    const s = await section();
    expect(s.getByText(en["agentSeat.problem.agent-folder-missing"])).toBeTruthy();
    expect(s.queryByText("The folder is gone")).toBeNull();
    expect(s.getByText(/\/f\/agent · missing/)).toBeTruthy();
  });

  it("a damaged record offers Remove (asking first), never Create", async () => {
    const io = fakeIo(show({ seat: null, recordExists: true, problems: [{ code: "path-escapes", message: "raw english" }] }));
    mount(io);
    const s = await section();
    expect(s.queryByRole("button", { name: en["agentSeat.create"] })).toBeNull();
    expect(s.getByText(en["agentSeat.problem.path-escapes"])).toBeTruthy();
    fireEvent.click(s.getByRole("button", { name: en["agentSeat.remove"] }));
    expect(io.agentSeatRemove).not.toHaveBeenCalled();
    expect(s.getByText(en["agentSeat.removeAsk"])).toBeTruthy();
    fireEvent.click(s.getByRole("button", { name: en["agentSeat.remove"] }));
    await waitFor(() => expect(io.agentSeatRemove).toHaveBeenCalledWith("claude", "work"));
  });

  it("no record at all still offers Create", async () => {
    mount(fakeIo(show({ seat: null, recordExists: false })));
    const s = await section();
    expect(s.getByRole("button", { name: en["agentSeat.create"] })).toBeTruthy();
  });

  it("hides Open to sign in on Windows and says why", async () => {
    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    try {
      mount(fakeIo(show()));
      const s = await section();
      expect(s.queryByRole("button", { name: en["agentSeat.openSignIn"] })).toBeNull();
      expect(s.getByText(en["agentSeat.windowsOpen"])).toBeTruthy();
    } finally {
      ua.mockRestore();
    }
  });

  it("shows Open to sign in off Windows", async () => {
    mount(fakeIo(show()));
    const s = await section();
    expect(s.getByRole("button", { name: en["agentSeat.openSignIn"] })).toBeTruthy();
    expect(s.queryByText(en["agentSeat.windowsOpen"])).toBeNull();
  });

  it("an unknown problem code shows the generic line, raw text only as a tooltip", async () => {
    mount(fakeIo(show({ problems: [{ code: "something-new", message: "Raw CLI text" }] })));
    const s = await section();
    const line = s.getByText(en["agentSeat.problem.unknown"]);
    expect(line.getAttribute("title")).toBe("Raw CLI text");
    expect(s.queryByText("Raw CLI text")).toBeNull();
  });

  it("every known problem code has a translation", () => {
    for (const code of ["agent-seat-none", "record-malformed", "path-absolute", "path-escapes", "path-not-fixed", "origin-refused", "act-refused", "browser-not-isolatable", "browser-missing", "brand-mismatch", "agent-folder-missing", "agent-folder-symlink", "user-seat-folder", "native-profile", "lock-malformed", "lock-stale"]) {
      expect(en[`agentSeat.problem.${code}` as keyof typeof en], code).toBeTruthy();
    }
  });

  it("a failed action toasts a translated line without the raw CLI error", async () => {
    const io = fakeIo(show());
    io.agentSeatOriginAdd = vi.fn(async () => {
      throw new Error("agent-nexus: origin is not allowed (raw english)");
    });
    const toast = vi.fn();
    mount(io, toast);
    const s = await section();
    fireEvent.change(s.getByLabelText(en["agentSeat.originInput"]), { target: { value: "http://x" } });
    fireEvent.click(s.getByRole("button", { name: en["agentSeat.originAdd"] }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast.mock.calls[0]![0].text).toBe(en["agentSeat.toast.failed"]);
    expect(toast.mock.calls[0]![0].text).not.toMatch(/raw english/);
  });

  it("remove asks first", async () => {
    const io = fakeIo(show());
    mount(io);
    const s = await section();
    fireEvent.click(s.getByRole("button", { name: en["agentSeat.remove"] }));
    expect(io.agentSeatRemove).not.toHaveBeenCalled();
    expect(s.getByText(en["agentSeat.removeAsk"])).toBeTruthy();
    fireEvent.click(s.getByRole("button", { name: en["agentSeat.remove"] }));
    await waitFor(() => expect(io.agentSeatRemove).toHaveBeenCalledWith("claude", "work"));
  });

  it("an older CLI without agent-seat shows no section", async () => {
    const { CliLacksCommand } = await import("../ipc.js");
    const io = fakeIo(show());
    io.agentSeatShow.mockRejectedValueOnce(new CliLacksCommand("browser agent-seat"));
    mount(io);
    await waitFor(() => expect(io.agentSeatShow).toHaveBeenCalled());
    expect(screen.queryByRole("region", { name: en["agentSeat.title"] })).toBeNull();
  });
});

describe("the section uses the seat rows, not look-alikes", () => {
  it("every row is a seat row, the same marker the browser rows carry", async () => {
    const io = fakeIo(show({ seat: { ...base.seat!, origins }, lock: { pid: 1, session: "s", startedAt: "2026-12-08T10:00:00Z" }, problems: [{ code: "x", message: "m" }] }));
    mount(io);
    const root = await screen.findByRole("region", { name: en["agentSeat.title"] });
    const rows = root.querySelectorAll("[data-seat-row]");
    // folder, problem, lock, 2 origins, add-origin, sign-in, remove
    expect(rows.length).toBeGreaterThanOrEqual(8);
    // Anything row-shaped that is not a seat row is a look-alike.
    expect(root.querySelectorAll("li, [role=listitem], [role=row]")).toHaveLength(0);
    // The browsers above carry the same marker: one component family.
    const chrome = screen.getByRole("region", { name: "Chrome" });
    expect(chrome.querySelectorAll("[data-seat-row]").length).toBeGreaterThan(0);
    // The group is the browsers' group, the switch is the shared one.
    expect(root.getAttribute("data-seat-group")).not.toBeNull();
    expect(chrome.getAttribute("data-seat-group")).not.toBeNull();
    for (const sw of root.querySelectorAll('[role="switch"]')) expect(sw.className).toContain("rounded-full");
  });

  it("the source builds its rows from the shared components only", () => {
    const src = Object.values(SOURCES)[0]!.split(/\r?\n/).join("\n");
    expect(src).toMatch(/import \{[^}]*\bSeatRow\b[^}]*\} from "\.\/web-seat\.js"/);
    expect(src).toMatch(/import \{[^}]*\bSeatGroup\b[^}]*\} from "\.\/web-seat\.js"/);
    expect(src).toMatch(/import \{ Switch \} from "\.\.\/ui\/Switch\.js"/);
    // No private row/group/switch of its own.
    expect(src).not.toMatch(/function (Row|SeatRow|SeatGroup|Pick|Switch)\b/);
    expect(src).not.toMatch(/role="switch"/);
  });
});
