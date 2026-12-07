// scripts/ac-run.mjs runs agent-config's TypeScript on plain Node. This is its
// contract: every entry starts, the import closure of everything it may run
// stays erasable and package-free (except `yaml`), root code reaches
// agent-config only through loadAc(), a committed fixture renders the same
// dashboard, and nothing ever falls back to tsx or npx.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { walkClosure } from "../scripts/ac-closure.mjs";
import { AC_ROOT, ENTRIES, IN_PROCESS } from "../scripts/ac-run.mjs";
import { decrypt as rootDecrypt } from "../scripts/link-crypto.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const AC_RUN = path.join(ROOT, "scripts", "ac-run.mjs");
const FIXTURE = path.join(ROOT, "tests", "fixtures", "ac-tooling");
const rel = (p) => path.relative(AC_ROOT, p).split(path.sep).join("/");

/** Files in the closure that may start a process, and why. */
const SPAWN_ALLOWED = new Map([
  ["src/agent-src/scripts/update_roadmap_progress.ts", "git rev-parse for the repo-root fallback"],
  ["src/agent-src/scripts/dashboard_mode.ts", "git ls-files for --untracked-mode"],
  ["src/agent-src/scripts/roadmap_age.ts", "git log for the Age section"],
  ["src/agent-src/scripts/archival_sweep.ts", "tsx/npx, only with --archive, which the root never passes"],
  ["src/scripts/_lib/gate_baseline.ts", "git for ratchet baselines"],
  ["src/scripts/check_no_external_sources.ts", "git ls-files for the tracked set"],
]);

/** A PATH directory whose tsx and npx record that they ran. */
function shimDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ac-shim-"));
  const marker = path.join(dir, "fired");
  for (const name of ["tsx", "npx"]) {
    if (process.platform === "win32") {
      fs.writeFileSync(path.join(dir, `${name}.cmd`), `@echo ${name}>>"${marker}"\r\n@exit /b 1\r\n`);
    } else {
      const f = path.join(dir, name);
      fs.writeFileSync(f, `#!/bin/sh\necho ${name} >> "${marker}"\nexit 1\n`);
      fs.chmodSync(f, 0o755);
    }
  }
  return { dir, marker };
}

const SHIM = shimDir();

function run(args, opts = {}) {
  const env = { ...process.env, PATH: `${SHIM.dir}${path.delimiter}${process.env.PATH}`, ...opts.env };
  return spawnSync(process.execPath, [...(opts.nodeArgs ?? []), AC_RUN, ...args], {
    cwd: opts.cwd ?? ROOT,
    env,
    encoding: "utf8",
    input: opts.input,
  });
}

function sandboxHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ac-home-"));
  const home = path.join(dir, "home");
  const project = path.join(dir, "project");
  fs.mkdirSync(home);
  fs.mkdirSync(project);
  return { home, project };
}

test("roadmap-progress --help exits 0; an unknown entry exits 2", () => {
  const ok = run(["roadmap-progress", "--help"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /--repo-root/);
  const bad = run(["nope"]);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown entry 'nope'/);
});

test("every entry starts", () => {
  const { home, project } = sandboxHome();
  const env = { HOME: home, USERPROFILE: home, EVENT4U_LINK_KEY: "" };
  const smoke = {
    "roadmap-progress": ["--help"],
    "link-crypto": ["keystatus"],
  };
  assert.deepEqual(Object.keys(smoke).sort(), Object.keys(ENTRIES).sort(), "a new entry needs a smoke line");
  for (const [id, args] of Object.entries(smoke)) {
    const r = run([id, ...args], { cwd: project, env });
    assert.equal(r.status, 0, `${id}: ${r.stderr}`);
  }
});

test("without type stripping ac-run refuses with exit 2", () => {
  const r = run(["roadmap-progress", "--help"], { nodeArgs: ["--no-experimental-strip-types"] });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /22\.18/);
});

test("every in-process module loads through loadAc", () => {
  const script = `
    import { loadAc, IN_PROCESS } from ${JSON.stringify(new URL("../scripts/ac-run.mjs", import.meta.url).href)};
    for (const rel of IN_PROCESS) {
      const mod = await loadAc(rel);
      if (Object.keys(mod).length === 0) throw new Error(rel + " exports nothing");
    }
    let refused = false;
    try { await loadAc("src/scripts/janitor.ts"); } catch (e) { refused = e.code === 2; }
    if (!refused) throw new Error("a file off the allowlist loaded");
    console.log("ok");
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, PATH: `${SHIM.dir}${path.delimiter}${process.env.PATH}` },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ok/);
});

test("the closure of every allowlisted file runs on plain Node", () => {
  const roots = [...new Set([...Object.values(ENTRIES), ...IN_PROCESS])].map((r) => path.join(AC_ROOT, r));
  for (const r of roots) assert.ok(fs.existsSync(r), `${rel(r)} is gone — update scripts/ac-run.mjs`);
  const { files, problems, spawnFiles } = walkClosure(roots);
  assert.ok(files.length >= roots.length);
  assert.deepEqual(problems, []);
  const unexpected = spawnFiles.map(rel).filter((f) => !SPAWN_ALLOWED.has(f));
  assert.deepEqual(unexpected, [], "a new spawn site in the closure: review it, then add it to SPAWN_ALLOWED");
});

test("the closure walk turns red on an enum, an alias and a foreign package", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ac-closure-"));
  const entry = path.join(dir, "entry.ts");
  const dep = path.join(dir, "dep.ts");
  fs.writeFileSync(entry, "import { x } from './dep.js';\nimport * as fs from 'node:fs';\nexport const y: number = x;\n");
  fs.writeFileSync(dep, "import type { Thing } from 'some-types';\nexport const x: number = 1;\n");
  assert.deepEqual(walkClosure([entry]).problems, [], "the clean fixture passes");

  fs.appendFileSync(dep, "export enum Colour { Red, Green }\n");
  assert.match(walkClosure([entry]).problems.join("\n"), /not erasable/);

  fs.writeFileSync(dep, "import { a } from '@/lib/a.js';\nimport left from 'left-pad';\nexport const x = 1;\n");
  const problems = walkClosure([entry]).problems.join("\n");
  assert.match(problems, /alias or absolute import @\/lib\/a\.js/);
  assert.match(problems, /package left-pad is not allowed/);
});

// Root tooling under scripts/ reaches agent-config's sources only through
// loadAc, so the allowlist and the closure test above cover everything it runs.
// (The older parity tests under tests/ compare agent-config's copies directly
// and are not root tooling.)
test("root tooling imports agent-config only through loadAc", () => {
  const offenders = [];
  const STATIC_AC = /\bfrom\s*["'`][^"'`]*agent-config\/src\//;
  const AC_PATH = /agent-config\/src\/|["'`]agent-config["'`]\s*,\s*["'`]src["'`]/;
  for (const name of fs.readdirSync(path.join(ROOT, "scripts"), { recursive: true }).map(String)) {
    if (!/\.(mjs|js|cjs)$/.test(name) || name === "ac-run.mjs" || name === "ac-ts-loader.mjs") continue;
    const code = fs
      .readFileSync(path.join(ROOT, "scripts", name), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    if (STATIC_AC.test(code) || (/\bimport\s*\(/.test(code) && AC_PATH.test(code))) offenders.push(`scripts/${name}`);
  }
  assert.deepEqual(offenders, [], "load agent-config modules with loadAc() from scripts/ac-run.mjs (and list them in IN_PROCESS)");
});

test("the committed fixture repository renders the committed dashboard", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ac-fixture-"));
  const src = path.join(FIXTURE, "repo", "agents", "roadmaps");
  fs.mkdirSync(path.join(dir, "agents", "roadmaps"), { recursive: true });
  for (const f of fs.readdirSync(src)) {
    const text = fs.readFileSync(path.join(src, f), "utf8").replace(/\r\n/g, "\n");
    fs.writeFileSync(path.join(dir, "agents", "roadmaps", f), text);
  }
  const r = run(["roadmap-progress", "--no-archive", "--repo-root", dir], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  const got = fs.readFileSync(path.join(dir, "agents", "roadmaps-progress.md"), "utf8");
  const expected = fs.readFileSync(path.join(FIXTURE, "expected-dashboard.md"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(got.slice(0, got.indexOf("## Age\n")), expected);
});

test("A4b: agent-config's link_crypto reads the root's tokens and resolves keys in the same order", () => {
  const { home, project } = sandboxHome();
  fs.writeFileSync(path.join(project, ".agent-settings.yml"), "secrets:\n  link_encryption_key: project-key-1111\n");
  fs.mkdirSync(path.join(home, ".event4u", "agent-config"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".event4u", "agent-config", "agent-settings.yml"),
    "secrets:\n  link_encryption_key: global-key-2222\n",
  );
  const script = `
    import { loadAc } from ${JSON.stringify(new URL("../scripts/ac-run.mjs", import.meta.url).href)};
    import { encrypt, resolveKeys } from ${JSON.stringify(new URL("../scripts/link-crypto.mjs", import.meta.url).href)};
    const ac = await loadAc("src/scripts/_lib/link_crypto.ts");
    const fromRoot = encrypt("https://example.com/parity", "k-root");
    const fromAc = ac.encrypt("https://example.com/parity", "k-ac");
    console.log(JSON.stringify({
      acReadsRoot: ac.decrypt(fromRoot, ["wrong", "k-root"]),
      fromAc,
      acKeys: ac.resolve_keys(process.cwd()),
      rootKeys: resolveKeys({ projectRoot: process.cwd() }),
    }));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: project,
    encoding: "utf8",
    env: { ...process.env, HOME: home, USERPROFILE: home, EVENT4U_LINK_KEY: "env-key-3333" },
  });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.equal(out.acReadsRoot, "https://example.com/parity");
  assert.equal(rootDecrypt(out.fromAc, "k-ac"), "https://example.com/parity");
  assert.deepEqual(out.acKeys, ["project-key-1111", "global-key-2222", "env-key-3333"]);
  assert.deepEqual(out.rootKeys, out.acKeys);
});

test("no step of this suite reached for tsx or npx", () => {
  assert.equal(fs.existsSync(SHIM.marker), false, fs.existsSync(SHIM.marker) ? fs.readFileSync(SHIM.marker, "utf8") : "");
});
