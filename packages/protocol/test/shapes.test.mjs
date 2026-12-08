// The package holds only the shapes both products use, and no runtime code: the
// GUIs import it type-only, so a change fails tsc in both and nothing is bundled.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const read = (f) => fs.readFileSync(path.join(SRC, f), "utf8").replace(/\r\n/g, "\n");

/** The shapes, pinned: adding or dropping one is a deliberate edit of this list. */
const SHAPES = [
  "AcApiResponse",
  "AcError",
  "AcStatus",
  "ActivityEntry",
  "ActivityEntryKind",
  "AutoSwitch",
  "AutoSwitchMap",
  "AutoSwitchTag",
  "DesktopInstanceRow",
  "DoctorCheckRow",
  "FollowStatus",
  "FollowTarget",
  "GuardPolicy",
  "GuardStatus",
  "LauncherRow",
  "NotifyConfig",
  "PoolListRow",
  "PoolProposal",
  "PoolRow",
  "ProfileLabel",
  "ProviderId",
  "SwitchRequestRow",
  "ToolingEntry",
  "ToolingId",
  "ToolingIdentity",
  "UsageHistoryProfile",
  "UsageHistorySample",
];

const declared = () => [...read("shapes.ts").matchAll(/^export (?:interface|type) (\w+)/gm)].map((m) => m[1]).sort();

test("shapes.ts declares exactly the pinned shapes", () => {
  assert.deepEqual(declared(), SHAPES);
});

test("index.ts re-exports every shape type-only, and nothing else", () => {
  const index = read("index.ts");
  const names = [...index.matchAll(/export type \{([^}]*)\} from "\.\/shapes\.ts";/g)]
    .flatMap((m) => m[1].split(",").map((s) => s.trim()).filter(Boolean))
    .sort();
  assert.deepEqual(names, SHAPES);
  const rest = index.replace(/export type \{[^}]*\} from "\.\/shapes\.ts";/g, "").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.equal(rest.trim(), "");
});

test("the package has no runtime code: only type declarations", () => {
  for (const f of fs.readdirSync(SRC).filter((x) => x.endsWith(".ts"))) {
    const text = read(f);
    assert.doesNotMatch(text, /^export\s+(const|let|var|function|class|enum|default|async)\b/m, f);
    assert.doesNotMatch(text, /^(?!export (?:interface|type)\b)(?:const|let|var|function|class|enum)\b/m, f);
    assert.doesNotMatch(text, /^import\b(?!\s+type\b)/m, f);
  }
});

test("with the types stripped, no statement is left (nothing would run on import)", () => {
  for (const f of fs.readdirSync(SRC).filter((x) => x.endsWith(".ts"))) {
    const js = stripTypeScriptTypes(read(f)).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.equal(js.trim(), "", f);
  }
});
