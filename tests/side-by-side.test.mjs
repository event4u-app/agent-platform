// Agent Switch and Agent Nexus installed side by side: the two halves of the
// hand-over live in different modules, so this pins what each expects of the
// other. Switch carries `dist/nexus-bridge.js` (built from src/nexus-bridge.ts)
// and looks for the `agent-nexus` command and package; Nexus looks for that
// file in an installed Switch package and owns the `agent-nexus` command alone,
// so a global install of both never collides on a command name.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");
const json = (...p) => JSON.parse(read(...p));

test("Switch builds the file Nexus looks for", () => {
  assert.ok(fs.existsSync(path.join(ROOT, "apps", "agent-switch", "src", "nexus-bridge.ts")));
  assert.match(json("apps", "agent-switch", "tsconfig.json").compilerOptions.outDir ?? "", /^(\.\/)?dist\/?$/);
  assert.match(read("apps", "agent-nexus", "src", "other-product.ts"), /export const BRIDGE_FILE = \["dist", "nexus-bridge\.js"\] as const;/);
});

test("Switch looks for the package and command Nexus ships", () => {
  const bridge = read("apps", "agent-switch", "src", "nexus-bridge.ts");
  const nexus = json("apps", "agent-nexus", "package.json");
  assert.match(bridge, new RegExp(`export const NEXUS_PACKAGE = "${nexus.name.replace("/", "\\/")}";`));
  // anx: the short front door (road-to-one-session-behind-every-door 1.1); Switch looks only for the long name.
  assert.deepEqual(Object.keys(nexus.bin), ["agent-nexus", "anx"]);
  assert.match(bridge, /export const NEXUS_COMMAND = "agent-nexus";/);
});

test("no command name is shipped by both packages", () => {
  const switchBins = Object.keys(json("apps", "agent-switch", "package.json").bin);
  const nexusBins = Object.keys(json("apps", "agent-nexus", "package.json").bin);
  assert.deepEqual(switchBins.filter((b) => nexusBins.includes(b)), []);
});
