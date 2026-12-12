import { beforeEach, describe, expect, it, vi } from "vitest";

const { create, execute, spawn, invoke } = vi.hoisted(() => {
  const execute = vi.fn();
  const spawn = vi.fn();
  return { create: vi.fn(() => ({ execute, spawn })), execute, spawn, invoke: vi.fn() };
});
vi.mock("./cli-command.js", () => ({ Command: { create } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { setLangForTests } from "./i18n/index.js";
import { environmentKeepForever, environmentShare } from "./ipc.js";

beforeEach(() => {
  invoke.mockReset();
  setLangForTests("en");
});

describe("environmentShare / environmentKeepForever invoke the native commands (roadmap 2.3)", () => {
  it("environment_share gets the id, the operation, the minutes, the interface and the window's language, nothing else", async () => {
    invoke.mockResolvedValue({ kind: "ran", code: 0, stdout: JSON.stringify({ contract: 1, shared: true }), stderr: "" });
    const a = await environmentShare("shop.main", "share", 30);
    expect(invoke).toHaveBeenCalledWith("environment_share", { id: "shop.main", operation: "share", minutes: 30, iface: null, lang: "en" });
    expect(a).toEqual({ ok: true, value: { contract: 1, shared: true } });
    setLangForTests("de");
    await environmentShare("shop.main", "share-for", 15, "en0");
    expect(invoke).toHaveBeenLastCalledWith("environment_share", { id: "shop.main", operation: "share-for", minutes: 15, iface: "en0", lang: "de" });
    for (const call of invoke.mock.calls) expect(Object.keys(call[1] as object).sort()).toEqual(["id", "iface", "lang", "minutes", "operation"]);
  });

  it("environment_keep_forever gets the id and the language only", async () => {
    invoke.mockResolvedValue({ kind: "ran", code: 0, stdout: "{}", stderr: "" });
    await environmentKeepForever("shop.main");
    expect(invoke).toHaveBeenCalledWith("environment_keep_forever", { id: "shop.main", lang: "en" });
  });

  it("a dialog the person did not confirm is the answer 'cancelled', a refusal keeps the native text, a failing CLI keeps the product's reason", async () => {
    invoke.mockResolvedValueOnce({ kind: "cancelled" });
    expect(await environmentShare("shop.main", "share", 30)).toEqual({ ok: false, reason: "cancelled", message: "", code: null });
    invoke.mockRejectedValueOnce("Teilen aus dem Fenster geht hier nicht: tippe `agent-environment share shop.main`.");
    expect(await environmentShare("shop.main", "share", 30)).toEqual({ ok: false, reason: "refused", message: "Teilen aus dem Fenster geht hier nicht: tippe `agent-environment share shop.main`.", code: null });
    invoke.mockResolvedValueOnce({ kind: "ran", code: 2, stdout: JSON.stringify({ error: { reason: "needs", message: "needs a confirmation" } }), stderr: "" });
    const a = await environmentKeepForever("shop.main");
    expect(a.ok).toBe(false);
    if (!a.ok) expect([a.reason, a.message, a.code]).toEqual(["needs", "needs a confirmation", 2]);
  });
});
