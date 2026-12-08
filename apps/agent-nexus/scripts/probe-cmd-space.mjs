#!/usr/bin/env node
// Spike 0.14 of road-to-one-bar-for-launch-copy-drop-and-shot: read-only probe of how the
// app could tell that Command+Space is free and which URL opens the keyboard settings.
// Writes nothing, opens nothing, changes no setting. Prints findings only.
//
//   node scripts/probe-cmd-space.mjs

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

// The modifier bits of a symbolichotkeys entry; other bits (the function-key flag) are not modifiers a person holds.
const MODIFIERS = [
  [131072, "Shift"],
  [262144, "Control"],
  [524288, "Option"],
  [1048576, "Command"],
];
const COMMAND = 1048576;
const modsOf = (mask) => MODIFIERS.reduce((m, [bit]) => m | (mask & bit), 0);
const spaceEntries = (table) =>
  Object.entries(table).filter(([, e]) => {
    const p = e.value?.parameters ?? [];
    return e.enabled && p[0] === 32 && p[1] === 49;
  });

/** The enabled entries of a symbolichotkeys table bound to Space (char 32, key 49) with Command alone; exported for tests. */
export function commandSpaceHolders(table) {
  return spaceEntries(table)
    .filter(([, e]) => modsOf(e.value.parameters[2]) === COMMAND)
    .map(([id]) => id);
}

/** The other enabled Space bindings (Shift+Command, Control, …), each with its modifiers named; exported for tests. */
export function otherSpaceBindings(table) {
  return spaceEntries(table)
    .filter(([, e]) => modsOf(e.value.parameters[2]) !== COMMAND)
    .map(([id, e]) => ({ id, modifiers: MODIFIERS.filter(([bit]) => e.value.parameters[2] & bit).map(([, n]) => n).join("+") || "none" }));
}

function main() {
  if (process.platform !== "darwin") {
    console.log("probe-cmd-space: macOS only");
    process.exit(0);
  }

  const run = (cmd, args, input) => spawnSync(cmd, args, { encoding: "utf8", input });
  const out = (r) => (r.stdout ?? "").trim();

  console.log(`macOS ${out(run("sw_vers", ["-productVersion"]))} (${out(run("sw_vers", ["-buildVersion"]))})`);

  // 1. The shortcut table, read-only. `defaults export` -> JSON, timed, no prompt expected.
  const t0 = process.hrtime.bigint();
  const exp = run("defaults", ["export", "com.apple.symbolichotkeys", "-"]);
  const conv = run("plutil", ["-convert", "json", "-o", "-", "-"], exp.stdout);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(`read symbolichotkeys: exit ${exp.status}/${conv.status}, ${ms.toFixed(0)} ms, stderr bytes ${(exp.stderr + conv.stderr).length}`);
  let table = {};
  try {
    table = JSON.parse(conv.stdout).AppleSymbolicHotKeys ?? {};
  } catch {
    console.log("table unreadable");
  }
  const describe = (id) => {
    const e = table[id];
    if (!e) return `id ${id}: no entry (system default applies)`;
    const p = e.value?.parameters ?? [];
    return `id ${id}: enabled=${Boolean(e.enabled)} params=[${p.join(",")}] type=${e.value?.type}`;
  };
  console.log(describe(64), "(Spotlight search)");
  console.log(describe(65), "(Finder search window)");
  const holders = commandSpaceHolders(table);
  console.log(`enabled entries bound to Command+Space (char 32, key 49): ${holders.join(",") || "none"}`);
  const others = otherSpaceBindings(table);
  console.log(`other enabled Space bindings: ${others.map((o) => `${o.id} (${o.modifiers}+Space)`).join(", ") || "none"}`);
  const free = !(table[64]?.enabled ?? true);
  console.log(`Command+Space free of Spotlight per table: ${free}`);

  // 2. Settings URL: registration and the keyboard extension. Nothing is opened.
  const ext = "/System/Library/ExtensionKit/Extensions/KeyboardSettings.appex/Contents/Info.plist";
  const info = out(run("plutil", ["-p", ext]));
  const id = /"CFBundleIdentifier" => "([^"]+)"/.exec(info)?.[1];
  console.log(`keyboard extension present: ${fs.existsSync(ext)}, bundle id: ${id}`);
  console.log(`allowsXAppleSystemPreferencesURLScheme: ${/"allowsXAppleSystemPreferencesURLScheme" => true/.test(info)}`);
  console.log(`anchor/shortcuts sub-pane keys in the extension plist: ${/anchor|shortcut/i.test(info)}`);
  const settings = out(run("plutil", ["-p", "/System/Applications/System Settings.app/Contents/Info.plist"]));
  console.log(`System Settings registers scheme x-apple.systempreferences: ${settings.includes('"x-apple.systempreferences"')}`);
  const ls = "/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/LaunchServices.framework/Versions/A/Support/lsregister";
  const dump = run(ls, ["-dump"]).stdout ?? "";
  console.log(`lsregister dump lines with the scheme: ${dump.split("\n").filter((l) => l.includes("x-apple.systempreferences")).length}`);
  console.log(`candidate: x-apple.systempreferences:${id}  (pane: Keyboard; no deep link to the Spotlight row found)`);
  console.log(`sibling resource present: ${fs.existsSync(path.join(path.dirname(ext), "Resources", "DefaultShortcutsTable.loctable"))}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
