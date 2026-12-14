// `environment collisions --dir <folder> --json` (road-to-environments-that-leave-the-project-untouched 3.3): one
// read-only call, its answer checked field by field, a malformed entry dropped rather than shown half.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { create, execute } = vi.hoisted(() => {
  const execute = vi.fn();
  return { create: vi.fn((_program: string, _args: string[]) => ({ execute })), execute };
});
vi.mock("./cli-command.js", () => ({ Command: { create } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

import { environmentCollisions, parseCollisions } from "./ipc.js";

beforeEach(() => {
  create.mockClear();
  execute.mockReset();
});

const ran = (code: number, body: unknown) => ({ code, signal: null, stdout: typeof body === "string" ? body : JSON.stringify(body), stderr: "" });

describe("environmentCollisions", () => {
  it("runs one read-only call for the folder, nothing else", async () => {
    execute.mockResolvedValue(ran(0, { contract: 2, environment: "shop.main", check: "on", collisions: [] }));
    await environmentCollisions("C:\\Users\\me\\shop");
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]).toEqual(["agent-nexus", ["environment", "collisions", "--dir", "C:\\Users\\me\\shop", "--json"]]);
  });

  it("reads the collisions, each with its alias, network, projects and services", async () => {
    execute.mockResolvedValue(
      ran(0, {
        contract: 2,
        environment: "shop.main",
        check: "on",
        collisions: [{ alias: "db", network: "ae-shared", projects: ["shop", "billing"], services: ["db", "postgres"] }],
      }),
    );
    expect(await environmentCollisions("/w/shop")).toEqual({
      ok: true,
      value: { environment: "shop.main", check: "on", collisions: [{ alias: "db", network: "ae-shared", projects: ["shop", "billing"], services: ["db", "postgres"] }] },
    });
  });

  it("keeps check off and the folder without an environment apart", async () => {
    execute.mockResolvedValue(ran(0, { contract: 2, environment: "shop.main", check: "off", collisions: [] }));
    expect(await environmentCollisions("/w/shop")).toEqual({ ok: true, value: { environment: "shop.main", check: "off", collisions: [] } });
    execute.mockResolvedValue(ran(0, { contract: 2, environment: null, check: null, collisions: [] }));
    expect(await environmentCollisions("/elsewhere")).toEqual({ ok: true, value: { environment: null, check: null, collisions: [] } });
  });

  it("a failing call keeps the product's reason; an answer it cannot read is a failure", async () => {
    execute.mockResolvedValue(ran(1, { error: { reason: "manifest", message: "environment.yml is not valid" } }));
    expect(await environmentCollisions("/w/shop")).toEqual({ ok: false, reason: "manifest", message: "environment.yml is not valid", code: 1 });
    execute.mockResolvedValue(ran(0, "not json"));
    const a = await environmentCollisions("/w/shop");
    expect(a.ok).toBe(false);
    execute.mockResolvedValue(ran(0, { contract: 2, environment: "shop.main", check: "maybe", collisions: [] }));
    expect((await environmentCollisions("/w/shop")).ok).toBe(false);
  });
});

describe("parseCollisions", () => {
  it("drops a malformed entry and a non-text name, keeps the rest", () => {
    const value = parseCollisions({
      contract: 2,
      environment: "shop.main",
      check: "on",
      collisions: [
        { alias: "db", network: "ae-shared", projects: ["shop", 7, "billing"], services: ["db", null] },
        { alias: "", network: "ae-shared", projects: ["shop"], services: [] },
        { alias: "cache", projects: ["shop"], services: [] },
        { alias: "cache", network: "n", projects: "shop", services: [] },
        "db",
        null,
      ],
    });
    expect(value).toEqual({ environment: "shop.main", check: "on", collisions: [{ alias: "db", network: "ae-shared", projects: ["shop", "billing"], services: ["db"] }] });
  });

  it("a missing collisions list is none; a wrong environment or check is unreadable", () => {
    expect(parseCollisions({ contract: 2, environment: "e", check: "on" })).toEqual({ environment: "e", check: "on", collisions: [] });
    expect(parseCollisions({ contract: 2, environment: 3, check: "on", collisions: [] })).toBeNull();
    expect(parseCollisions({ contract: 2, environment: "e", check: true, collisions: [] })).toBeNull();
  });
});
