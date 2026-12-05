// Roadmap road-to-stores-that-leave-with-their-owner, step 1.1: `import` copies
// the default ~/.claude into a new profile, but leaves the account-scoped
// settings (`claude-settings status` names them "kept out of profiles") behind
// and names them, never their values.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../dist/index.js");
const CORPUS = path.resolve(HERE, "../../../../tests/fixtures/secrets/found");
const gate = { skip: fs.existsSync(CLI) ? false : "run `pnpm run build` first (dist/index.js missing)" };
const TOKEN = /gh\w+/.exec(fs.readFileSync(path.join(CORPUS, "github-pat.txt"), "utf8").split("{{cut}}").join(""))![0];

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(p));
    else out.push(p);
  }
  return out;
}

function plantHome(): { home: string; fakeHome: string; transcript: string; settings: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "anx-import-env-"));
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "anx-import-env-home-"));
  const claude = path.join(fakeHome, ".claude");
  fs.mkdirSync(path.join(claude, "projects", "-work-repo"), { recursive: true });
  const transcript = path.join(claude, "projects", "-work-repo", "abc.jsonl");
  fs.writeFileSync(transcript, `${JSON.stringify({ type: "user", message: { content: "hello" } })}\n`);
  const settings = path.join(claude, "settings.json");
  fs.writeFileSync(
    settings,
    JSON.stringify({ model: "opus", env: { GITHUB_TOKEN: TOKEN, MAX_THINKING_TOKENS: "8000" }, apiKeyHelper: "/usr/local/bin/key-helper" }, null, 2),
  );
  return { home, fakeHome, transcript, settings };
}

function runImport(home: string, fakeHome: string, extra: string[] = []) {
  const env = { ...process.env, AGENT_SWITCH_HOME: home, HOME: fakeHome, USERPROFILE: fakeHome };
  return spawnSync("node", [CLI, "import", "imp", ...extra], { env, encoding: "utf8" });
}

test("import: a settings env token stays in ~/.claude, transcripts copy unchanged, the left-behind keys are named", gate, () => {
  const { home, fakeHome, transcript, settings } = plantHome();
  try {
    const r = runImport(home, fakeHome);
    assert.equal(r.status, 0, r.stderr);
    for (const f of filesUnder(home)) assert.ok(!fs.readFileSync(f, "utf8").includes(TOKEN), `token copied into ${f}`);
    assert.ok(fs.readFileSync(settings, "utf8").includes(TOKEN), "positive control: the source still holds the token");

    const cfg = filesUnder(home).find((f) => f.endsWith(path.join("imp", "config", "settings.json")));
    assert.ok(cfg, "the profile has its settings.json");
    const copied = JSON.parse(fs.readFileSync(cfg!, "utf8"));
    assert.equal(copied.model, "opus", "ordinary settings travel");
    assert.deepEqual(copied.env, { MAX_THINKING_TOKENS: "8000" }, "a non-credential env value travels");
    assert.equal(copied.apiKeyHelper, undefined);

    const t = filesUnder(home).find((f) => f.endsWith(path.join("projects", "-work-repo", "abc.jsonl")));
    assert.ok(t, "the transcript is copied");
    assert.deepEqual(fs.readFileSync(t!), fs.readFileSync(transcript), "transcript bytes unchanged");

    assert.match(r.stdout, /env\.GITHUB_TOKEN/);
    assert.match(r.stdout, /apiKeyHelper/);
    assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN), "names only, never the value");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("import --json names the left-behind keys, never their values", gate, () => {
  const { home, fakeHome } = plantHome();
  try {
    const r = runImport(home, fakeHome, ["--json"]);
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.profile, "imp");
    assert.deepEqual(j.leftBehind, ["env.GITHUB_TOKEN", "apiKeyHelper"].sort());
    assert.ok(!r.stdout.includes(TOKEN));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("import: a symlinked ~/.claude/settings.json is not rewritten through the link", gate, () => {
  const { home, fakeHome, settings } = plantHome();
  const dotfiles = fs.mkdtempSync(path.join(os.tmpdir(), "anx-import-env-dot-"));
  try {
    const real = path.join(dotfiles, "settings.json");
    fs.renameSync(settings, real);
    fs.symlinkSync(real, settings);
    const before = fs.readFileSync(real, "utf8");
    const r = runImport(home, fakeHome);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(real, "utf8"), before, "the owner's own settings file is untouched");
    for (const f of filesUnder(home)) assert.ok(!fs.readFileSync(f, "utf8").includes(TOKEN), `token copied into ${f}`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(dotfiles, { recursive: true, force: true });
  }
});
