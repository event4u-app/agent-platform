// The npm preinstall check: a global install of one product stops while the
// other one is installed or owns the state folder, except as part of a replace.
// Same file in both products.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const O = await import("../src/other-product.js");
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "preinstall.mjs");
const S = await import(pathToFileURL(SCRIPT).href);

function files(table: Record<string, string>) {
  return (f: string) => table[f] ?? null;
}

const HOME = "/home/u";
const ROOT = `${HOME}/.agent-switch`;
const otherPkg = (prefix: string, win = false) => (win ? `${prefix}\\node_modules\\${O.OTHER.npm.replace("/", "\\")}\\package.json` : `${prefix}/lib/node_modules/${O.OTHER.npm}/package.json`);

test("a local install (a project, npx, the workspace) is never stopped", () => {
  const read = files({ [otherPkg("/usr/local")]: JSON.stringify({ name: O.OTHER.npm }) });
  assert.equal(S.verdict({ self: O.SELF.npm, env: { npm_config_prefix: "/usr/local" }, platform: "linux", home: HOME, read }), null);
});

test("a global install stops while the other product's package is in the same global folder", () => {
  const read = files({ [otherPkg("/usr/local")]: JSON.stringify({ name: O.OTHER.npm }) });
  const msg = S.verdict({ self: O.SELF.npm, env: { npm_config_global: "true", npm_config_prefix: "/usr/local" }, platform: "linux", home: HOME, read });
  assert.match(msg, new RegExp(`${O.OTHER.name} is installed for this user`));
  assert.ok(msg.includes(`npx ${O.SELF.npm} replace`), msg);
  const win = files({ [otherPkg("C:\\npm", true)]: JSON.stringify({ name: O.OTHER.npm }) });
  assert.ok(S.verdict({ self: O.SELF.npm, env: { npm_config_global: "true", npm_config_prefix: "C:\\npm" }, platform: "win32", home: "C:\\Users\\u", read: win }));
  const named = files({ [otherPkg("/usr/local")]: JSON.stringify({ name: "someone-else" }) });
  assert.equal(S.verdict({ self: O.SELF.npm, env: { npm_config_global: "true", npm_config_prefix: "/usr/local" }, platform: "linux", home: HOME, read: named }), null, "a folder of that name is not the package");
});

test("a global install stops while the owner record names the other product", () => {
  const read = files({ [`${ROOT}/owner.json`]: JSON.stringify({ v: 1, product: O.OTHER.npm, generation: 1 }) });
  assert.match(S.verdict({ self: O.SELF.npm, env: { npm_config_global: "true" }, platform: "linux", home: HOME, read }), /is installed for this user/);
  const custom = files({ ["/data/as/owner.json"]: JSON.stringify({ v: 1, product: O.OTHER.npm, generation: 1 }) });
  assert.ok(S.verdict({ self: O.SELF.npm, env: { npm_config_global: "true", AGENT_SWITCH_HOME: "/data/as" }, platform: "linux", home: HOME, read: custom }), "AGENT_SWITCH_HOME is the state folder");
});

test("the install a replace makes goes through; any other install waits for the replace", () => {
  const intent = JSON.stringify({ v: 1, id: "r-7", from: O.OTHER.npm, to: O.SELF.npm });
  const read = files({ [`${ROOT}/replace.json`]: intent, [otherPkg("/usr/local")]: JSON.stringify({ name: O.OTHER.npm }) });
  const env = { npm_config_global: "true", npm_config_prefix: "/usr/local" };
  assert.equal(S.verdict({ self: O.SELF.npm, env: { ...env, AGENT_PLATFORM_REPLACE: "r-7" }, platform: "linux", home: HOME, read }), null);
  assert.match(S.verdict({ self: O.SELF.npm, env: { ...env, AGENT_PLATFORM_REPLACE: "other" }, platform: "linux", home: HOME, read }), /in progress/);
  const waiting = S.verdict({ self: O.SELF.npm, env, platform: "linux", home: HOME, read });
  assert.match(waiting, /in progress/);
  assert.ok(waiting.includes(`npx ${O.SELF.npm} replace --recover`), "M4: names the command that works mid-replace");
  // An undo of a replace reinstalls the product being replaced.
  assert.equal(S.verdict({ self: O.OTHER.npm, env: { ...env, AGENT_PLATFORM_REPLACE: "r-7" }, platform: "linux", home: HOME, read }), null);
});

test("a clean machine installs", () => {
  assert.equal(S.verdict({ self: O.SELF.npm, env: { npm_config_global: "true", npm_config_prefix: "/usr/local" }, platform: "linux", home: HOME, read: files({}) }), null);
});

test("as npm runs it: exit 1 with the reason, exit 0 otherwise", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-pre-"));
  const state = path.join(home, ".agent-switch");
  fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, "owner.json"), JSON.stringify({ v: 1, product: O.OTHER.npm, generation: 1 }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, AGENT_SWITCH_HOME: state, npm_config_prefix: path.join(home, "prefix") };
  const refused = spawnSync(process.execPath, [SCRIPT], { env: { ...env, npm_config_global: "true" }, encoding: "utf8" });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /is installed for this user/);
  assert.equal(spawnSync(process.execPath, [SCRIPT], { env: { ...env, npm_config_global: "" }, encoding: "utf8" }).status, 0);
});

test("the package runs the check before npm installs it, and ships it", () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(path.dirname(SCRIPT), "..", "package.json"), "utf8"));
  assert.equal(pkg.scripts.preinstall, "node scripts/preinstall.mjs");
  assert.ok(pkg.files.includes("scripts/preinstall.mjs"));
});
