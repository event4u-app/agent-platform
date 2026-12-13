/**
 * Both windows installed (road-to-an-environment-every-tree-can-start 11.3, the contract part): this window reads the
 * same `status --json` as Agent Nexus's window and shows the same environments and deadlines; an extend from either
 * window is in this window's next read. The stand-in product is packages/environment-ui's; Nexus's half of this test is
 * Nexus gui/src/environment-both-windows.test.ts, and both compare with the same `truthOf` reading.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { extendArgs, fakeProduct, shown, truthOf } from "@event4u/environment-ui/testing";
import { allowedShape } from "./cli-allowlist.js";

let product = fakeProduct();
const sent: string[][] = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, payload?: { args?: string[] }) => {
    if (cmd !== "environment_cli") return null;
    const args = payload!.args!;
    sent.push(args);
    if (allowedShape("main", args) === null) throw new Error(`refused: agent-environment ${args.join(" ")}`);
    return { ...product.run(args), stderr: "" };
  }),
}));

const { EXTEND_BY, extend, listEnvironments } = await import("./ipc.js");

beforeEach(() => {
  product = fakeProduct();
  sent.length = 0;
});

const reading = () => truthOf(product.run(["status", "--json"]).stdout);
const aeShows = async () => shown(await listEnvironments());

describe("Agent Environment's window and Nexus's window, both installed", () => {
  it("one status --json reading: this window shows exactly its environments, states and deadlines", async () => {
    expect(await aeShows()).toEqual(reading());
    // This window reads every machine (wherever-they-run 3.2); on one machine that is the same reading.
    expect(sent).toEqual([["status", "--all-machines", "--json"]]);
  });

  it("an extend from this window is the product's own call, and the next read shows the later deadline", async () => {
    const before = reading();
    expect(EXTEND_BY).toBe("1h");
    await extend("shop.main");
    // The product's own call, naming this machine so a default machine never redirects it.
    expect(sent.at(-1)).toEqual([...extendArgs("shop.main").slice(0, -1), "--machine", "local", "--json"]);
    const after = await aeShows();
    expect(after).toEqual(reading());
    expect(Date.parse(after[0]!.lifetime!) - Date.parse(before[0]!.lifetime!)).toBe(3_600_000);
  });

  // The other window's adapter cannot be imported here (scripts/check-boundaries.mjs): Nexus gui/src/environment-both-windows.test.ts pins that its Extend
  // sends exactly `extendArgs`, so sending `extendArgs` to the shared product stands for it.
  it("the product call Nexus's window's Extend sends (pinned in its own test) is in this window's next read", async () => {
    await aeShows();
    product.run(extendArgs("shop.feature-x"));
    const after = await aeShows();
    expect(after).toEqual(reading());
    expect(after.find((e) => e.id === "shop.feature-x")!.lifetime).toBe("2026-12-12T14:30:00Z");
  });

  it("an extend the product refuses is an error here and changes nothing in the next read", async () => {
    const before = await aeShows();
    await expect(extend("docs.main")).rejects.toThrow(/not running/);
    expect(await aeShows()).toEqual(before);
  });
});
