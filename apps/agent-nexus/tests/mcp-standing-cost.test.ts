// road-to-one-session-behind-every-door 6.4: the standing cost of the Nexus MCP
// tools, measured with agent-config's method (the whole `tools/list` payload,
// chars / 4 as tokens, descriptions apart). The rows live in
// docs/evidence/mcp-standing-cost-nexus.jsonl; a drift is a red test.
// Each group of GROUPS is measured against the Budgets in docs/contracts/mcp.md,
// so a group added later cannot arrive unmeasured.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { createMcpHandler, type McpDeps, type Rpc } from "../src/link/mcp.js";
import { RequestStore } from "../src/link/requests.js";
import { ProposalStore } from "../src/link/proposals.js";
import { DEFAULT_DOOR, GROUPS, parseDoor, type Door, type Group } from "../src/link/door.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../");
const EVIDENCE = path.join(ROOT, "docs", "evidence", "mcp-standing-cost-nexus.jsonl");
const DOC = fs.readFileSync(path.join(ROOT, "docs", "contracts", "mcp.md"), "utf8").replace(/\r\n/g, "\n");

const budget = (label: string): number => {
  const m = new RegExp(`^\\| ${label} \\| ≤ ([\\d,]+)`, "m").exec(DOC.slice(DOC.indexOf("## Budgets")));
  assert.ok(m, `the Budgets table has no "${label}" row`);
  return Number(m[1].replaceAll(",", ""));
};
const MAX_TOOLS = budget("Main tools per group");
const MAX_LIST_BYTES = budget("`tools/list` result");

const T0 = Date.parse("2026-12-07T12:00:00Z");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "nx-cost-"));

function deps(door: Door): McpDeps {
  const store = new RequestStore(tmp(), () => T0);
  const proposals = new ProposalStore(tmp(), () => T0);
  return {
    version: "0.0.0",
    now: () => T0,
    enabled: () => true,
    status: () => ({ enabled: true, contract: 1 }),
    limits: () => ({ v: 1, at: new Date(T0).toISOString(), accounts: [] }),
    whoami: () => ({ account: null, session: null, source: "none" }),
    store: () => store,
    request: () => {
      throw new Error("not called");
    },
    decide: () => {
      throw new Error("not called");
    },
    read: { sessions: () => [], session: () => null, needs: () => [], history: () => ({ events: [] }) },
    proposals: () => proposals,
    mcpStatus: () => ({}),
    // `mcp serve` always passes it (src/commands/link.ts), so the real link group has ship_plan.
    shipPlan: () => ({}),
    // `mcp serve` always passes the acting group's runner too; nothing here is called.
    act: {
      runner: {
        headless: () => {
          throw new Error("not called");
        },
        verb: async () => {
          throw new Error("not called");
        },
        deliver: async () => {
          throw new Error("not called");
        },
      },
      home: null,
      startsFile: path.join(tmp(), "act-starts.json"),
    },
    door,
  };
}

interface Cost {
  tool_count: number;
  description_chars: number;
  description_tokens_chars_div_4: number;
  tools_list_payload_chars: number;
  tools_list_payload_tokens_chars_div_4: number;
  tools_list_payload_bytes: number;
  instructions_bytes: number;
  tools: string[];
}

/** agent-config's method: the whole tools/list result, and the descriptions apart. */
function measure(door: Door): Cost {
  const h = createMcpHandler(deps(door));
  const listed = (h({ jsonrpc: "2.0", id: 1, method: "tools/list" } as Rpc) as { result: { tools: { name: string; description: string }[] } }).result;
  const hello = (h({ jsonrpc: "2.0", id: 0, method: "initialize", params: { clientInfo: { name: "cost" } } } as Rpc) as { result: { instructions?: string } }).result;
  const payload = JSON.stringify(listed);
  const desc = listed.tools.reduce((n, t) => n + t.description.length, 0);
  return {
    tool_count: listed.tools.length,
    description_chars: desc,
    description_tokens_chars_div_4: Math.round(desc / 4),
    tools_list_payload_chars: payload.length,
    tools_list_payload_tokens_chars_div_4: Math.round(payload.length / 4),
    tools_list_payload_bytes: Buffer.byteLength(payload),
    instructions_bytes: Buffer.byteLength(hello.instructions ?? ""),
    tools: listed.tools.map((t) => t.name).sort(),
  };
}

const rows = (): Record<string, any>[] =>
  fs
    .readFileSync(EVIDENCE, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));

const rowFor = (door: string): Record<string, any> => {
  const found = rows().filter((r) => r.server === "nexus" && r.door === door);
  assert.ok(found.length, `${EVIDENCE} has no row for door "${door}"; measure it and append the row`);
  return found[found.length - 1];
};

const FIGURES = ["tool_count", "description_chars", "description_tokens_chars_div_4", "tools_list_payload_chars", "tools_list_payload_tokens_chars_div_4", "tools_list_payload_bytes", "instructions_bytes"] as const;

function assertRow(door: string, now: Cost): void {
  const row = rowFor(door);
  for (const f of FIGURES) assert.equal(now[f], row[f], `${door}: ${f} is ${now[f]} now, the recorded row says ${row[f]}; re-measure and append a row`);
  assert.deepEqual(now.tools, row.tools, `${door}: the tool names changed; re-measure and append a row`);
}

test("the default door (group link) costs what the evidence row says", () => {
  assertRow("default", measure(DEFAULT_DOOR));
});

test("every group, alone at tier 3, has a row and stays inside the Budgets", () => {
  for (const g of GROUPS as readonly Group[]) {
    const now = measure({ tier: 3, groups: [g], readOnly: false, scope: null });
    assert.ok(now.tool_count <= MAX_TOOLS, `group ${g}: ${now.tool_count} tools, budget ${MAX_TOOLS}`);
    assert.ok(now.tools_list_payload_bytes <= MAX_LIST_BYTES, `group ${g}: ${now.tools_list_payload_bytes} bytes, budget ${MAX_LIST_BYTES}`);
    assertRow(`group:${g}`, now);
  }
});

test("every door mcp serve accepts stays inside the Budgets; each group counts against the tool maximum", () => {
  // parseDoor decides which group sets are served together (act beside at most one other, clips and shot beside at most two), so every set it accepts is measured.
  const sets = Array.from({ length: (1 << GROUPS.length) - 1 }, (_, i) => GROUPS.filter((_, b) => (i + 1) & (1 << b)));
  let accepted = 0;
  for (const groups of sets) {
    try {
      parseDoor({ groups: groups.join(",") });
    } catch {
      continue;
    }
    accepted++;
    const now = measure({ tier: 3, groups, readOnly: false, scope: null });
    assert.ok(now.tools_list_payload_bytes <= MAX_LIST_BYTES, `${groups.join(",")}: ${now.tools_list_payload_bytes} bytes, budget ${MAX_LIST_BYTES}`);
  }
  assert.ok(accepted >= GROUPS.length + 2, `${accepted} doors accepted`);
  assertRow("all-groups", measure({ tier: 3, groups: ["link", "sessions", "catalog"], readOnly: false, scope: null }));
  assertRow("link+act", measure({ tier: 3, groups: ["link", "act"], readOnly: false, scope: null }));
  assertRow("link+sessions+clips", measure({ tier: 3, groups: ["link", "sessions", "clips"], readOnly: false, scope: null }));
  assertRow("link+sessions+shot", measure({ tier: 3, groups: ["link", "sessions", "shot"], readOnly: false, scope: null }));
});

test("the rows say what the figure is the cost of, and make no claim about the owner's hosts", () => {
  for (const r of rows()) {
    assert.ok(r.server === "nexus" || r.server === "switch", r.server);
    assert.equal(r.loads_upfront, true, "recorded as the upfront cost, the eager-host class");
    assert.match(String(r.host_class_note), /step 0\.2/);
  }
});
