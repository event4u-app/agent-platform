// What Agent Nexus reads from agent-config's worktree cleanup
// (road-to-a-tree-of-its-own-and-one-step-to-ship 4.1, 4.3; ADR-012 9): the
// route `agent-config worktree:cleanup inventory|apply <repo> --json`, and of
// its JSON only `rows[].path`, `rows[].classification` (`safe` | `review` |
// `live`) and `rows[].reasons`, and `outcomes[].path`, `outcomes[].removed` and
// `outcomes[].error`. agent-config is not built in this workspace yet (it joins
// at road-to-agent-config-in-the-platform 6.5), so its side is pinned in its
// source; Nexus's side reads a document of that shape through the built parser.
//
// Needs `pnpm run build` of agent-nexus first. Agent Switch has no trees view.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const AC = path.join(ROOT, "apps", "agent-config", "src", "scripts");
const skip = process.env.CONTRACT_MODULE && process.env.CONTRACT_MODULE !== "agent-nexus" ? "Agent Switch reads no worktree inventory" : false;

// A Windows checkout may carry CRLF; the shapes pinned below are read with LF.
const read = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const source = () => read(path.join(AC, "worktree_cleanup_check.ts"));
/** The body of one exported interface. */
const iface = (text, name) => {
  const m = new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`).exec(text);
  assert.ok(m, `agent-config no longer exports interface ${name}`);
  return m[1];
};

test("agent-config: the route Nexus calls exists", { skip }, () => {
  assert.match(read(path.join(AC, "_dispatch.bash")), /cmd_worktree_cleanup\(\) \{\n\s+exec_ts "\$PACKAGE_ROOT\/src\/scripts\/worktree_cleanup_check\.ts" "\$@"/);
  assert.match(read(path.join(ROOT, "apps", "agent-config", "src", "cli", "registry.ts")), /name: 'worktree:cleanup'/);
  const text = source();
  assert.match(text, /mode === 'inventory'/);
  assert.match(text, /mode === 'apply'/);
  assert.match(text, /'--branch='/, "apply takes --branch=<name>");
});

test("agent-config: inventory --json carries rows with path, classification and reasons", { skip }, () => {
  const text = source();
  assert.match(text, /export type Classification = 'safe' \| 'review' \| 'live';/);
  const row = iface(text, "InventoryRow");
  assert.match(row, /\n\s+path: string;/);
  assert.match(row, /\n\s+classification: Classification;/);
  assert.match(row, /\n\s+reasons: string\[\];/);
  assert.match(iface(text, "Inventory"), /\n\s+rows: InventoryRow\[\];/);
  // `--json` prints the inventory without its context: `rows` is at the top level.
  assert.match(text, /const \{ context: _ctx, \.\.\.plain \} = inv;\s+process\.stdout\.write\(`\$\{JSON\.stringify\(plain, null, 2\)\}\\n`\);/);
});

test("agent-config: apply --json carries outcomes with path, removed and error", { skip }, () => {
  const text = source();
  const out = iface(text, "RemovalOutcome");
  assert.match(out, /\n\s+path: string;/);
  assert.match(out, /\n\s+removed: boolean;/);
  assert.match(out, /\n\s+error: string \| null;/);
  assert.match(text, /JSON\.stringify\(\{ outcomes, counts: inv\.counts \}, null, 2\)/);
  // Nexus relies on apply never forcing and never deleting a branch.
  assert.doesNotMatch(text, /'worktree', 'remove', '--force'/);
  assert.match(text, /Branches are never deleted by this tool\./);
});

test("agent-nexus: reads exactly those fields of that shape", { skip }, async () => {
  const built = path.join(ROOT, "apps", "agent-nexus", "dist", "worktrees.js");
  assert.ok(fs.existsSync(built), "build agent-nexus first");
  process.env.AGENT_SWITCH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "contract-wt-"));
  const { inventoryVerdicts, treeKey } = await import(pathToFileURL(built).href);
  const doc = { trunk: "refs/remotes/origin/main", rows: [{ path: "/r", classification: "review", reasons: ["main"] }, { path: "/r/.worktrees/a", classification: "safe", reasons: [] }, { path: "/r/.claude/worktrees/b", classification: "live", reasons: ["live session"] }], counts: {} };
  const v = inventoryVerdicts(JSON.stringify(doc));
  // Keyed for comparison (`treeKey`): on Windows the key has backslashes and no case, so a raw spelling finds nothing.
  assert.deepEqual(v.get(treeKey("/r/.worktrees/a")), { removable: true, reasons: [] });
  assert.deepEqual(v.get(treeKey("/r/.claude/worktrees/b")), { removable: false, reasons: ["live session"] });
});
