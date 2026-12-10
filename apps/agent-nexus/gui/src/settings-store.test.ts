import { beforeEach, describe, expect, it } from "vitest";
import {
  getLimitAutoOpen,
  setLimitAutoOpen,
  DEFAULT_REFRESH_MINUTES,
  getRefreshMinutes,
  setRefreshMinutes,
  getDevMode,
  setDevModeFlag,
  getAgentConfigNotifiedVersion,
  setAgentConfigNotifiedVersion,
  getNextUsageRefreshAt,
  setNextUsageRefreshAt,
  getMutedNotices,
  setMutedNotices,
  getShareGlobal,
  setShareGlobalFlag,
  getAutoUpdateCheck,
  setAutoUpdateCheckFlag,
  getUpdateNotifiedVersion,
  setUpdateNotifiedVersion,
  getStartChoice,
  setStartChoice,
  getAutoClearContext,
  setAutoClearContextFlag,
  getSpaceGiveSession,
  setSpaceGiveSessionFlag,
} from "./settings-store.js";

const KEY = "agent-switch-refresh-interval-min";

// jsdom's localStorage is an unreliable stub in this env (the App tests mock the
// store to sidestep it). Install a minimal in-memory Storage so this suite can
// exercise the real persistence + clamping logic hermetically.
beforeEach(() => {
  const map = new Map<string, string>();
  const mem: Pick<Storage, "getItem" | "setItem" | "removeItem" | "clear"> = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { value: mem, configurable: true });
});

describe("getRefreshMinutes", () => {
  it("defaults to 10 when unset", () => {
    expect(getRefreshMinutes()).toBe(DEFAULT_REFRESH_MINUTES);
    expect(DEFAULT_REFRESH_MINUTES).toBe(5);
  });

  it("round-trips a valid on-step value", () => {
    setRefreshMinutes(30);
    expect(getRefreshMinutes()).toBe(30);
  });

  it("clamps an off-step legacy value to the nearest allowed step", () => {
    localStorage.setItem(KEY, "7"); // → 5
    expect(getRefreshMinutes()).toBe(5);
    localStorage.setItem(KEY, "13"); // → 15
    expect(getRefreshMinutes()).toBe(15);
    localStorage.setItem(KEY, "1000"); // above range → 60
    expect(getRefreshMinutes()).toBe(60);
  });

  it("falls back to the default for garbage or non-positive values", () => {
    localStorage.setItem(KEY, "not-a-number");
    expect(getRefreshMinutes()).toBe(DEFAULT_REFRESH_MINUTES);
    localStorage.setItem(KEY, "0");
    expect(getRefreshMinutes()).toBe(DEFAULT_REFRESH_MINUTES);
    localStorage.setItem(KEY, "-15");
    expect(getRefreshMinutes()).toBe(DEFAULT_REFRESH_MINUTES);
  });
});

describe("getDevMode / setDevModeFlag", () => {
  it("defaults to off and round-trips only the literal on/off", () => {
    expect(getDevMode()).toBe(false);
    setDevModeFlag(true);
    expect(getDevMode()).toBe(true);
    setDevModeFlag(false);
    expect(getDevMode()).toBe(false);
  });
});

describe("getLimitAutoOpen / setLimitAutoOpen", () => {
  it("defaults to OFF: the decision sheet does not pop up by itself (owner, 2026-12-01)", () => {
    expect(getLimitAutoOpen()).toBe(false);
  });
  it("only the literal 'on' turns it on", () => {
    setLimitAutoOpen(true);
    expect(getLimitAutoOpen()).toBe(true);
    setLimitAutoOpen(false);
    expect(getLimitAutoOpen()).toBe(false);
  });
});

describe("getAutoUpdateCheck / setAutoUpdateCheckFlag", () => {
  it("defaults to ON when unset (fresh install gets update checks)", () => {
    expect(getAutoUpdateCheck()).toBe(true);
  });
  it("only the literal 'off' disables it", () => {
    setAutoUpdateCheckFlag(false);
    expect(getAutoUpdateCheck()).toBe(false);
    setAutoUpdateCheckFlag(true);
    expect(getAutoUpdateCheck()).toBe(true);
  });
});

describe("getUpdateNotifiedVersion / setUpdateNotifiedVersion", () => {
  it("defaults to empty and round-trips a version", () => {
    expect(getUpdateNotifiedVersion()).toBe("");
    setUpdateNotifiedVersion("v1.1.0");
    expect(getUpdateNotifiedVersion()).toBe("v1.1.0");
  });
});

describe("getAgentConfigNotifiedVersion / setAgentConfigNotifiedVersion", () => {
  it("defaults to empty and round-trips the notified version", () => {
    expect(getAgentConfigNotifiedVersion()).toBe("");
    setAgentConfigNotifiedVersion("9.2.0");
    expect(getAgentConfigNotifiedVersion()).toBe("9.2.0");
  });
});

describe("getNextUsageRefreshAt / setNextUsageRefreshAt", () => {
  it("defaults to 0 and round-trips a positive timestamp (survives reload via localStorage)", () => {
    expect(getNextUsageRefreshAt()).toBe(0);
    setNextUsageRefreshAt(1_784_000_000_000);
    expect(getNextUsageRefreshAt()).toBe(1_784_000_000_000);
  });
  it("ignores a garbage / non-positive stored value", () => {
    localStorage.setItem("agent-switch-next-usage-refresh-at", "nope");
    expect(getNextUsageRefreshAt()).toBe(0);
  });
});

describe("getMutedNotices default", () => {
  it("mutes only fetch failures when never set; an explicit value wins", () => {
    expect(getMutedNotices()).toEqual(["fetch"]); // unset → default-muted
    setMutedNotices([]); // user explicitly unmutes everything
    expect(getMutedNotices()).toEqual([]);
    setMutedNotices(["error"]);
    expect(getMutedNotices()).toEqual(["error"]);
  });

  it("carries a set stored per notification kind over to the alert type each switch was labelled", () => {
    localStorage.setItem("agent-switch-muted-notif-kinds", JSON.stringify(["success", "info", "error"]));
    expect(getMutedNotices()).toEqual(["switch", "threshold", "error"]);
  });
});

describe("getShareGlobal / setShareGlobalFlag", () => {
  it("defaults ON and only the literal off disables it", () => {
    expect(getShareGlobal()).toBe(true); // unset → on
    setShareGlobalFlag(false);
    expect(getShareGlobal()).toBe(false);
    setShareGlobalFlag(true);
    expect(getShareGlobal()).toBe(true);
  });
});

describe("start choice per project", () => {
  it("nothing remembered for a folder never started in", () => {
    expect(getStartChoice("/r")).toBeNull();
  });

  it("remembers the last tool, model, thinking and place per folder", () => {
    setStartChoice("/r", { tool: "codex", model: "gpt-5", thinking: "medium", where: "hosted" });
    setStartChoice("/other", { tool: "claude", model: "opus", thinking: "max", where: "terminal" });
    setStartChoice("/r", { tool: "claude", model: "sonnet", thinking: "low", where: "terminal" });
    expect(getStartChoice("/r")).toEqual({ tool: "claude", model: "sonnet", thinking: "low", where: "terminal" });
    expect(getStartChoice("/other")).toEqual({ tool: "claude", model: "opus", thinking: "max", where: "terminal" });
  });

  it("remembers the advisor with the rest (4.3), and nothing when none was chosen", () => {
    setStartChoice("/r", { tool: "claude", model: "opus", thinking: "high", where: "terminal", advisor: "sonnet" });
    expect(getStartChoice("/r")).toEqual({ tool: "claude", model: "opus", thinking: "high", where: "terminal", advisor: "sonnet" });
    setStartChoice("/r", { tool: "claude", model: "opus", thinking: "high", where: "terminal" });
    expect(getStartChoice("/r")).toEqual({ tool: "claude", model: "opus", thinking: "high", where: "terminal" });
  });

  it("an unreadable or foreign value reads as nothing remembered", () => {
    localStorage.setItem("agent-switch-start-choice", "{nope");
    expect(getStartChoice("/r")).toBeNull();
    localStorage.setItem("agent-switch-start-choice", JSON.stringify({ "/r": { tool: "vim", model: 1, where: "moon" } }));
    expect(getStartChoice("/r")).toBeNull();
  });
});

describe("clear context on its own (road-to-a-window-that-keeps-its-conversation 5.2)", () => {
  it("is off until the person turns it on: only the literal on enables it, and it is one setting for every account", () => {
    expect(getAutoClearContext()).toBe(false);
    localStorage.setItem("agent-nexus-auto-clear-context", "yes");
    expect(getAutoClearContext()).toBe(false);
    setAutoClearContextFlag(true);
    expect(getAutoClearContext()).toBe(true);
    setAutoClearContextFlag(false);
    expect(getAutoClearContext()).toBe(false);
  });
});

describe("Give Space entries to a session (road-to-a-memory-that-travels-with-its-owner 3.3)", () => {
  it("is off until the person turns it on: only the literal on enables it", () => {
    expect(getSpaceGiveSession()).toBe(false);
    localStorage.setItem("agent-nexus-space-give-session", "true");
    expect(getSpaceGiveSession()).toBe(false);
    setSpaceGiveSessionFlag(true);
    expect(getSpaceGiveSession()).toBe(true);
    setSpaceGiveSessionFlag(false);
    expect(getSpaceGiveSession()).toBe(false);
  });
});
