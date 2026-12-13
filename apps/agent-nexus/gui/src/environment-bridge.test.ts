/** The window side of the environment bridge (road-to-environments-started-from-nexus 2.1, 2.4, 2.6). */
import { afterEach, describe, expect, it } from "vitest";
import { environmentUiLanguage, type EnvironmentRecord } from "@event4u/environment-ui";
import { EXTEND_STEP, envForDir, envForPlace, envsInFolders, followNexusLanguage, freshWarnings, pathKey, viewOf, warningKey } from "./environment-bridge.js";
import { setLangForTests } from "./i18n/index.js";

afterEach(() => setLangForTests("en"));

function rec(id: string, dirs: Record<string, string>, over: Partial<EnvironmentRecord> = {}): EnvironmentRecord {
  return {
    schema: 1,
    id,
    project: "shop",
    tree: id,
    slot: 1,
    port: 47101,
    composeProject: `ae-${id}`,
    manifest: "/w/shop/environment.yml",
    url: `http://${id}.localhost:47101`,
    state: "ready",
    reason: null,
    trees: Object.fromEntries(Object.entries(dirs).map(([repo, dir]) => [repo, { dir, source: "tree" as const }])),
    clocks: {
      lifetime: { value: "8h", source: "built-in", deadline: "2026-12-12T18:00:00.000Z" },
      retention: { value: "7d", source: "built-in", deadline: null },
      share: { value: "2h", source: "built-in", deadline: null },
    },
    databases: [],
    secretKeys: [],
    links: [],
    switches: {},
    bind: { address: "127.0.0.1", shared: false },
    op: null,
    created: "2026-12-12T10:00:00.000Z",
    updated: "2026-12-12T10:00:00.000Z",
    ...over,
  };
}

describe("viewOf", () => {
  it("reads the environments of a status answer and gives each its own warnings", () => {
    const a = rec("shop-a", { shop: "/w/shop-a" });
    const b = rec("shop-b", { shop: "/w/shop-b" });
    const w = { env: "shop-b", clock: "lifetime", deadline: "2026-12-12T18:00:00.000Z", minutes: 12, message: "shop-b stops in 12 min" };
    const v = viewOf({ ok: true, value: { contract: 1, environments: [a, b], warnings: [w] } });
    expect(v.kind).toBe("ok");
    if (v.kind !== "ok") return;
    expect(v.environments.map((e) => e.id)).toEqual(["shop-a", "shop-b"]);
    expect(v.environments[0].warnings).toEqual([]);
    expect(v.environments[1].warnings).toEqual([{ clock: "lifetime", deadline: w.deadline }]);
    expect(v.warnings).toEqual([w]);
  });

  it("drops a warning whose clock it does not know, and one without a deadline", () => {
    const v = viewOf({ ok: true, value: { contract: 1, environments: [rec("x", { r: "/w/x" })], warnings: [{ env: "x", clock: "moon", deadline: "2026-12-12T18:00:00.000Z" }, { env: "x", clock: "share" }] } });
    expect(v.kind === "ok" && v.warnings).toEqual([]);
  });

  it("is absent when the product is not installed, with nothing else", () => {
    expect(viewOf({ ok: false, reason: "not-installed", message: "Agent Environment is not installed", code: 6 })).toEqual({ kind: "absent" });
  });

  it("is lacking when this Agent Nexus has no environment command", () => {
    expect(viewOf({ ok: false, reason: "lacking", message: "", code: 2 })).toEqual({ kind: "lacking" });
  });

  it("is unavailable on any other failure, with the product's message", () => {
    expect(viewOf({ ok: false, reason: "timeout", message: "Agent Environment is not available: it did not answer in time", code: 6 })).toEqual({ kind: "unavailable", message: "Agent Environment is not available: it did not answer in time" });
  });

  it("reads contract 2 and keeps the three statements of each record", () => {
    const said = { ...rec("shop-a", { shop: "/w/shop-a" }), reachable: { ok: true, at: "2026-12-12T10:00:00.000Z", detail: "every link and the gateway answered" }, verified: null };
    const v = viewOf({ ok: true, value: { contract: 2, environments: [said], warnings: [] } });
    expect(v.kind).toBe("ok");
    if (v.kind !== "ok") return;
    expect(v.environments[0]?.reachable?.ok).toBe(true);
    expect(v.environments[0]?.verified).toBeNull();
  });

  it("refuses another contract and an answer without environments", () => {
    expect(viewOf({ ok: true, value: { contract: 3, environments: [] } }).kind).toBe("unavailable");
    expect(viewOf({ ok: true, value: { contract: 1 } }).kind).toBe("unavailable");
  });
});

describe("paths", () => {
  it("compares folders the same way on every platform", () => {
    expect(pathKey("/w/shop-a/")).toBe(pathKey("/w/shop-a"));
    expect(pathKey("C:\\Work\\Shop")).toBe(pathKey("c:/work/shop/"));
    expect(pathKey("/W/Shop")).not.toBe(pathKey("/w/shop"));
  });

  it("finds the environment that has a part in a folder", () => {
    const envs = [rec("a", { shop: "/w/shop-a", api: "/w/api-a" }), rec("b", { shop: "C:\\w\\shop-b" })];
    expect(envForDir(envs, "/w/api-a/")?.id).toBe("a");
    expect(envForDir(envs, "c:/w/shop-b")?.id).toBe("b");
    expect(envForDir(envs, "/w/shop")).toBeNull();
    expect(envForDir(envs, null)).toBeNull();
  });

  it("prefers a running environment when two have a part in the folder", () => {
    const envs = [rec("old", { shop: "/w/shop" }, { state: "stopped" }), rec("new", { shop: "/w/shop" })];
    expect(envForDir(envs, "/w/shop")?.id).toBe("new");
  });

  it("lists the environments with a part in or under the given folders", () => {
    const envs = [rec("a", { shop: "/w/shop/trees/a" }), rec("b", { other: "/w/other" }), rec("c", { shop: "/w/shopping" })];
    expect(envsInFolders(envs, ["/w/shop"]).map((e) => e.id)).toEqual(["a"]);
    expect(envsInFolders(envs, []).map((e) => e.id)).toEqual([]);
  });
});

describe("envForPlace", () => {
  it("finds the environment whose part is the session's folder or holds it, a running one first", () => {
    const envs = [rec("old", { shop: "/w/shop" }, { state: "stopped" }), rec("new", { shop: "/w/shop" }), rec("o", { api: "C:\\w\\api" })];
    expect(envForPlace(envs, "/w/shop")?.id).toBe("new");
    expect(envForPlace(envs, "/w/shop/app/src/")?.id).toBe("new");
    expect(envForPlace(envs, "c:/w/api/x")?.id).toBe("o");
    expect(envForPlace(envs, "/w/shopping")).toBeNull();
    expect(envForPlace(envs, "/w")).toBeNull();
    expect(envForPlace(envs, null)).toBeNull();
  });
});

describe("warnings", () => {
  it("names each warning once per environment, clock and deadline", () => {
    const seen = new Set<string>();
    const w = { env: "a", clock: "lifetime" as const, deadline: "2026-12-12T18:00:00.000Z", minutes: 12, message: "" };
    expect(freshWarnings([w], seen)).toEqual([w]);
    expect(freshWarnings([w], seen)).toEqual([]);
    const moved = { ...w, deadline: "2026-12-12T19:00:00.000Z" };
    expect(freshWarnings([w, moved], seen)).toEqual([moved]);
    expect(seen.has(warningKey(moved))).toBe(true);
  });

  it("extends by one hour, as the product's own window", () => {
    expect(EXTEND_STEP).toBe("1h");
  });
});

describe("followNexusLanguage", () => {
  it("keeps the environment views in the window's language", () => {
    const stop = followNexusLanguage();
    setLangForTests("de");
    expect(environmentUiLanguage()).toBe("de");
    setLangForTests("en");
    expect(environmentUiLanguage()).toBe("en");
    stop();
  });
});

describe("review findings (lane envui1)", () => {
  it("reads a status answer that says the product is not installed as absent", () => {
    expect(viewOf({ ok: true, value: { contract: 1, installed: false, install: "npm install -g @event4u/agent-environment", environments: [], warnings: [] } })).toEqual({ kind: "absent" });
  });

  it("names who shared from the record's share block", () => {
    const shared = rec("s", { r: "/w/s" }, { bind: { address: "0.0.0.0", shared: true } });
    const v = viewOf({ ok: true, value: { contract: 1, environments: [{ ...shared, share: { by: "alice", until: "2026-12-12T18:00:00.000Z" } }] } });
    expect(v.kind === "ok" && v.environments[0].bind.sharedBy).toBe("alice");
  });

  it("keeps a backslash in a Unix folder name, and folds only Windows-shaped paths", () => {
    expect(pathKey("/work/a\\b")).not.toBe(pathKey("/work/a/b"));
    expect(pathKey("\\\\server\\Share\\x")).toBe(pathKey("//server/share/x"));
  });

  it("counts a tree beside the main checkout (<main>.worktrees/…) as the project's", () => {
    const envs = [rec("t", { shop: "/w/shop.worktrees/feature" }), rec("u", { shop: "/w/shopx.worktrees/f" })];
    expect(envsInFolders(envs, ["/w/shop"]).map((e) => e.id)).toEqual(["t"]);
  });

  it("says an unreadable answer in the window's language", () => {
    setLangForTests("de");
    const v = viewOf({ ok: true, value: { contract: 3, environments: [] } });
    expect(v.kind === "unavailable" && v.message).not.toMatch(/^contract/);
    const w = viewOf({ ok: true, value: { contract: 1 } });
    expect(w.kind === "unavailable" && w.message).not.toMatch(/no environments/);
  });
});
