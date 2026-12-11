// `agent-nexus voice start` (road-to-a-voice-that-stops-when-you-do 2.7, AC3,
// AC5): a spoken project and agent are matched against known folders and the
// startable agents only; a unique match is announced with a token bound to
// exactly what would start; `--confirm` starts it once through the headless
// start and its idempotency key. No real agent runs: the runner is a fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { startsFile } from "../src/commands/headless.js";
import { parseVoiceArgs } from "../src/commands/voice.js";
import { keyHash, type PrintResult, type StartRecord } from "../src/headless.js";
import type { Project } from "../src/projects.js";
import { TOKEN, VOICE_START_TTL_MS, voiceStart, type VoiceStartDeps } from "../src/voice/start.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-voice-start-")));
const folder = (name: string) => {
  const p = path.join(base, name);
  fs.mkdirSync(p, { recursive: true });
  return p;
};
let ids = 0;
const project = (name: string, dir: string, extra: Partial<Project> = {}): Project => ({
  id: `p-${String(++ids).padStart(8, "0")}`,
  name,
  revision: 1,
  members: [{ kind: "folder", path: dir, remote: null, main: true }],
  pinned: false,
  archived: false,
  order: ids,
  createdAt: "2026-12-01T00:00:00.000Z",
  ...extra,
});
const PROJECTS = [
  project("Billing API", folder("billing-api")),
  project("Billing App", folder("billing-app")),
  project("Website", folder("website")),
  project("Docs", folder("docs")),
  project("Old Shop", folder("old-shop"), { archived: true }),
];
const T0 = Date.parse("2026-12-08T10:00:00Z");

interface Call {
  argv: string[];
  cwd: string;
  stdin: string;
  env: Record<string, string>;
}

/** A runner that plays `run -p`: records the key in the start store as the real one does, prints its result line. */
function fakeRunner(result: (c: Call) => Partial<PrintResult> | null, file: string) {
  const calls: Call[] = [];
  return {
    calls,
    headless(argv: string[], o: { cwd: string; stdin: string; env: Record<string, string> }) {
      const c = { argv, ...o };
      calls.push(c);
      const r = result(c);
      const k = argv[argv.indexOf("--idempotency-key") + 1]!;
      const rec: StartRecord = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { v: 1, starts: [] };
      rec.starts.push({ hash: keyHash(k), key: r?.key ?? null, status: r && r.status !== "failed" && r.status !== "refused" ? "started" : "failed", at: new Date(T0).toISOString() });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(rec));
      const line = r ? JSON.stringify({ v: 1, op: "print", provider: "claude", account: "work", key: null, status: "done", answer: "ok", denied: [], reason: null, code: null, durationMs: 1, costUsd: null, input: { mode: "remote", seen: false }, ...r }) : "";
      return { done: Promise.resolve({ code: r ? 0 : 1, stdout: line ? `${line}\n` : "", stderr: r ? "" : "claude: not found\n" }), kill: () => undefined };
    },
  };
}

function deps(over: Partial<VoiceStartDeps> = {}): VoiceStartDeps & { runner: ReturnType<typeof fakeRunner> } {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asw-voice-starts-")), "starts.json");
  return {
    projects: () => PROJECTS,
    account: () => ({ name: "work" }),
    startedBy: () => [],
    now: () => T0,
    startsFile: file,
    tokensFile: path.join(path.dirname(file), "voice", "start-tokens.json"),
    runner: fakeRunner((c) => ({ key: "claude/work/s-1", status: "done" }), file),
    ...over,
  } as VoiceStartDeps & { runner: ReturnType<typeof fakeRunner> };
}

test("a unique spoken project is announced with folder, account and agent, and a token; nothing starts", async () => {
  const d = deps();
  const r = await voiceStart({ project: "website", agent: "claude", prompt: "fix the failing test" }, d);
  assert.equal(r.status, "announced");
  if (r.status !== "announced") return;
  assert.deepEqual({ project: r.project.name, folder: r.folder, agent: r.agent, account: r.account }, { project: "Website", folder: path.join(base, "website"), agent: "claude", account: "work" });
  assert.match(r.token, TOKEN);
  assert.equal(r.expiresAt, new Date(T0 + VOICE_START_TTL_MS).toISOString());
  assert.equal(d.runner.calls.length, 0, "no start without the announcement being confirmed");
});

test("two similar project names lead to a question listing both, and no start", async () => {
  const d = deps();
  const r = await voiceStart({ project: "billing", agent: "claude", prompt: "go" }, d);
  assert.equal(r.status, "question");
  if (r.status !== "question") return;
  assert.equal(r.ask, "project");
  assert.deepEqual(r.candidates.map((c) => c.name).sort(), ["Billing API", "Billing App"]);
  assert.equal(d.runner.calls.length, 0);
});

test("an unknown or archived project, an unknown agent, a refused account: refused, nothing starts", async () => {
  for (const [req, why] of [
    [{ project: "zebra farm", agent: "claude", prompt: "go" }, /no known project/],
    [{ project: "old shop", agent: "claude", prompt: "go" }, /no known project/],
    [{ project: "website", agent: "antigravity", prompt: "go" }, /not an agent a voice start can start/],
    [{ project: "website", agent: "claude", prompt: "   " }, /first prompt/],
  ] as const) {
    const d = deps();
    const r = await voiceStart(req, d);
    assert.equal(r.status, "refused", JSON.stringify(req));
    if (r.status === "refused") assert.match(r.reason, why);
    assert.equal(d.runner.calls.length, 0);
  }
  const blocked = await voiceStart({ project: "website", agent: "claude", prompt: "go" }, deps({ account: () => ({ name: null, blocked: "every account is at its limit" }) }));
  assert.equal(blocked.status, "refused");
  const none = await voiceStart({ project: "website", agent: "claude", prompt: "go" }, deps({ account: () => ({ name: null }) }));
  assert.equal(none.status, "refused");
});

test("two similar agents, or an account the start choice cannot decide, lead to a question", async () => {
  const agents = deps({ agents: [{ id: "claude", labels: ["claude"] }, { id: "codex", labels: ["claudex"] }] });
  const a = await voiceStart({ project: "website", agent: "claud", prompt: "go" }, agents);
  assert.equal(a.status, "question");
  if (a.status === "question") assert.equal(a.ask, "agent");
  const acct = await voiceStart({ project: "website", agent: "codex", prompt: "go" }, deps({ account: () => ({ name: null, ask: ["work", "home"] }) }));
  assert.equal(acct.status, "question");
  if (acct.status === "question") assert.deepEqual([acct.ask, acct.candidates.map((c) => c.name)], ["account", ["work", "home"]]);
  const noAgent = await voiceStart({ project: "website", prompt: "go" }, deps());
  assert.equal(noAgent.status, "question", "without a project default nothing picks the agent silently");
  const byDefault = await voiceStart({ project: "Website", prompt: "go" }, deps({ projects: () => [project("Website", folder("website"), { startDefaults: { tool: "codex" } })] }));
  assert.equal(byDefault.status === "announced" && byDefault.agent, "codex");
});

test("confirm starts once through run -p with the token as its idempotency key; the receipt comes from the start", async () => {
  const d = deps();
  const ann = await voiceStart({ project: "website", agent: "claude", prompt: "fix the failing test" }, d);
  assert.equal(ann.status, "announced");
  if (ann.status !== "announced") return;
  const r = await voiceStart({ project: "website", agent: "claude", prompt: "fix the failing test", confirm: ann.token }, d);
  assert.equal(r.status, "started");
  if (r.status !== "started") return;
  assert.deepEqual({ key: r.key, replay: r.replay, folder: r.folder, account: r.account, agent: r.agent }, { key: "claude/work/s-1", replay: false, folder: path.join(base, "website"), account: "work", agent: "claude" });
  assert.equal(r.result?.status, "done");
  assert.equal(d.runner.calls.length, 1);
  const c = d.runner.calls[0]!;
  assert.deepEqual(c.argv, ["run", "-p", "-", "work", "--provider", "claude", "--cwd", path.join(base, "website"), "--idempotency-key", ann.token, "--output-format", "json"]);
  assert.equal(c.cwd, path.join(base, "website"));
  assert.equal(c.stdin, "fix the failing test");
  assert.deepEqual(c.env, { AGENT_NEXUS_TURN_INPUT: "voice" });
  for (const flag of ["--mode", "--model", "--effort", "--permission-mode", "--dangerously-skip-permissions", "--force"]) assert.equal(c.argv.includes(flag), false, flag);

  const again = await voiceStart({ project: "website", agent: "claude", prompt: "fix the failing test", confirm: ann.token }, { ...d, now: () => T0 + 10 * 60_000 });
  assert.equal(again.status, "started");
  if (again.status === "started") assert.deepEqual([again.key, again.replay], ["claude/work/s-1", true]);
  assert.equal(d.runner.calls.length, 1, "a replay of the token starts nothing new");
});

test("a failed start is returned as failed with its reason, never as started; a replay says failed too", async () => {
  const d0 = deps();
  const d = { ...d0, runner: fakeRunner(() => ({ status: "failed", reason: "the account is signed out", key: null }), d0.startsFile!) };
  const ann = await voiceStart({ project: "website", agent: "claude", prompt: "go" }, d);
  if (ann.status !== "announced") return assert.fail(ann.status);
  const r = await voiceStart({ project: "website", agent: "claude", prompt: "go", confirm: ann.token }, d);
  assert.deepEqual([r.status, r.status === "failed" && r.reason], ["failed", "the account is signed out"]);
  const replay = await voiceStart({ project: "website", agent: "claude", prompt: "go", confirm: ann.token }, d);
  assert.equal(replay.status, "failed");
  assert.equal(d.runner.calls.length, 1);

  const silent = { ...d0, runner: fakeRunner(() => null, d0.startsFile!) };
  const ann2 = await voiceStart({ project: "website", agent: "claude", prompt: "go" }, silent);
  if (ann2.status !== "announced") return assert.fail(ann2.status);
  const r2 = await voiceStart({ project: "website", agent: "claude", prompt: "go", confirm: ann2.token }, silent);
  assert.equal(r2.status, "failed");
  if (r2.status === "failed") assert.match(r2.reason, /claude: not found/);
});

test("a token older than 2 minutes, one for another prompt, folder or account, or a forged one starts nothing", async () => {
  const d = deps();
  const ann = await voiceStart({ project: "website", agent: "claude", prompt: "go" }, d);
  if (ann.status !== "announced") return assert.fail(ann.status);
  const late = await voiceStart({ project: "website", agent: "claude", prompt: "go", confirm: ann.token }, { ...d, now: () => T0 + VOICE_START_TTL_MS + 1 });
  assert.equal(late.status, "refused");
  if (late.status === "refused") assert.match(late.reason, /expired/);
  for (const [req, over] of [
    [{ project: "website", agent: "claude", prompt: "go and delete everything" }, {}],
    [{ project: "website", agent: "codex", prompt: "go" }, {}],
    [{ project: "docs", agent: "claude", prompt: "go" }, {}],
    [{ project: "website", agent: "claude", prompt: "go" }, { account: () => ({ name: "home" }) }],
  ] as const) {
    const r = await voiceStart({ ...req, confirm: ann.token }, { ...d, ...over });
    assert.equal(r.status, "refused", JSON.stringify(req));
    if (r.status === "refused") assert.match(r.reason, /changed since it was announced/);
  }
  const forged = await voiceStart({ project: "website", agent: "claude", prompt: "go", confirm: "vs1.zzz.0000000000000000.00000000000000000000000000000000" }, d);
  assert.equal(forged.status, "refused");
  const junk = await voiceStart({ project: "website", agent: "claude", prompt: "go", confirm: "../../etc" }, d);
  assert.equal(junk.status, "refused");
  assert.equal(d.runner.calls.length, 0);
});

const sha = (x: string) => crypto.createHash("sha256").update(x).digest("hex");

test("a correctly formed token this machine never announced starts nothing", async () => {
  const d = deps();
  const website = PROJECTS.find((p) => p.name === "Website")!;
  const issued = T0.toString(36);
  const nonce = crypto.randomBytes(8).toString("hex");
  const mac = sha(["agent-nexus voice start", issued, nonce, website.id, path.join(base, "website"), "claude", "work", sha("go")].join("\u0000")).slice(0, 32);
  const counterfeit = `vs1.${issued}.${nonce}.${mac}`;
  assert.match(counterfeit, TOKEN);
  const r = await voiceStart({ project: "website", agent: "claude", prompt: "go", confirm: counterfeit }, d);
  assert.equal(r.status, "refused");
  if (r.status === "refused") assert.match(r.reason, /not announced here/);
  assert.equal(d.runner.calls.length, 0, "a minted token without an announcement starts nothing");

  const ann = await voiceStart({ project: "website", agent: "claude", prompt: "go" }, d);
  if (ann.status !== "announced") return assert.fail(ann.status);
  const elsewhere = await voiceStart({ project: "website", agent: "claude", prompt: "go", confirm: ann.token }, { ...d, tokensFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asw-voice-other-")), "start-tokens.json") });
  assert.equal(elsewhere.status, "refused", "a token another store issued is not one this one issued");
  assert.equal(d.runner.calls.length, 0);
});

test("a confirm uses up its announcement; a replay answers the first start from the start store", async () => {
  const d = deps();
  const ann = await voiceStart({ project: "website", agent: "claude", prompt: "go" }, d);
  if (ann.status !== "announced") return assert.fail(ann.status);
  const stored = fs.readFileSync(d.tokensFile!, "utf8");
  assert.equal(stored.includes(ann.token), false, "the store holds the token's hash, never the token");
  assert.equal(stored.includes("go"), false);
  const first = await voiceStart({ project: "website", agent: "claude", prompt: "go", confirm: ann.token }, d);
  assert.equal(first.status, "started");
  assert.equal(JSON.parse(fs.readFileSync(d.tokensFile!, "utf8")).tokens.length, 0, "consumed by the start");
  const replay = await voiceStart({ project: "website", agent: "claude", prompt: "go", confirm: ann.token }, d);
  assert.equal(replay.status, "started");
  if (replay.status === "started") assert.deepEqual([replay.key, replay.replay], ["claude/work/s-1", true]);
  assert.equal(d.runner.calls.length, 1);
});

test("announcements expire from the store after 2 minutes and are pruned", async () => {
  const d = deps();
  const old = await voiceStart({ project: "website", agent: "claude", prompt: "go" }, d);
  if (old.status !== "announced") return assert.fail(old.status);
  await voiceStart({ project: "docs", agent: "claude", prompt: "go" }, { ...d, now: () => T0 + VOICE_START_TTL_MS + 1 });
  assert.equal(JSON.parse(fs.readFileSync(d.tokensFile!, "utf8")).tokens.length, 1, "the expired announcement was pruned");
});

test("voice start where the host cannot tell an agent from a person is refused at both steps", async () => {
  const d = deps({ startedBy: () => null });
  const r = await voiceStart({ project: "website", agent: "claude", prompt: "go" }, d);
  assert.equal(r.status, "refused");
  if (r.status === "refused") assert.match(r.reason, /cannot read this machine.s process table/);
  assert.equal(fs.existsSync(d.tokensFile!), false, "nothing announced");
  const person = await voiceStart({ project: "website", agent: "claude", prompt: "go" }, deps());
  assert.equal(person.status, "announced", "with host facts, the person is announced");
  if (person.status !== "announced") return;
  const c = await voiceStart({ project: "website", agent: "claude", prompt: "go", confirm: person.token }, d);
  assert.equal(c.status, "refused");
  assert.equal(d.runner.calls.length, 0);
});

test("voice start from inside an agent session is refused at both steps", async () => {
  const d = deps({ startedBy: () => [{ kind: "session", key: "claude/work/abcd-1234" }] });
  const r = await voiceStart({ project: "website", agent: "claude", prompt: "go" }, d);
  assert.equal(r.status, "refused");
  if (r.status === "refused") assert.match(r.reason, /an agent session/);
  const c = await voiceStart({ project: "website", agent: "claude", prompt: "go", confirm: "vs1.a.0000000000000000.00000000000000000000000000000000" }, d);
  assert.equal(c.status, "refused");
  assert.equal(d.runner.calls.length, 0);
});

test("voice start takes no mode, model, account, permission or force flag (AC5)", () => {
  assert.deepEqual(parseVoiceArgs(["start", "--project", "web site", "--agent", "codex", "--prompt", "--fix it", "--confirm", "vs1.a.b.c", "--json"]), {
    sub: "start",
    project: "web site",
    agent: "codex",
    prompt: "--fix it",
    confirm: "vs1.a.b.c",
    json: true,
  });
  for (const flag of ["--mode", "--model", "--account", "--permission-mode", "--effort", "--advisor", "--provider", "--dangerously-skip-permissions", "--force", "--cwd", "--always"]) {
    assert.throws(() => parseVoiceArgs(["start", "--project", "web", "--prompt", "go", flag, "x"]), new RegExp(`does not take ${flag}`), flag);
  }
  assert.throws(() => parseVoiceArgs(["start", "--prompt", "go"]), /--project/);
  assert.throws(() => parseVoiceArgs(["start", "--project", "web", "--project", "shop", "--prompt", "go"]), /once/);
});

test("the start store holds only the token's hash, never the token or the prompt", async () => {
  const d = deps();
  const ann = await voiceStart({ project: "website", agent: "claude", prompt: "secret plan" }, d);
  if (ann.status !== "announced") return assert.fail(ann.status);
  await voiceStart({ project: "website", agent: "claude", prompt: "secret plan", confirm: ann.token }, d);
  const text = fs.readFileSync(d.startsFile!, "utf8");
  assert.doesNotMatch(text, new RegExp(ann.token.replace(/\./g, "\\.")));
  assert.doesNotMatch(text, /secret plan/);
  assert.equal(startsFile(base), path.join(base, "headless", "starts.json"), "the store is the headless one");
});

test("a voice start's first turn is labelled voice and never seen; nothing else becomes seen or typed", async () => {
  const { turnInputFrom } = await import("../src/commands/headless.js");
  assert.deepEqual(turnInputFrom("voice"), { mode: "voice", seen: false });
  assert.deepEqual(turnInputFrom("mcp"), { mode: "mcp", seen: false });
  for (const v of [undefined, "", "typed", "remote", "voice-seen", "VOICE"]) assert.deepEqual(turnInputFrom(v), { mode: "remote", seen: false }, String(v));
});

test("a token that expires between the check and the consume starts nothing: expiry is read again inside the locked consume", async () => {
  const d = deps();
  const ann = await voiceStart({ project: "website", agent: "claude", prompt: "go" }, d);
  if (ann.status !== "announced") return assert.fail(ann.status);
  // The first reading is the last valid millisecond; resolving the account takes long enough to cross it.
  const times = [T0 + VOICE_START_TTL_MS];
  const clock = () => times.shift() ?? T0 + VOICE_START_TTL_MS + 1;
  const r = await voiceStart({ project: "website", agent: "claude", prompt: "go", confirm: ann.token }, { ...d, now: clock });
  assert.equal(r.status, "refused");
  if (r.status === "refused") assert.match(r.reason, /expired/);
  assert.equal(d.runner.calls.length, 0, "nothing started");

  const d2 = deps();
  const ann2 = await voiceStart({ project: "website", agent: "claude", prompt: "go" }, d2);
  if (ann2.status !== "announced") return assert.fail(ann2.status);
  const atEdge = await voiceStart({ project: "website", agent: "claude", prompt: "go", confirm: ann2.token }, { ...d2, now: () => T0 + VOICE_START_TTL_MS });
  assert.equal(atEdge.status, "started", "the last valid millisecond still starts");
});

test("the CLI's voice start checks the caller before it reads stdin", async () => {
  const { voiceStartCli } = await import("../src/commands/voice.js");
  let read = false;
  const stdin = (async function* () {
    read = true;
    yield Buffer.from("never");
  })();
  const r = await voiceStartCli({ sub: "start", project: "website", prompt: "-", json: true }, { startedBy: () => [{ kind: "session", key: null }], stdin });
  assert.equal(r.status, "refused");
  assert.equal(read, false, "stdin untouched for a refused caller");
  const none = await voiceStartCli({ sub: "start", project: "website", prompt: "-", json: true }, { startedBy: () => null, stdin });
  assert.equal(none.status, "refused", "no process table (Windows): refused, fail-closed");
  assert.equal(read, false);
});

// --- 3.10 the voice hint (OQ-V5, owner 2026-12-09: a setting, default off) -------------------

const HINT_OFF = { v: 1 as const, approvals: "off" as const, hint: false, selfOpen: false, sendOthers: false };
const HINT_ON = { ...HINT_OFF, hint: true };

async function confirmed(d: ReturnType<typeof deps>, agent = "claude") {
  const ann = await voiceStart({ project: "website", agent, prompt: "fix the failing test" }, d);
  assert.equal(ann.status, "announced");
  if (ann.status !== "announced") throw new Error("not announced");
  return voiceStart({ project: "website", agent, prompt: "fix the failing test", confirm: ann.token }, d);
}

test("3.10 default: no hint without the setting; argv, prompt and environment are today's", async () => {
  for (const settings of [undefined, () => HINT_OFF]) {
    const d = deps(settings ? { settings } : {});
    const r = await confirmed(d);
    assert.equal(r.status, "started");
    const c = d.runner.calls[0]!;
    assert.deepEqual(c.env, { AGENT_NEXUS_TURN_INPUT: "voice" });
    assert.equal(c.stdin, "fix the failing test");
    assert.equal(c.argv.includes("--append-system-prompt"), false);
    if (r.status === "started") assert.equal(r.hint, undefined);
  }
});

test("3.10 verify: with the setting on, the owner's text is unchanged and the hint is in the start's record", async () => {
  const { VOICE_HINT, VOICE_HINT_ENV } = await import("../src/voice/hint.js");
  const d = deps({ settings: () => HINT_ON });
  const r = await confirmed(d);
  assert.equal(r.status, "started");
  const c = d.runner.calls[0]!;
  assert.equal(c.stdin, "fix the failing test", "the prompt goes in byte for byte");
  assert.deepEqual(c.argv, ["run", "-p", "-", "work", "--provider", "claude", "--cwd", path.join(base, "website"), "--idempotency-key", c.argv[c.argv.indexOf("--idempotency-key") + 1]!, "--output-format", "json"], "argv unchanged: the hint is no flag a caller could vary");
  assert.deepEqual(c.env, { AGENT_NEXUS_TURN_INPUT: "voice", [VOICE_HINT_ENV]: "1" });
  if (r.status === "started") assert.equal(r.hint, VOICE_HINT);
  assert.match(VOICE_HINT, /short questions/i);
  assert.match(VOICE_HINT, /numbered options/i);
});

test("3.10: the announcement says the hint will be added, and only when the setting is on", async () => {
  const { VOICE_HINT } = await import("../src/voice/hint.js");
  const on = await voiceStart({ project: "website", agent: "claude", prompt: "x" }, deps({ settings: () => HINT_ON }));
  assert.equal(on.status === "announced" && on.hint, VOICE_HINT);
  const off = await voiceStart({ project: "website", agent: "claude", prompt: "x" }, deps({ settings: () => HINT_OFF }));
  assert.equal(off.status === "announced" && off.hint, undefined);
});

test("3.10: Codex gets no hint, and the start says why", async () => {
  const d = deps({ settings: () => HINT_ON });
  const r = await confirmed(d, "codex");
  assert.equal(r.status, "started");
  assert.deepEqual(d.runner.calls[0]!.env, { AGENT_NEXUS_TURN_INPUT: "voice" });
  if (r.status === "started") {
    assert.equal(r.hint, undefined);
    assert.match(r.hintSkipped ?? "", /codex/i);
  }
});

test("3.10: run -p adds the hint only to a new Claude session started by voice, and never as part of the prompt", async () => {
  const { voiceHintArgs, VOICE_HINT } = await import("../src/voice/hint.js");
  assert.deepEqual(voiceHintArgs("claude", "1", { mode: "voice", seen: false }, false), ["--append-system-prompt", VOICE_HINT]);
  assert.deepEqual(voiceHintArgs("claude", undefined, { mode: "voice", seen: false }, false), [], "no flag: no hint");
  assert.deepEqual(voiceHintArgs("claude", "1", { mode: "remote", seen: false }, false), [], "not started by voice: no hint");
  assert.deepEqual(voiceHintArgs("claude", "1", { mode: "mcp", seen: false }, false), [], "an MCP start (the remote door included) is not a voice start");
  assert.deepEqual(voiceHintArgs("claude", "1", { mode: "voice", seen: false }, true), [], "a resumed session got it, or not, when it started");
  assert.deepEqual(voiceHintArgs("codex", "1", { mode: "voice", seen: false }, false), [], "Codex: none");
  for (const v of ["0", "true", "yes", "", "1 "]) assert.deepEqual(voiceHintArgs("claude", v, { mode: "voice", seen: false }, false), [], JSON.stringify(v));
});

test("3.10: a start over the SSH door is not a voice start and never gets the hint, whatever the setting", async () => {
  const { runResolvedStart, resolveStart } = await import("../src/voice/start.js");
  const d = deps({ settings: () => HINT_ON });
  const r = await resolveStart({ project: "website", agent: "claude" }, d);
  assert.ok(!("op" in r));
  if ("op" in r) return;
  const out = await runResolvedStart(r, "fix it", "door-1", "remote", d, d.startsFile!);
  assert.deepEqual(d.runner.calls[0]!.env, { AGENT_NEXUS_TURN_INPUT: "remote" });
  assert.equal(out.status === "started" && out.hint, undefined);
});
