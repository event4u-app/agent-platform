// An approved switch request is carried out by the product's own background
// service, with no other product installed. The service runs in the foreground
// against an empty temporary state and moves a session by handoff, which needs
// no provider and no network.
//
// Run through the isolated runner, which blocks service and keychain tools.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const APPS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "apps");
const MODULES = process.env.CONTRACT_MODULE ? [process.env.CONTRACT_MODULE] : ["agent-switch", "agent-nexus"];
const SESSION = "11111111-2222-4333-8444-555555555555";

function seed() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "move-"));
  const state = path.join(home, ".agent-switch");
  for (const [provider, name, fill] of [["claude", "work", 93], ["codex", "cx", 5]]) {
    const config = path.join(state, provider, name, "config");
    fs.mkdirSync(config, { recursive: true });
    fs.writeFileSync(path.join(config, provider === "claude" ? ".claude.json" : "auth.json"), "{}");
    const resetsAt = new Date(Date.now() + 2 * 3_600_000).toISOString();
    fs.writeFileSync(
      path.join(state, provider, name, "usage-latest.json"),
      JSON.stringify({ windows: [{ key: "five_hour", label: "", utilization: fill, resetsAt }], routines: null, capturedAt: new Date().toISOString() }),
    );
  }
  const project = path.join(state, "claude", "work", "config", "projects", "-tmp-demo");
  fs.mkdirSync(project, { recursive: true });
  const line = (type, role, text, n) =>
    JSON.stringify({ type, uuid: `u${n}`, sessionId: SESSION, cwd: home, timestamp: new Date().toISOString(), message: { role, content: [{ type: "text", text }] } });
  fs.writeFileSync(path.join(project, `${SESSION}.jsonl`), [line("user", "user", "Rename the helper.", 1), line("assistant", "assistant", "Renaming it now.", 2)].join("\n") + "\n");
  return { home, state };
}

for (const module of MODULES) {
  test(`${module}: the service carries out an approved move to done`, { timeout: 90_000 }, async (t) => {
    const { home, state } = seed();
    const env = { ...process.env, HOME: home, USERPROFILE: home, AGENT_SWITCH_HOME: state };
    const cli = path.join(APPS, module, "dist", "index.js");
    const run = (...args) => {
      const r = spawnSync(process.execPath, [cli, ...args, "--json"], { env, encoding: "utf8", timeout: 30_000 });
      assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
      return JSON.parse(r.stdout);
    };

    const { request } = run("switch", "request", "--session", `claude/work/${SESSION}`, "--by", "ac");
    const decided = run("switch", "decide", request.id, "approve", "--target", "codex/cx", "--how", "handoff", "--by", "ac:claude");
    assert.equal(decided.request.state, "approved");

    const output = [];
    const service = spawn(process.execPath, [cli, "service", "run"], { env, stdio: ["ignore", "pipe", "pipe"] });
    service.stdout.on("data", (d) => output.push(String(d)));
    service.stderr.on("data", (d) => output.push(String(d)));
    t.after(() => service.kill("SIGKILL"));

    let last = decided.request;
    for (let i = 0; i < 120 && !["done", "failed"].includes(last.state); i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      last = run("switch", "show", request.id);
    }
    assert.equal(last.state, "done", `${JSON.stringify(last.outcome)}\n${output.join("")}`);
    assert.ok((last.outcome.resume ?? "").startsWith(`${module} handoff seed --to cx --provider codex --brief `), last.outcome.resume);
    const brief = last.outcome.resume.split("--brief ")[1];
    assert.ok(fs.existsSync(brief), `the brief ${brief} exists`);
  });
}
