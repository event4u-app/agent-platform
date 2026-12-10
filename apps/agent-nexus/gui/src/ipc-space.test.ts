// The Space calls (road-to-a-memory-that-travels-with-its-owner 3.1–3.3): one `agent-nexus space … --json` per action,
// the body of a capture on stdin and never on argv, and every failure read from the bridge's JSON answer.
import { beforeEach, describe, expect, it, vi } from "vitest";

const cli = vi.hoisted(() => ({
  created: [] as string[][],
  answer: { code: 0, stdout: "{}", stderr: "" } as { code: number; stdout: string; stderr: string },
  written: [] as string[],
  ended: 0,
}));
vi.mock("./cli-command.js", () => ({
  Command: {
    create: (_p: string, args: string[]) => {
      cli.created.push(args);
      const out: ((d: string) => void)[] = [];
      const close: ((e: { code: number | null; signal: null }) => void)[] = [];
      return {
        execute: async () => ({ ...cli.answer, signal: null }),
        stdout: { on: (_e: string, cb: (d: string) => void) => out.push(cb) },
        stderr: { on: () => undefined },
        on: (e: string, cb: (x: { code: number | null; signal: null }) => void) => void (e === "close" && close.push(cb)),
        spawn: async () => ({
          write: async (d: string) => void cli.written.push(d),
          // The CLI answers once its stdin ends.
          end: async () => {
            cli.ended++;
            for (const cb of out) cb(cli.answer.stdout);
            for (const cb of close) cb({ code: cli.answer.code, signal: null });
          },
          kill: async () => undefined,
        }),
      };
    },
  },
}));

import * as ipc from "./ipc.js";

const ENTRY = { contract: 1, vault: "personal", zone: "items", id: "mj3k2p1qa-4f09c2", hash: "ab", header: { kind: "note", state: "open", title: "Idea", updated: "2026-12-10T09:00:00.000Z" }, body: "secret plan" };

describe("Space IPC", () => {
  beforeEach(() => {
    cli.created = [];
    cli.written = [];
    cli.ended = 0;
    cli.answer = { code: 0, stdout: "{}", stderr: "" };
  });

  it.each([
    [() => ipc.spaceStatus(), ["space", "status", "--json"]],
    [() => ipc.spaceList(), ["space", "list", "--json"]],
    [() => ipc.spaceShow("mj3k2p1qa-4f09c2"), ["space", "show", "mj3k2p1qa-4f09c2", "--json"]],
    [() => ipc.spaceAct("mj3k2p1qa-4f09c2", "done"), ["space", "done", "mj3k2p1qa-4f09c2", "--json"]],
    [() => ipc.spaceAct("mj3k2p1qa-4f09c2", "drop"), ["space", "drop", "mj3k2p1qa-4f09c2", "--json"]],
    [() => ipc.spaceHand("mj3k2p1qa-4f09c2", "/r/app", "note"), ["space", "hand", "mj3k2p1qa-4f09c2", "--repo", "/r/app", "--as", "note", "--json"]],
    [() => ipc.spaceHand("mj3k2p1qa-4f09c2", "/r/app", "knowledge", { ifHash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" }), ["space", "hand", "mj3k2p1qa-4f09c2", "--repo", "/r/app", "--as", "knowledge", "--confirm", "--if-hash", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "--json"]],
  ] as const)("%# runs the exact CLI line, once", async (call, args) => {
    cli.answer = { code: 0, stdout: JSON.stringify({ contract: 1 }), stderr: "" };
    await call();
    expect(cli.created).toEqual([[...args]]);
  });

  it("status: not installed is an answer, not a failure", async () => {
    cli.answer = { code: 0, stdout: JSON.stringify({ contract: 1, installed: false, install: "npm install -g @event4u/agent-space" }), stderr: "" };
    expect(await ipc.spaceStatus()).toEqual({ ok: true, value: { installed: false, install: "npm install -g @event4u/agent-space" } });
  });

  it("a failure is read from the JSON answer, whatever the exit", async () => {
    cli.answer = { code: 5, stdout: JSON.stringify({ contract: 1, installed: true, error: { reason: "timeout", message: "Agent Space is not available: it did not answer within 10 s" } }), stderr: "error: …" };
    expect(await ipc.spaceList()).toEqual({ ok: false, error: { reason: "timeout", message: "Agent Space is not available: it did not answer within 10 s" } });
    cli.answer = { code: 0, stdout: "not json", stderr: "" };
    expect(await ipc.spaceList()).toEqual({ ok: false, error: { reason: "not-json", message: "" } });
  });

  it("a CLI without `space` reads as lacking", async () => {
    cli.answer = { code: 1, stdout: "agent-nexus — one window for your agents\n\nusage …\n", stderr: "" };
    expect(await ipc.spaceStatus()).toEqual({ ok: false, error: { reason: "lacking", message: "" } });
  });

  it("add: the body goes on stdin, then stdin ends; it is never on argv", async () => {
    cli.answer = { code: 0, stdout: JSON.stringify(ENTRY), stderr: "" };
    const got = await ipc.spaceAdd({ kind: "note", title: "Idea", body: "secret plan", taint: "session" });
    expect(cli.created).toEqual([["space", "add", "--kind", "note", "--title", "Idea", "--taint", "session", "--body-file", "-", "--json"]]);
    expect(cli.created.flat().join(" ")).not.toContain("secret plan");
    expect(cli.written).toEqual(["secret plan"]);
    expect(cli.ended).toBe(1);
    expect(got).toMatchObject({ ok: true, value: { id: "mj3k2p1qa-4f09c2", kind: "note", title: "Idea" } });
  });

  it("add: a guard refusal comes back with its findings", async () => {
    cli.answer = { code: 4, stdout: JSON.stringify({ contract: 1, error: { exit: 4, message: "refused by the secret guard", findings: [{ rule: "aws", kind: "key", line: 3, column: 1 }] } }), stderr: "" };
    expect(await ipc.spaceAdd({ kind: "todo", title: "T", body: "x" })).toEqual({ ok: false, error: { reason: "refused", message: "refused by the secret guard", exit: 4, findings: [{ rule: "aws", kind: "key", line: 3, column: 1 }] } });
  });
});
