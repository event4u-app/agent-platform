/**
 * Both windows installed (road-to-an-environment-every-tree-can-start 11.3, the contract part): Nexus's window reads the
 * same `status --json` as Agent Environment's own window and shows the same environments and deadlines; an extend from
 * either window is in Nexus's next read. The stand-in product is packages/environment-ui's; AE's half of this test is
 * AE gui/src/both-windows.test.ts, and both compare with the same `truthOf` reading. `agent-nexus environment …` passes
 * the product's answer on whole (src/commands/environment.ts; tests/environment-cli.test.ts), so the stand-in answers in
 * its place here.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { extendArgs, fakeProduct, shown, truthOf } from "@event4u/environment-ui/testing";

const { create } = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("./cli-command.js", () => ({ Command: { create } }));

import { EXTEND_STEP, viewOf } from "./environment-bridge.js";
import { environmentExtend, environmentStatusAll } from "./ipc.js";

let product = fakeProduct();
const sent: string[][] = [];

beforeEach(() => {
  product = fakeProduct();
  sent.length = 0;
  create.mockImplementation((_program: string, args: string[]) => ({
    execute: async () => {
      sent.push(args);
      expect(args[0]).toBe("environment");
      return { ...product.run(args.slice(1)), stderr: "" };
    },
  }));
});

async function nexusShows() {
  // The window reads every machine (road-to-environments-wherever-they-run 3.2); on one machine, the same reading.
  const v = viewOf(await environmentStatusAll());
  if (v.kind !== "ok") throw new Error(`Nexus's window shows ${v.kind}`);
  return shown(v.environments);
}

const reading = () => truthOf(product.run(["status", "--json"]).stdout);

describe("Nexus's window and Agent Environment's window, both installed", () => {
  it("one status --json reading: Nexus shows exactly its environments, states and deadlines", async () => {
    expect(await nexusShows()).toEqual(reading());
    expect(sent).toEqual([["environment", "status", "--all-machines", "--json"]]);
  });

  it("an extend from Nexus is the product's own call, and Nexus's next read shows the later deadline", async () => {
    const before = reading();
    expect((await environmentExtend("shop.main", EXTEND_STEP)).ok).toBe(true);
    // The product's own call, naming this machine so a default machine never redirects it.
    expect(sent.at(-1)).toEqual(["environment", ...extendArgs("shop.main").slice(0, -1), "--machine", "local", "--json"]);
    const after = await nexusShows();
    expect(after).toEqual(reading());
    expect(after).not.toEqual(before);
    expect(Date.parse(after[0]!.lifetime!) - Date.parse(before[0]!.lifetime!)).toBe(3_600_000);
  });

  // The other window's adapter cannot be imported here (scripts/check-boundaries.mjs): AE gui/src/both-windows.test.ts pins that its Extend
  // sends exactly `extendArgs`, so sending `extendArgs` to the shared product stands for it.
  it("the product call Agent Environment's window's Extend sends (pinned in its own test) is in Nexus's next read", async () => {
    await nexusShows();
    product.run(extendArgs("shop.feature-x"));
    const after = await nexusShows();
    expect(after).toEqual(reading());
    expect(after.find((e) => e.id === "shop.feature-x")!.lifetime).toBe("2026-12-12T14:30:00Z");
  });

  it("an extend the product refuses changes nothing in the next read", async () => {
    const before = await nexusShows();
    const a = await environmentExtend("docs.main", EXTEND_STEP);
    expect(a.ok).toBe(false);
    expect(await nexusShows()).toEqual(before);
  });
});
