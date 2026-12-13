// road-to-an-environment-every-tree-can-start 11.3: with both products installed, the two windows show the same
// environments and deadlines, and an edit in one is visible in the other on its next read.
//
// Both windows read the same CLI answer. The product's own window runs `agent-environment status --json` and parses it
// with packages/environment-ui's `parseStatus` (AE gui/src/ipc.ts `listEnvironments`); this window runs
// `agent-nexus environment status --json`, which prints the product's answer as it came (src/commands/environment.ts),
// and reads it with `viewOf`. One answer through both readers must give the same ids, states, addresses and deadlines.
// The look of two installed windows side by side stays a person's; this pins what each window is given to draw.
import { CONTRACT, parseStatus, type EnvironmentRecord } from "@event4u/environment-ui";
import { describe, expect, it } from "vitest";

import { EXTEND_STEP, viewOf } from "./environment-bridge";

const base = (over: Partial<EnvironmentRecord> & { share?: { by: string } | null } = {}): EnvironmentRecord & { share?: { by: string } | null } => ({
  schema: 1,
  id: "shop.main",
  project: "shop",
  tree: "main",
  slot: 0,
  port: 47100,
  composeProject: "ae-shop-0",
  manifest: "/work/shop-environment/agent-environment.yml",
  url: "http://127.0.0.1:47100/",
  state: "ready",
  reason: null,
  trees: { api: { dir: "/work/shop-api", source: "main" } },
  clocks: {
    lifetime: { value: "8h", source: "setting", deadline: "2026-12-12T12:00:00Z" },
    retention: { value: "7d", source: "built-in", deadline: null },
    share: { value: "2h", source: "built-in", deadline: null },
  },
  databases: [],
  secretKeys: [],
  links: [],
  switches: {},
  bind: { address: "127.0.0.1", shared: false },
  op: null,
  created: "2026-12-12T08:00:00Z",
  updated: "2026-12-12T09:00:00Z",
  ...over,
});

/** `status --json` as the product prints it: two environments, one stopped, one shared with a share deadline. */
function statusText(lifetimeDeadline: string): string {
  return `${JSON.stringify(
    {
      contract: CONTRACT,
      environments: [
        base({ clocks: { ...base().clocks, lifetime: { value: "8h", source: "setting", deadline: lifetimeDeadline } } }),
        base({
          id: "shop.feature-x",
          tree: "feature-x",
          slot: 1,
          port: 47101,
          composeProject: "ae-shop-1",
          url: "http://192.168.1.20:47101/",
          bind: { address: "0.0.0.0", shared: true },
          share: { by: "person" },
          clocks: {
            lifetime: { value: "4h", source: "flag", deadline: "2026-12-12T14:00:00Z" },
            retention: { value: "7d", source: "built-in", deadline: null },
            share: { value: "1h", source: "flag", deadline: "2026-12-12T11:00:00Z" },
          },
        }),
        base({ id: "shop.old", tree: "old", slot: 2, port: 47102, composeProject: "ae-shop-2", state: "stopped", clocks: { lifetime: { value: "8h", source: "setting", deadline: null }, retention: { value: "7d", source: "built-in", deadline: "2026-12-19T10:00:00Z" }, share: { value: "2h", source: "built-in", deadline: null } } }),
      ],
      warnings: [{ env: "shop.main", clock: "lifetime", deadline: lifetimeDeadline, minutes: 10, message: "shop.main stops in 10 minutes" }],
    },
    null,
    2,
  )}\n`;
}

/** What each window draws per environment: the values a person compares between the two. */
const drawn = (e: EnvironmentRecord) => ({
  id: e.id,
  state: e.state,
  url: e.url,
  lifetime: e.clocks.lifetime.deadline,
  retention: e.clocks.retention.deadline,
  share: e.clocks.share.deadline,
});

/** The product's own window: `parseStatus` over the CLI's stdout. */
const ownWindow = (text: string) => parseStatus(text).map(drawn);

/** This window: `viewOf` over the same answer, passed through `agent-nexus environment status --json` unchanged. */
function nexusWindow(text: string) {
  const view = viewOf({ ok: true, value: JSON.parse(text) as Record<string, unknown> });
  if (view.kind !== "ok") throw new Error(`view is ${view.kind}`);
  return view.environments.map(drawn);
}

describe("both windows show the same environments and deadlines (11.3)", () => {
  it("one status --json answer gives both windows the same ids, states, addresses and deadlines", () => {
    const text = statusText("2026-12-12T12:00:00Z");
    expect(nexusWindow(text)).toEqual(ownWindow(text));
    expect(ownWindow(text).map((e) => e.id)).toEqual(["shop.main", "shop.feature-x", "shop.old"]);
  });

  it("an extend in either window is the same edit, and the next read shows it in both", () => {
    // Both windows send `lifetime <env> --extend 1h` (AE gui `EXTEND_BY`, this window's `EXTEND_STEP` via
    // ipc.environmentExtend): the same step, so it does not matter which window the person used.
    expect(EXTEND_STEP).toBe("1h");
    const before = statusText("2026-12-12T12:00:00Z");
    const after = statusText("2026-12-12T13:00:00Z");
    for (const read of [ownWindow, nexusWindow]) {
      expect(read(before).find((e) => e.id === "shop.main")?.lifetime).toBe("2026-12-12T12:00:00Z");
      expect(read(after).find((e) => e.id === "shop.main")?.lifetime).toBe("2026-12-12T13:00:00Z");
    }
    expect(nexusWindow(after)).toEqual(ownWindow(after));
  });

  it("neither window keeps a deadline of its own: a read never carries the previous answer's values", () => {
    const first = nexusWindow(statusText("2026-12-12T12:00:00Z"));
    const second = nexusWindow(statusText("2026-12-12T15:30:00Z"));
    expect(first.find((e) => e.id === "shop.main")?.lifetime).toBe("2026-12-12T12:00:00Z");
    expect(second.find((e) => e.id === "shop.main")?.lifetime).toBe("2026-12-12T15:30:00Z");
  });

  it("an answer of another contract is refused by both windows, not drawn by one of them", () => {
    const other = statusText("2026-12-12T12:00:00Z").replace(`"contract": ${CONTRACT}`, `"contract": ${CONTRACT + 1}`);
    expect(() => ownWindow(other)).toThrow();
    expect(viewOf({ ok: true, value: JSON.parse(other) as Record<string, unknown> }).kind).toBe("unavailable");
  });
});
