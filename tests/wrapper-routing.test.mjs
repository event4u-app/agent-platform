// Characterization of step 5.1 (road-to-nexus-beside-switch): which CLI the generated
// shell wrapper actually calls on a `claude` launch. Nothing here starts a real agent:
// `claude`, `agent-switch` and `agent-nexus` are stub scripts in a temp dir, HOME is a temp dir.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const switchDist = path.join(ROOT, "apps", "agent-switch", "dist");
const nexusDist = path.join(ROOT, "apps", "agent-nexus", "dist");

const win = process.platform === "win32";

// The builds are imported inside the tests, never at module level: on Windows every
// test below skips and must not die on a missing file first. On a POSIX host a missing
// build is a loud failure of the test that needs it.
let generators;
async function scripts() {
  generators ??= {
    switch: (await import(pathToFileURL(path.join(switchDist, "shellenv.js")).href)).shellenvScript,
    nexus: (await import(pathToFileURL(path.join(nexusDist, "shellenv.js")).href)).shellenvScript,
  };
  return generators;
}

const SHELLS = [
  { name: "zsh", bin: "/bin/zsh", args: ["-f", "-c"] },
  { name: "bash", bin: "/bin/bash", args: ["--norc", "--noprofile", "-c"] },
].map((s) => ({ ...s, present: fs.existsSync(s.bin) }));
/** Why a shell's cases do not run here, or false. */
const skipFor = (shell) => (win ? "win32: the wrapper under test is the POSIX one" : shell.present ? false : `${shell.name} is not installed at ${shell.bin}`);

const tmp = (label) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `wrapper-routing-${label}-`)));

function stub(file, label, logFile) {
  fs.writeFileSync(file, `#!/bin/sh\necho "${label} $*" >> "${logFile}"\n`, "utf8");
  fs.chmodSync(file, 0o755);
}

/** Run `claude --version` through the wrapper in a clean shell; return the log lines. */
function launch(script, shell, activeCli) {
  const dir = tmp("run");
  try {
    const home = path.join(dir, "home");
    const bin = path.join(dir, "bin");
    const stubs = path.join(dir, "stubs");
    const log = path.join(dir, "calls.log");
    for (const d of [home, bin, stubs]) fs.mkdirSync(d, { recursive: true });
    stub(path.join(bin, "agent-switch"), "PATH:agent-switch", log);
    stub(path.join(bin, "agent-nexus"), "PATH:agent-nexus", log);
    stub(path.join(bin, "claude"), "claude", log);
    stub(path.join(stubs, "switch-stub"), "ACTIVE:switch-stub", log);
    stub(path.join(stubs, "nexus-stub"), "ACTIVE:nexus-stub", log);
    const cliFile = path.join(home, "active-cli");
    if (activeCli === "switch") fs.writeFileSync(cliFile, path.join(stubs, "switch-stub") + "\n");
    else if (activeCli === "nexus") fs.writeFileSync(cliFile, path.join(stubs, "nexus-stub") + "\n");
    else if (activeCli === "not-executable") {
      const p = path.join(stubs, "plain-file");
      fs.writeFileSync(p, "#!/bin/sh\nexit 0\n");
      fs.chmodSync(p, 0o644);
      fs.writeFileSync(cliFile, p + "\n");
    }
    const r = spawnSync(shell.bin, [...shell.args, `${script}\nclaude --version`], {
      env: { HOME: home, AGENT_SWITCH_HOME: home, PATH: `${bin}:/usr/bin:/bin` },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, `shell failed: ${r.stderr}`);
    return fs.existsSync(log) ? fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean) : [];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("a POSIX shell is available (or the platform skip says why)", { skip: win ? "win32: the wrapper under test is the POSIX one" : false }, () => {
  assert.ok(SHELLS.some((s) => s.present), "neither zsh nor bash exists: the wrapper cannot be exercised here");
});

// Switch's wrapper asks `dir --provider claude --guard -- <the start's args>`; Nexus's adds `--launch`.
const ORIGINS = [
  { origin: "switch", fallback: "PATH:agent-switch", dirArgs: "dir --provider claude --guard -- --version" },
  { origin: "nexus", fallback: "PATH:agent-nexus", dirArgs: "dir --provider claude --guard --launch -- --version" },
];
const ACTIVE = [
  { active: "switch", expectCli: () => "ACTIVE:switch-stub" },
  { active: "nexus", expectCli: () => "ACTIVE:nexus-stub" },
  { active: "missing", expectCli: (o) => o.fallback },
  { active: "not-executable", expectCli: (o) => o.fallback },
];

for (const shell of SHELLS) {
  for (const o of ORIGINS) {
    for (const a of ACTIVE) {
      test(`${shell.name}: ${o.origin} wrapper, active-cli ${a.active} -> ${a.expectCli(o)}`, { skip: skipFor(shell) }, async () => {
        // The wrapper is generated for the shell that runs it.
        const script = (await scripts())[o.origin](shell.name);
        const lines = launch(script, shell, a.active);
        assert.deepEqual(lines, [`${a.expectCli(o)} ${o.dirArgs}`, "claude --version"]);
      });
    }
  }
}

// `agent-switch shellenv` hands the wrapper over to Nexus's own when Nexus is on PATH.
// AGENT_SWITCH_BRIDGE=on is needed because a checkout never bridges without it (apps/agent-switch/src/nexus-bridge.ts).
const BRIDGED = [];
for (const shell of SHELLS) {
  BRIDGED.push({ shell, how: `--shell ${shell.name}`, args: ["--shell", shell.name], env: {} });
  BRIDGED.push({ shell, how: `no --shell, SHELL=${shell.bin}`, args: [], env: { SHELL: shell.bin } });
}
for (const b of BRIDGED) {
  test(`${b.shell.name}: bridged \`agent-switch shellenv\` (${b.how}) yields Nexus's own wrapper`, { skip: skipFor(b.shell) }, async () => {
    const { switch: switchScript, nexus: nexusScript } = await scripts();
    const dir = tmp("bridge");
    try {
      const home = path.join(dir, "home");
      const bin = path.join(dir, "bin");
      fs.mkdirSync(home, { recursive: true });
      fs.mkdirSync(bin, { recursive: true });
      fs.symlinkSync(path.join(nexusDist, "index.js"), path.join(bin, "agent-nexus"));
      const env = {
        HOME: home,
        AGENT_SWITCH_HOME: home,
        AGENT_SWITCH_BRIDGE: "on",
        ...b.env,
        PATH: `${bin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}/usr/bin${path.delimiter}/bin`,
      };
      const r = spawnSync(process.execPath, [path.join(switchDist, "index.js"), "shellenv", ...b.args], { env, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      const out = r.stdout.replace(/\r\n/g, "\n");
      assert.equal(out.trimEnd(), nexusScript(b.shell.name).replace(/\r\n/g, "\n").trimEnd());
      assert.notEqual(out.trimEnd(), switchScript(b.shell.name).trimEnd());
      assert.match(out, /elif command -v agent-nexus/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
