#!/usr/bin/env node
// Spike 0.16 of road-to-one-bar-for-launch-copy-drop-and-shot: what listing every app with
// its icon, and a file-name query against the OS index, cost on this Mac. Prints counts and
// times only, never a name or path from the machine. Compiles scripts/app-icons-probe.swift
// into a temporary folder and deletes it.
//
//   node scripts/measure-apps-files.mjs

import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") {
  console.log("measure-apps-files: macOS only");
  process.exit(0);
}
const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-apps-files-"));
const sh = (cmd, args, input) => spawnSync(cmd, args, { encoding: "utf8", input, maxBuffer: 1 << 28 });
const time = (fn) => {
  const t = process.hrtime.bigint();
  const v = fn();
  return [Number(process.hrtime.bigint() - t) / 1e6, v];
};
const lines = (s) => (s ?? "").split("\n").filter(Boolean);
const f = (n) => n.toFixed(1);

try {
  console.log(`machine: macOS ${sh("sw_vers", ["-productVersion"]).stdout.trim()}, ${os.cpus().length} cpus, ${sh("uptime", []).stdout.trim()}`);
  console.log(`indexing: ${sh("mdutil", ["-s", "/"]).stdout.replace(/\s+/g, " ").trim()}`);

  // 1. Enumerating application bundles
  for (let i = 0; i < 3; i++) {
    const [ms, r] = time(() => sh("mdfind", ["kMDItemContentType == 'com.apple.application-bundle'"]));
    console.log(`mdfind app bundles run ${i + 1}: ${f(ms)} ms, ${lines(r.stdout).length} results`);
  }
  const mdApps = lines(sh("mdfind", ["kMDItemContentType == 'com.apple.application-bundle'"]).stdout);
  const roots = ["/Applications", "/System/Applications", path.join(os.homedir(), "Applications")];
  const scan = () => {
    const found = [];
    const walk = (dir, depth) => {
      let ents;
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() && e.name.endsWith(".app")) found.push(p);
        else if (e.isDirectory() && depth < 1) walk(p, depth + 1);
      }
    };
    for (const r of roots) walk(r, 0);
    return found;
  };
  for (let i = 0; i < 3; i++) {
    const [ms, v] = time(scan);
    console.log(`directory scan (depth 1) run ${i + 1}: ${f(ms)} ms, ${v.length} bundles`);
  }
  const dirApps = scan();
  console.log(`index-only (outside the three roots): ${mdApps.filter((p) => !dirApps.includes(p)).length}, scan-only: ${dirApps.filter((p) => !mdApps.includes(p)).length}`);

  // 2. Icons in a fresh process, compiled helper
  const bin = path.join(tmp, "icons-probe");
  const [cms, cc] = time(() => sh("swiftc", ["-O", path.join(HERE, "app-icons-probe.swift"), "-o", bin]));
  if (cc.status !== 0) {
    console.log(`swiftc failed (${cc.status}); icon timings skipped`);
  } else {
    console.log(`swiftc compile: ${f(cms)} ms`);
    const input = dirApps.join("\n");
    for (let i = 0; i < 3; i++) {
      const [ms, r] = time(() => sh(bin, ["icons"], input));
      console.log(`icons process ${i + 1} (wall incl. start ${f(ms)} ms): ${r.stdout.trim()}`);
    }
    for (let i = 0; i < 2; i++) {
      const [ms, r] = time(() => sh(bin, ["plist"], input));
      console.log(`icns path only ${i + 1} (wall ${f(ms)} ms): ${r.stdout.trim()}`);
    }
    for (let i = 0; i < 4; i++) {
      const [ms, r] = time(() => sh(bin, ["ten"], dirApps.slice(i * 20, i * 20 + 10).join("\n")));
      console.log(`10 visible icons, fresh process ${i + 1} (wall ${f(ms)} ms): ${r.stdout.trim()}`);
    }
    const [ms] = time(() => sh(bin, ["plist"], ""));
    console.log(`empty-input process start+exit: ${f(ms)} ms`);
  }

  // 3. File-name query
  const q = (term) => {
    const [ms, r] = time(() => sh("mdfind", ["-name", term]));
    return [ms, lines(r.stdout).length];
  };
  const nonce = crypto.randomBytes(8).toString("hex");
  for (const term of [`zq${nonce}`, "readme", "invoice"]) {
    const label = term.startsWith("zq") ? "random-nomatch" : term;
    const runs = [q(term), q(term), q(term)];
    console.log(`mdfind -name ${label}: ${runs.map(([m, c]) => `${f(m)} ms/${c}`).join(", ")}`);
  }

  // 3b. Index query by name prefix (kMDItemFSName) instead of substring scan
  for (const term of ["readme", "invoice"]) {
    const runs = [0, 1, 2].map(() => {
      const [ms, r] = time(() => sh("mdfind", [`kMDItemFSName == '${term}*'c`]));
      return `${f(ms)} ms/${lines(r.stdout).length}`;
    });
    console.log(`mdfind prefix ${term}*: ${runs.join(", ")}`);
  }

  // 4. Is a file made now in os.tmpdir() found?
  const unique = `nexusprobe${nonce}.txt`;
  const file = path.join(os.tmpdir(), unique);
  const t0 = Date.now();
  fs.writeFileSync(file, "x");
  let hit = -1;
  try {
    while (Date.now() - t0 < 10_000) {
      if (q(unique)[1] > 0) { hit = Date.now() - t0; break; }
      spawnSync("node", ["-e", "setTimeout(()=>{},150)"]);
    }
  } finally {
    fs.rmSync(file, { force: true });
  }
  console.log(`tmpdir file found by name: ${hit >= 0 ? `yes after ${hit} ms` : "no within 10 s"}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
