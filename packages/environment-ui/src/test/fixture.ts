import type { EnvironmentRecord } from "../contract.js";

export const NOW = new Date("2026-12-12T10:00:00Z");

/** A record as `status --json` prints it, ready by default, two hours left. */
export function record(over: Partial<EnvironmentRecord> = {}): EnvironmentRecord {
  return {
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
    trees: { api: { dir: "/work/shop-api", source: "main" }, web: { dir: "/work/shop-web/.worktrees/main", source: "tree" } },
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
    created: "2026-12-12T04:00:00Z",
    updated: "2026-12-12T04:00:00Z",
    ...over,
  };
}
