import { beforeEach, describe, expect, it, vi } from "vitest";

const { create, execute, recordDebug, recentAction } = vi.hoisted(() => {
  const execute = vi.fn(async () => ({ code: 0, stdout: "[]", stderr: "" }));
  const create = vi.fn(() => ({ execute }));
  return { create, execute, recordDebug: vi.fn(), recentAction: vi.fn(() => true) };
});
vi.mock("./cli-command.js", () => ({ Command: { create } }));
vi.mock("./debug-log.js", async (orig) => ({ ...(await orig<typeof import("./debug-log.js")>()), recordDebug, recentAction }));

import * as ipc from "./ipc.js";

describe("CLI calls in the debug log", () => {
  beforeEach(() => {
    recordDebug.mockReset();
    execute.mockReset();
    recentAction.mockReturnValue(true);
  });

  it("a read that succeeds is not written; one that fails is, with its error", async () => {
    execute.mockResolvedValue({ code: 0, stdout: "[]", stderr: "" });
    await ipc.listSessions(undefined, 20);
    expect(recordDebug).not.toHaveBeenCalled();
    execute.mockResolvedValue({ code: 1, stdout: "", stderr: "warn: x\nerror: no sessions folder\n    at main (index.js:3:1)\n\nNode.js v26.7.0\n" });
    // The caller may swallow it (an empty list); the log still has it.
    await ipc.listSessions(undefined, 20).catch(() => {});
    expect(recordDebug).toHaveBeenCalledWith(expect.objectContaining({ kind: "call", what: "sessions", ok: false, error: "error: no sessions folder", detail: { code: 1 } }));
  });

  it("a change is written by verb and key, never with the values it carried", async () => {
    execute.mockResolvedValue({ code: 0, stdout: "", stderr: "" });
    await ipc.renameSession("claude/w/abcd1234", "My secret title");
    const e = recordDebug.mock.calls[0][0];
    expect(e).toMatchObject({ kind: "call", what: "sessions name", key: "claude/w/abcd1234", ok: true });
    expect(JSON.stringify(e)).not.toContain("secret");
  });

  it("a change that succeeds with nothing done by the person a moment before is polling, and not written", async () => {
    recentAction.mockReturnValue(false);
    execute.mockResolvedValue({ code: 0, stdout: "", stderr: "" });
    await ipc.renameSession("claude/w/abcd1234", "x");
    expect(recordDebug).not.toHaveBeenCalled();
    execute.mockResolvedValue({ code: 1, stdout: "", stderr: "error: boom" });
    await ipc.renameSession("claude/w/abcd1234", "x").catch(() => {});
    expect(recordDebug, "a failure is written anyway").toHaveBeenCalledTimes(1);
  });

  it("a `--json` refusal with exit 0 counts as a failure", async () => {
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ ok: false, error: "a turn is running in the chat — switch after this turn" }), stderr: "" });
    await expect(ipc.viewSwitch("claude/w/abcd1234", "terminal")).rejects.toThrow(/switch after this turn/);
    expect(recordDebug).toHaveBeenCalledWith(expect.objectContaining({ what: "view", key: "claude/w/abcd1234", ok: false, error: "a turn is running in the chat — switch after this turn" }));
  });

  it("an owner-question call never writes its output into the log", async () => {
    const CANARY = "CANARY-e4-7f3a";
    execute.mockResolvedValue({ code: 1, stdout: `{"count":1,"repos":[{"questions":[{"title":"${CANARY}"}]}]\n${CANARY}`, stderr: `error: ${CANARY}` });
    await ipc.listOwnerQuestions().catch(() => {});
    execute.mockResolvedValue({ code: 2, stdout: JSON.stringify({ ok: false, error: CANARY }), stderr: "" });
    await expect(ipc.openOwnerQuestion("/r", "OQ-1")).rejects.toBeTruthy();
    execute.mockResolvedValue({ code: 2, stdout: JSON.stringify({ ok: false, error: "gone" }), stderr: "" });
    await ipc.openOwnerQuestion("/r", "OQ-1").catch(() => {});
    expect(recordDebug).toHaveBeenCalled();
    expect(JSON.stringify(recordDebug.mock.calls)).not.toContain(CANARY);
  });

  it("a Space call never writes an entry's text into the log, only the bridge's reason code", async () => {
    const CANARY = "CANARY-space-9c1d";
    execute.mockResolvedValue({ code: 4, stdout: JSON.stringify({ contract: 1, error: { exit: 4, message: `refused: ${CANARY}` } }), stderr: `error: ${CANARY}` });
    await ipc.spaceHand("mj3k2p1qa-4f09c2", "/r/app", "note", { ifHash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" });
    execute.mockResolvedValue({ code: 5, stdout: JSON.stringify({ contract: 1, installed: true, error: { reason: "timeout", message: CANARY } }), stderr: "" });
    await ipc.spaceShow("mj3k2p1qa-4f09c2");
    execute.mockResolvedValue({ code: 1, stdout: `{"title":"${CANARY}"`, stderr: CANARY });
    await ipc.spaceList();
    expect(recordDebug).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(recordDebug.mock.calls)).not.toContain(CANARY);
    expect(recordDebug.mock.calls.map((c) => c[0].error)).toEqual(["failed", "timeout", "failed"]);
  });
});
