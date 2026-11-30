// Agent Nexus's own identity. Every identifier that
// would let it be mistaken for Agent Switch, or replace it, is pinned here.
// What stays shared with Switch on purpose: the state root ~/.agent-switch and
// the link contract. The command is `agent-nexus` alone, so both products can be
// installed side by side; beside Nexus, Switch passes its commands on to it.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { UPDATE_REPO as GUI_LAUNCH_REPO, guiProcessSignature } from "../src/gui-launch.js";
import { SERVICE_LABEL, SYSTEMD_UNIT, launchdPlist, schtasksCreateArgs } from "../src/service.js";
import { PACKAGE_NAME, UPDATE_REPO } from "../src/updates.js";

const MODULE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// A Windows checkout has CRLF line ends; the patterns below are written with LF.
const read = (...p: string[]) => fs.readFileSync(path.join(MODULE, ...p), "utf8").replace(/\r\n/g, "\n");
const json = (...p: string[]) => JSON.parse(read(...p));

test("npm name is @event4u/agent-nexus in the manifest, the lockfile and the code", () => {
  assert.equal(json("package.json").name, "@event4u/agent-nexus");
  const lock = json("..", "..", "package-lock.json");
  assert.equal(lock.packages["apps/agent-nexus"].name, "@event4u/agent-nexus");
  assert.equal(PACKAGE_NAME, "@event4u/agent-nexus");
  assert.match(read("gui", "src", "updates.ts"), /export const NPM_PACKAGE = "@event4u\/agent-nexus";/);
});

test("the one command is agent-nexus, and the app calls nothing else", () => {
  assert.deepEqual(json("package.json").bin, { "agent-nexus": "dist/index.js" });
  const lock = json("..", "..", "package-lock.json");
  assert.deepEqual(lock.packages["apps/agent-nexus"].bin, { "agent-nexus": "dist/index.js" });
  assert.match(read("gui", "src-tauri", "src", "pty.rs"), /const BIN: &str = "agent-nexus";/);
  assert.match(read("gui", "src-tauri", "src", "cli.rs"), /const DEFAULT_PROGRAM: &str = "agent-nexus";/);
  assert.match(read("gui", "src", "cli-command.ts"), /export type CliProgram = "agent-nexus" \| "agent-config";/);
});

test("the desktop shell: bundle id, product name, Cargo and npm names, window and tray titles", () => {
  const conf = json("gui", "src-tauri", "tauri.conf.json");
  assert.equal(conf.identifier, "com.event4u.agent-nexus");
  assert.equal(conf.productName, "agent-nexus");
  assert.equal(conf.app.windows[0].title, "Agent Nexus");
  assert.match(read("gui", "src-tauri", "Cargo.toml"), /^name = "agent-nexus-gui"$/m);
  assert.match(read("gui", "src-tauri", "Cargo.lock"), /name = "agent-nexus-gui"\nversion/);
  assert.equal(json("gui", "package.json").name, "agent-nexus-gui");
  assert.match(read("gui", "src-tauri", "src", "tray.rs"), /\.title\("Agent Nexus"\)/);
  assert.match(read("gui", "src-tauri", "src", "main.rs"), /\.tooltip\("Agent Nexus"\)/);
  assert.match(read("gui", "src-tauri", "scripts", "sign-dev-build.mjs"), /"com\.event4u\.agent-nexus\.dev"/);
  assert.match(read("gui", "src-tauri", "scripts", "dev-runner.sh"), /agent-nexus-gui\)/);
});

test("the background service: launchd label, Windows task, systemd unit", () => {
  assert.equal(SERVICE_LABEL, "com.event4u.agent-nexus");
  assert.equal(SYSTEMD_UNIT, "agent-nexus.service");
  assert.match(launchdPlist("/x/node", ["/x/index.js"], "/x/log"), /<string>com\.event4u\.agent-nexus<\/string>/);
  assert.ok(schtasksCreateArgs("/x/node", ["/x/index.js"]).includes("com.event4u.agent-nexus"));
});

test("the update source is event4u-app/agent-platform at all three places", () => {
  assert.equal(UPDATE_REPO, "event4u-app/agent-platform");
  assert.equal(GUI_LAUNCH_REPO, "event4u-app/agent-platform");
  assert.match(read("gui", "src", "updates.ts"), /export const UPDATE_REPO = "event4u-app\/agent-platform";/);
});

test("the launched GUI is recognised by the Nexus names, never the Switch ones", () => {
  assert.equal(guiProcessSignature("app"), "agent-nexus.app/Contents/MacOS/agent-nexus");
  assert.equal(guiProcessSignature("appimage"), "agent-nexus.AppImage");
  assert.equal(guiProcessSignature("win-exe"), "agent-nexus.exe");
});

test("dev-link can never replace a global Agent Switch install", () => {
  const script = read("scripts", "dev-link.sh");
  assert.match(script, /@event4u\/agent-nexus/);
  assert.doesNotMatch(script, /@event4u\/agent-switch/);
});
