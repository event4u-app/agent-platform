import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-shell", () => ({ Command: { create: vi.fn() }, open: vi.fn() }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "tray", onFocusChanged: async () => () => {} }) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: vi.fn(), disable: vi.fn(), isEnabled: vi.fn(async () => false) }));

import { forwardedOverlay, type ForwardedOverlay } from "../../redesign/tray/bridge.js";
import { trayHandlers, trayReady } from "./V3TrayApp.js";
import { routeTrayOverlay } from "./V3App.js";

describe("tray actions reach their target in the main window", () => {
  it("a session, an account, Sign in, N more and Away each forward what they name", () => {
    const io = { forward: vi.fn(async (_o: ForwardedOverlay) => {}), need: vi.fn(async (_id: string) => {}), main: vi.fn(async () => {}) };
    const on = trayHandlers(io);
    on.session("claude/work/abc123");
    on.account("claude:work");
    on.signIn("codex:cx");
    on.moreNeeds();
    on.away();
    expect(io.forward.mock.calls.map((c) => c[0])).toEqual([{ kind: "session", id: "claude/work/abc123" }, { kind: "account", id: "claude:work" }, { kind: "reauth", accountId: "codex:cx" }, { kind: "notifications" }, { kind: "notifications" }]);
    // Each one survives the main side's whitelist.
    for (const [o] of io.forward.mock.calls) expect(forwardedOverlay(o)).toEqual(o);
    expect(io.main).not.toHaveBeenCalled();
    on.moreSessions();
    on.open();
    expect(io.main).toHaveBeenCalledTimes(2);
  });

  it("the main window opens a session as a tab, the inbox as its sheet, the rest as overlays", () => {
    const h = { start: vi.fn(), session: vi.fn(), inbox: vi.fn(), open: vi.fn() };
    routeTrayOverlay({ kind: "session", id: "claude/work/abc123" }, h);
    routeTrayOverlay({ kind: "notifications" }, h);
    routeTrayOverlay({ kind: "start" }, h);
    routeTrayOverlay({ kind: "reauth", accountId: "codex:cx" }, h);
    expect(h.session).toHaveBeenCalledWith("claude/work/abc123");
    expect(h.inbox).toHaveBeenCalled();
    expect(h.start).toHaveBeenCalled();
    expect(h.open).toHaveBeenCalledWith({ kind: "reauth", accountId: "codex:cx" });
    expect(forwardedOverlay({ kind: "reauth" })).toBeNull();
  });
});

describe("tray head", () => {
  it("the tray head's Ready: the health check's readiness, and not while an older engine runs (1.6)", () => {
    expect(trayReady(false, "ready", { state: "ready" })).toBeUndefined();
    expect(trayReady(true, "ready", { state: "ready" })).toBe(true);
    expect(trayReady(true, "degraded", { state: "ready" })).toBe(false);
    expect(trayReady(true, "ready", { state: "ready", older: { missing: null } })).toBe(false);
    expect(trayReady(true, "ready", { state: "ready", older: { missing: ["watch"] } })).toBe(false);
  });
});
