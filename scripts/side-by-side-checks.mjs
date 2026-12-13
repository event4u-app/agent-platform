// The decisions of the side-by-side run that need no install: where it may run,
// the fake data, how command output is read, the named checks per platform and
// the protocol. scripts/side-by-side.mjs does the installing; tests/
// side-by-side-run.test.mjs pins this file.
import * as fs from "node:fs";
import * as path from "node:path";

export const SCENARIOS = ["switch-first", "nexus-first", "old-switch"];

/** The last Switch on npm without the bridge (road-to-nexus-beside-switch 1.5). */
export const OLD_SWITCH = "2.14.3";

export const PRODUCTS = {
  switch: { name: "Agent Switch", npm: "@event4u/agent-switch", bin: "agent-switch", label: "com.event4u.agent-switch", unit: "agent-switch.service" },
  nexus: { name: "Agent Nexus", npm: "@event4u/agent-nexus", bin: "agent-nexus", label: "com.event4u.agent-nexus", unit: "agent-nexus.service" },
};

/** Null when this process may install globally and register services. */
export function runnerRefusal(env) {
  if (env.GITHUB_ACTIONS !== "true" || env.RUNNER_ENVIRONMENT !== "github-hosted") {
    return "side-by-side.mjs installs both products globally and registers services; it runs on a fresh GitHub-hosted runner only (GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted). Nothing was changed.";
  }
  if (!env.RUNNER_TEMP) return "RUNNER_TEMP is not set; the run keeps its files there. Nothing was changed.";
  return null;
}

/** What of a previous agent install is in this HOME; the run starts only from none. */
export function homeLeftovers(home) {
  const fixed = [".agent-switch", ".claude", ".codex", ".gemini", ".antigravity"];
  const found = fixed.filter((f) => fs.existsSync(path.join(home, f)));
  for (const dir of [path.join("Library", "LaunchAgents"), path.join(".config", "systemd", "user")]) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(home, dir));
    } catch {
      continue;
    }
    for (const n of names) if (/^(com\.event4u\.agent-|agent-(switch|nexus)\.service$)/.test(n)) found.push(path.join(dir, n));
  }
  return found;
}

const DROPPED = /(TOKEN|SECRET|PASSWORD|CREDENTIAL|_AUTH|USERCONFIG)|^ACTIONS_ID_TOKEN|^ACTIONS_RUNTIME|^(CLAUDE|CODEX|ANTIGRAVITY|EVENT4U|AGENT_SWITCH|AGENT_NEXUS)/i;

/** The environment every command of the run gets: no token, no secret, no
 *  variable that points a product at another state folder or profile. */
export function childEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([k, v]) => v !== undefined && !DROPPED.test(k)));
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A path in either slash, case-insensitive on Windows-shaped paths. */
function pathRe(p) {
  const win = /^[A-Za-z]:\\/.test(p);
  const body = p.split(/[\\/]/).map(escapeRe).join("[\\\\/]");
  return new RegExp(body, win ? "gi" : "g");
}

/** Text for the protocol: the runner's paths shortened, secret-shaped strings dropped. */
export function redact(text, { home, temp, workspace }) {
  let out = String(text ?? "");
  if (temp) out = out.replace(pathRe(temp), "$$RUNNER_TEMP");
  // Before HOME: on Linux and macOS runners the checkout lies inside it.
  if (workspace) out = out.replace(pathRe(workspace), "$$WORKSPACE");
  if (home) out = out.replace(pathRe(home), "~");
  return out
    .replace(/\b(sk-ant-|sk-|ghp_|gho_|ghs_|github_pat_|npm_|xox[abp]-)[A-Za-z0-9_-]{12,}/g, "[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[redacted]");
}

const PROFILES = ["claude/home", "claude/work", "codex/side"];

/**
 * Fake data as a user of Switch has it: three profiles, a pool, a folder rule
 * for `project` and usage history. No credential file, no token: the profiles
 * cannot sign in, so no command can reach a provider with them.
 */
export function seedState(root, { project, now = new Date() }) {
  const iso = (hoursAgo) => new Date(now.getTime() - hoursAgo * 3_600_000).toISOString();
  for (const p of PROFILES) {
    const config = path.join(root, ...p.split("/"), "config");
    fs.mkdirSync(config, { recursive: true });
    if (p.startsWith("claude/")) fs.writeFileSync(path.join(config, "settings.json"), JSON.stringify({ theme: "dark" }, null, 2) + "\n");
  }
  fs.writeFileSync(
    path.join(root, "pools.json"),
    JSON.stringify({ pools: [{ id: "daily", name: "Daily", members: ["claude/work", "claude/home"], createdAt: iso(48) }] }, null, 2) + "\n",
  );
  fs.writeFileSync(path.join(root, "mappings.json"), JSON.stringify({ mappings: { [project]: { claude: "work" } } }, null, 2) + "\n");
  const samples = [3, 2, 1].map((h, i) => ({ at: iso(h), windows: [{ key: "five_hour", utilization: 10 + i * 5 }, { key: "seven_day", utilization: 30 }] }));
  fs.writeFileSync(path.join(root, "claude", "work", "usage-history.json"), JSON.stringify({ samples }, null, 2) + "\n");
  fs.writeFileSync(path.join(root, "claude", "home", "usage-history.json"), JSON.stringify({ samples: samples.slice(0, 1) }, null, 2) + "\n");
  fs.writeFileSync(path.join(root, ".layout-v2"), "2\n");
  return { profiles: [...PROFILES], ruleProfile: "claude/work", project };
}

const readJsonOrNull = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** The user's data as content, not bytes: a writer may reformat what it keeps. */
export function snapshotData(root) {
  const profiles = [];
  const history = {};
  for (const provider of ["antigravity", "claude", "codex"]) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(root, provider));
    } catch {
      continue;
    }
    for (const n of names.sort()) {
      if (!fs.existsSync(path.join(root, provider, n, "config"))) continue;
      profiles.push(`${provider}/${n}`);
      const h = readJsonOrNull(path.join(root, provider, n, "usage-history.json"));
      if (h) history[`${provider}/${n}`] = h;
    }
  }
  return { profiles, pools: readJsonOrNull(path.join(root, "pools.json")), mappings: readJsonOrNull(path.join(root, "mappings.json")), history };
}

const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}

/** What changed between two snapshots, by name; empty when nothing did. */
export function diffData(before, after) {
  const out = [];
  for (const k of ["profiles", "pools", "mappings"]) if (!same(before[k], after[k])) out.push(k);
  for (const p of new Set([...Object.keys(before.history), ...Object.keys(after.history)])) {
    if (!same(before.history[p], after.history[p])) out.push(`history ${p}`);
  }
  return out;
}

/** The tracer (`NODE_OPTIONS=--require trace.cjs`) writes one JSON line per Node process, with the
 *  script's real path: on Linux and macOS npm starts a global command through a link in its bin folder. */
export const TRACER_SOURCE = `try { const fs = require("node:fs"); let s = process.argv[1] || ""; try { s = fs.realpathSync(s); } catch {} fs.appendFileSync(process.env.SBS_TRACE, JSON.stringify({ pid: process.pid, script: s }) + "\\n"); } catch {}\n`;

export function tracedScripts(text) {
  const out = [];
  for (const line of String(text).split("\n")) {
    try {
      const e = JSON.parse(line);
      if (typeof e?.script === "string") out.push(e.script);
    } catch {
      /* not a trace line */
    }
  }
  return out;
}

const entryOf = (product) => new RegExp(`[\\\\/]@event4u[\\\\/]${product}[\\\\/]dist[\\\\/]index\\.js$`, "i");

/** Which installed CLI answered: Nexus when its entry ran at all, else Switch when its did. */
export function answeredBy(scripts) {
  if (scripts.some((s) => entryOf("agent-nexus").test(s))) return "agent-nexus";
  if (scripts.some((s) => entryOf("agent-switch").test(s))) return "agent-switch";
  return null;
}

/** `agent-switch nexus-bridge --json`. */
export function bridgeStatus(stdout) {
  for (const line of String(stdout).split("\n")) {
    try {
      const v = JSON.parse(line);
      if (v && typeof v.active === "boolean") return v;
    } catch {
      /* not the JSON line */
    }
  }
  return null;
}

export function productOfCommandLine(cmdline) {
  const m = /[\\/]@event4u[\\/](agent-switch|agent-nexus)[\\/]dist[\\/]index\.js/i.exec(String(cmdline ?? ""));
  return m ? m[1].toLowerCase() : null;
}

/**
 * Whether the service manager has a product's registration.
 * probe.file: the unit or plist file exists (not used on Windows);
 * probe.query: `launchctl list` / `systemctl --user is-enabled <unit>` / `schtasks /query /tn <label>`.
 */
export function registration(platform, product, probe) {
  const q = probe.query ?? { status: null, stdout: "" };
  if (platform === "darwin") {
    const loaded = q.status === 0 && String(q.stdout).split("\n").some((l) => l.trim().split(/\s+/).pop() === product.label);
    return { registered: loaded || probe.file, detail: `plist ${probe.file ? "present" : "absent"}, launchd job ${loaded ? "loaded" : "not loaded"}` };
  }
  if (platform === "linux") {
    const state = String(q.stdout).trim().split("\n")[0] || "unknown";
    return { registered: probe.file || q.status === 0, detail: `unit file ${probe.file ? "present" : "absent"}, is-enabled: ${state}` };
  }
  if (platform === "win32") {
    return { registered: q.status === 0, detail: q.status === 0 ? `logon task ${product.label} present` : `no logon task ${product.label}` };
  }
  return { registered: false, detail: `no service manager known on ${platform}` };
}

/** Whether the runner has a service manager a user service can be registered with. */
export function serviceManager(platform, probe) {
  if (platform === "darwin") {
    return probe?.status === 0 ? { available: true, name: "launchd" } : { available: false, why: "launchd has no GUI session for this user on the runner (launchctl print gui/<uid> failed)" };
  }
  if (platform === "linux") {
    const state = String(probe?.stdout ?? "").trim();
    return /^(running|degraded|starting|initializing)$/.test(state)
      ? { available: true, name: "systemd --user" }
      : { available: false, why: `no systemd user instance on the runner (systemctl --user is-system-running: ${state || "no answer"})` };
  }
  if (platform === "win32") {
    return probe?.status === 0 ? { available: true, name: "Task Scheduler" } : { available: false, why: "schtasks does not answer on the runner" };
  }
  return { available: false, why: `no service manager known on ${platform}` };
}

/** Nexus' refusal beside a Switch without the bridge, with the way to update it. */
export function updateRefusal({ status, out }) {
  return status !== 0 && String(out).includes("npm install -g @event4u/agent-switch@latest");
}

/** `agent-nexus doctor --json`: the note on a shell line that calls agent-switch, with its fix. */
export function doctorShellNote(text) {
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    return { ok: false, detail: "doctor --json printed no JSON" };
  }
  const c = (report?.checks ?? []).find((x) => x.id === "shell-integration");
  if (!c) return { ok: false, detail: "no shell-integration check" };
  const ok = c.status === "info" && /agent-switch/.test(`${c.title} ${c.detail}`) && /agent-nexus shellenv install/.test(c.fix ?? "");
  return { ok, detail: `${c.status}: ${c.title}${c.fix ? ` — fix: ${c.fix}` : ""}` };
}

/** `agent-nexus doctor --json`: its active-cli check (what the shell wrapper calls on each prompt), or null. */
export function doctorActiveCli(text) {
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    return null;
  }
  const check = (report?.checks ?? []).find((x) => x.id === "active-cli");
  return check ? { status: check.status, title: check.title } : null;
}

/** Mean and median of timing samples in whole milliseconds; null without samples. */
export function timing(samples) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  const median = sorted.length % 2 ? sorted[Math.floor(mid)] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { n: samples.length, mean: Math.round(samples.reduce((a, b) => a + b, 0) / samples.length), median: Math.round(median) };
}

const c = (id, name, service = false) => ({ id, name, service });
const bridgeChecks = (step) => [
  c("bridge-list", `${step} bridge: agent-switch list reaches Nexus`),
  c("bridge-dir", `${step} bridge: agent-switch dir --guard from a shell line reaches Nexus`),
  c("bridge-hook", `${step} bridge: a Claude hook event reaches Nexus`),
  c("info-bars", `${step} info bars: Nexus sees a bridged Switch, Switch sees Nexus`),
];

/** The named checks of one scenario on one platform, in run order. */
export function plan(scenario, platform) {
  const setup = c("setup", `${scenario}: runner HOME holds no agent data`);
  if (scenario === "switch-first") {
    return [
      setup,
      c("seeded", "1.1 Switch alone: seeded data is listed by agent-switch list"),
      c("switch-registered", "1.1 Switch alone: its service is registered and its daemon runs", true),
      c("switch-gone", "1.1 Nexus installed: Switch's registration is gone and its daemon stepped down", true),
      c("nexus-runs", "1.1 Nexus installed: Nexus' service is registered and Nexus' daemon runs", true),
      ...(platform === "win32" ? [c("handover", "1.6 Windows: Nexus' logon task, started while Switch's daemon ran, runs within a minute of Switch stepping down", true)] : []),
      ...bridgeChecks("1.1"),
      c("data", "1.1 data unchanged"),
      c("active-cli-doctor", "5.1 agent-nexus doctor warns exactly when active-cli names Switch's installed CLI"),
      c("active-cli-repair", "5.1 with active-cli-repair on, a command passed on by Switch points active-cli at Nexus' installed CLI"),
      c("switch-removed", "1.4 Switch removed: the agent-switch command is gone"),
      c("nexus-untouched", "1.4 Switch removed: Nexus' daemon and registration are untouched", true),
      c("nexus-lists", "1.4 Switch removed: agent-nexus list still lists the data"),
      c("doctor", "1.4 Switch removed: doctor notes the shell line that calls agent-switch, with its fix"),
    ];
  }
  if (scenario === "nexus-first") {
    return [
      setup,
      c("seeded", "1.2 Nexus alone: seeded data is listed by agent-nexus list"),
      c("nexus-registered", "1.2 Nexus alone: its service is registered and its daemon runs", true),
      c("switch-never", "1.2 Switch installed: Switch never registers a service, also on `agent-switch service install`", true),
      c("nexus-keeps", "1.2 Switch installed: Nexus' daemon keeps running", true),
      ...bridgeChecks("1.2"),
      c("data", "1.2 data unchanged"),
      c("nexus-retired", "1.3 Nexus removed: its daemon notices its code is gone, removes its registration and exits", true),
      c("switch-alone", "1.3 Nexus removed: agent-switch runs alone again"),
      c("switch-service-back", "1.3 Nexus removed: agent-switch service install brings Switch's service back and its daemon polls", true),
      c("data-after", "1.3 data unchanged"),
    ];
  }
  if (scenario === "old-switch") {
    return [
      setup,
      c("old-installs", `1.5 Switch ${OLD_SWITCH} from npm installs beside Nexus and carries no bridge`),
      c("refuse-service", `1.5 agent-nexus service install refuses beside ${OLD_SWITCH} with the update line`),
      c("refuse-activate", `1.5 agent-nexus activate refuses beside ${OLD_SWITCH} with the update line`),
      c("bridge-after-update", "1.5 after the update to a Switch with the bridge, agent-switch list reaches Nexus"),
      c("service-after-update", "1.5 after the update, agent-nexus service install succeeds and Nexus' daemon runs", true),
      c("data", "1.5 data unchanged"),
    ];
  }
  throw new Error(`unknown scenario ${scenario}; one of ${SCENARIOS.join(", ")}`);
}

/** 0 when every planned check passed or was skipped with a reason. */
export function exitCode(planned, results) {
  for (const p of planned) {
    const r = results.get(p.id);
    if (!r || r.status === "fail" || (r.status === "skip" && !r.why)) return 1;
  }
  return 0;
}

/** A code fence longer than any backtick run inside the text. */
export function fence(text, lang = "") {
  const longest = Math.max(0, ...(String(text).match(/`+/g) ?? []).map((m) => m.length));
  const f = "`".repeat(Math.max(3, longest + 1));
  return `${f}${lang}\n${text}\n${f}`;
}

const MAX_OUT = 4000;
const cap = (s) => (s.length > MAX_OUT ? `${s.slice(0, MAX_OUT)}\n… (${s.length - MAX_OUT} more characters in the artifact log)` : s);

/** The protocol of one job, as Markdown: checks first, then every command. */
export function renderProtocol({ platform, scenario, planned, results, manager, steps, observations = [] }) {
  const mark = { pass: "pass", fail: "FAIL", skip: "skip" };
  const lines = [`## Side by side: ${scenario} on ${platform}`, ""];
  lines.push(manager?.available ? `Service manager: ${manager.name}.` : `Service manager: **none on this runner** — ${manager?.why ?? "not probed"}. Checks that need one are skipped and say so.`, "");
  lines.push("| Check | Result | Detail |", "|---|---|---|");
  for (const p of planned) {
    const r = results.get(p.id);
    const status = r ? mark[r.status] : "FAIL";
    const detail = r ? (r.why ?? r.detail ?? "") : "never ran";
    lines.push(`| ${p.name} | ${status} | ${String(detail).replace(/\|/g, "\\|").replace(/\n/g, " ")} |`);
  }
  if (observations.length) lines.push("", "### Observed, not judged", "", ...observations.map((o) => `- ${o}`));
  lines.push("", "### Commands", "");
  for (const s of steps) {
    lines.push(`#### ${s.label}`, "", fence(`$ ${s.cmd}`, "sh"), "", `exit ${s.status ?? "none"} · ${s.ms} ms`, "");
    const out = [s.out, s.err ? `[stderr]\n${s.err}` : ""].filter((x) => x && x.trim()).join("\n");
    if (out) lines.push(fence(cap(out.trimEnd())), "");
  }
  return lines.join("\n") + "\n";
}
