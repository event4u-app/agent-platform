// Every path of the product's state follows AGENT_SWITCH_HOME, so a test or a
// development build cannot reach the installed product's data.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const state = fs.mkdtempSync(path.join(os.tmpdir(), "as-state-"));
process.env.AGENT_SWITCH_HOME = state;
const MODULE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function sources(dir: string, suffix: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sources(p, suffix) : p.endsWith(suffix) ? [p] : [];
  });
}

test("the GUI cache lies below the state root, apart from Switch's own", async () => {
  const { CACHE_ROOT } = await import("../src/gui-launch.js");
  assert.equal(CACHE_ROOT, path.join(state, "gui-nexus"));
});

test("the signing identity lies below the state root", async () => {
  const { SIGNING_ROOT } = await import("../src/mac-signing.js");
  assert.equal(SIGNING_ROOT, path.join(state, "signing"));
});

test("only the state root itself is built from the home folder", () => {
  const offenders = sources(path.join(MODULE, "src"), ".ts").flatMap((file) =>
    fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => /homedir\(\)\s*,\s*"\.agent-switch"|\bHOME\s*,\s*"\.agent-switch"/.test(line) && !line.includes("AGENT_SWITCH_HOME"))
      .map((line) => `${path.relative(MODULE, file)}: ${line.trim()}`),
  );
  assert.deepEqual(offenders, []);
});

test("the desktop shell reads the override wherever it names the state folder", () => {
  const offenders = sources(path.join(MODULE, "gui", "src-tauri", "src"), ".rs")
    .filter((file) => {
      const text = fs.readFileSync(file, "utf8");
      return text.includes('".agent-switch"') && !text.includes("AGENT_SWITCH_HOME");
    })
    .map((file) => path.relative(MODULE, file));
  assert.deepEqual(offenders, []);
});
