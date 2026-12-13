/**
 * A stand-in `agent-environment` for the windows' tests (road-to-an-environment-every-tree-can-start 11.3): one
 * machine's environments, answering `status --json` and `lifetime <env> --extend <d> --json` as the product's
 * contract says (AE docs/contracts/environment.md § Lifetime, § Exit codes). Both windows run their own adapter
 * against it and compare what they show with `truthOf`, the raw JSON read without any adapter: two windows equal to
 * the same reading show the same environments and deadlines. Test code only, never imported by a view.
 */
import { CONTRACT, type ClockName, type EnvironmentRecord } from "./contract.js";
import { parseDuration } from "./lifetime.js";
import { record } from "./test/fixture.js";

/** How far one Extend moves a running deadline in both windows (Nexus `EXTEND_STEP`, AE gui `EXTEND_BY`). */
export const EXTEND_STEP = "1h";

/** The product call an Extend is, from either window (Nexus prefixes its own `environment`). */
export const extendArgs = (id: string, by: string = EXTEND_STEP): string[] => ["lifetime", id, "--extend", by, "--json"];

/** What a window shows of one environment: its id, its state and the deadline of each clock. */
export interface Shown {
  id: string;
  state: string;
  lifetime: string | null;
  retention: string | null;
  share: string | null;
}

const CLOCKS: readonly ClockName[] = ["lifetime", "retention", "share"];

/** What a window shows of the records its adapter produced. Pure. */
export function shown(records: readonly EnvironmentRecord[]): Shown[] {
  return records.map((e) => ({ id: e.id, state: e.state, ...Object.fromEntries(CLOCKS.map((c) => [c, e.clocks?.[c]?.deadline ?? null])) }) as Shown);
}

/** The same, read from one `status --json` text with no adapter at all. Pure. */
export function truthOf(statusText: string): Shown[] {
  const raw = JSON.parse(statusText) as { environments: Record<string, unknown>[] };
  return raw.environments.map((e) => {
    const clocks = (e.clocks ?? {}) as Record<string, { deadline?: string | null } | undefined>;
    return { id: e.id as string, state: e.state as string, ...Object.fromEntries(CLOCKS.map((c) => [c, clocks[c]?.deadline ?? null])) } as Shown;
  });
}

export interface ProductRun {
  code: number;
  stdout: string;
}

const RUNNING = new Set(["starting", "ready", "degraded"]);

/** Three environments: one running in the main checkout, one running in a tree (shared, with a share deadline), one stopped. */
export function machineRecords(): EnvironmentRecord[] {
  return [
    record(),
    record({
      id: "shop.feature-x",
      tree: "feature-x",
      slot: 1,
      port: 47101,
      composeProject: "ae-shop-1",
      url: "http://127.0.0.1:47101/",
      state: "degraded",
      trees: { api: { dir: "/work/shop-api/.worktrees/feature-x", source: "tree" } },
      clocks: {
        lifetime: { value: "4h", source: "manifest", deadline: "2026-12-12T13:30:00Z" },
        retention: { value: "7d", source: "built-in", deadline: null },
        share: { value: "2h", source: "built-in", deadline: "2026-12-12T11:15:00Z" },
      },
      bind: { address: "0.0.0.0", shared: true },
    }),
    record({
      id: "docs.main",
      project: "docs",
      slot: 2,
      port: 47102,
      composeProject: "ae-docs-2",
      state: "stopped",
      trees: { docs: { dir: "/work/docs", source: "main" } },
      clocks: {
        lifetime: { value: "8h", source: "built-in", deadline: null },
        retention: { value: "7d", source: "setting", deadline: "2026-12-19T09:00:00Z" },
        share: { value: "2h", source: "built-in", deadline: null },
      },
    }),
  ];
}

const answer = (code: number, body: Record<string, unknown>): ProductRun => ({ code, stdout: `${JSON.stringify({ contract: CONTRACT, ...body })}\n` });
const refusal = (code: number, message: string): ProductRun => answer(code, { error: { exit: code, message } });

/** One machine's product: every reading is the current state, every extend changes it for every reader. */
export function fakeProduct(records: EnvironmentRecord[] = machineRecords()): { run(args: readonly string[]): ProductRun; records: EnvironmentRecord[] } {
  const state = structuredClone(records);
  return {
    records: state,
    run(given) {
      // `--machine local` names this machine (road-to-environments-wherever-they-run 1.3): the same call as without it.
      const at = given.indexOf("--machine");
      if (at >= 0 && given[at + 1] !== "local") return refusal(2, `the stand-in is one machine; --machine ${given[at + 1]} is not it`);
      const args = at >= 0 ? [...given.slice(0, at), ...given.slice(at + 2)] : given;
      if (args.length === 2 && args[0] === "status" && args[1] === "--json") return answer(0, { environments: state, warnings: [] });
      // status --all-machines: this machine's environments, each labelled local, and this machine as the one read (1.4).
      if (args.length === 3 && args[0] === "status" && args[1] === "--all-machines" && args[2] === "--json")
        return answer(0, { environments: state.map((e) => ({ ...e, machine: "local" })), warnings: [], machines: [{ machine: "local", tier: "local", answered: true, reason: null }] });
      if (args.length === 5 && args[0] === "lifetime" && args[2] === "--extend" && args[4] === "--json") {
        const env = state.find((e) => e.id === args[1]);
        if (!env) return refusal(1, `no environment ${args[1]}`);
        const by = parseDuration(args[3]!);
        if (by === null) return refusal(2, "--extend takes a duration");
        const deadline = env.clocks.lifetime.deadline;
        if (!RUNNING.has(env.state) || !deadline) return refusal(2, `${env.id} is not running; --extend moves a running deadline`);
        env.clocks.lifetime.deadline = new Date(Date.parse(deadline) + by).toISOString().replace(/\.000Z$/, "Z");
        return answer(0, { environment: env });
      }
      return refusal(2, `the stand-in answers status and lifetime --extend only, not ${given.join(" ")}`);
    },
  };
}
