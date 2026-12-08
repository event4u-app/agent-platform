// Every store writer of the privacy roadmap's 2.2 wiring list, through the
// guard: a credential from the shared corpus planted in the writer's input is
// in no file afterwards; with the guard gone the write is refused (a person's
// write) or held in quarantine (an automated one); and a guard that passes
// everything lets the same input through, which proves the search can see it.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { appendActivity, ACTIVITY_FILE, readActivity } from "../src/activity.js";
import { writeAttention } from "../src/attention.js";
import { AttachmentRefused, resolveAttachment, stagingDir } from "../src/bridge/attachments.js";
import { submitAnswer, submitMessage } from "../src/bridge/inbox.js";
import { writePending } from "../src/bridge/pending.js";
import { cmdAdd, cmdImport } from "../src/commands/profiles.js";
import { writeInbox } from "../src/council-runs.js";
import { daemonLog } from "../src/daemon.js";
import { appendDebug, readDebug } from "../src/debug-log.js";
import { writeBrief } from "../src/handoff.js";
import { takeInHook } from "../src/hook-intake.js";
import { appendEvent } from "../src/hooks.js";
import { recordResumeError, writeLaunch } from "../src/launches.js";
import { RequestStore } from "../src/link/requests.js";
import { writeMailConfig } from "../src/mail/mailboxes.js";
import { setRemoteMapping } from "../src/mappings.js";
import { appendNotification } from "../src/notifications.js";
import { createPool, renamePool } from "../src/pools.js";
import { renameProfile, ROOT } from "../src/profiles.js";
import { writeRunMeta } from "../src/run-names.js";
import { cleanJson, guardDir, quarantineState, rearmGuard, setGuardForTests, StoreRefused } from "../src/store-guard.js";
import { Store, storeFile } from "../src/store/store.js";
import { addSwarm } from "../src/swarms.js";
import { saveLineup } from "../src/swarm-lineups.js";
import { HOME_BUNDLES, writeBundle } from "../src/swarm-bundle.js";
import { guardWrite } from "../src/vendor/secret-guard/index.js";

const CORPUS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/secrets");
const fixture = (name: string) => fs.readFileSync(path.join(CORPUS, "found", `${name}.txt`), "utf8").split("{{cut}}").join("").trim();

// From the corpus: a bare token (fits a name), and whole lines as a person would paste them.
const PAT = fixture("github-fine-grained-pat").split("=")[1]!;
const GOOGLE = /AIza\w+/.exec(fixture("google-api-key"))![0];
const DB_URL = fixture("db-url-postgres");
const NEEDLE = "fakefixturenotareal"; // in PAT and GOOGLE, searched case-insensitively
const DB_NEEDLE = "fixture0pass0word77";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "as-sw-"));
const passAll = (store: string) => ({ ok: true as const, store });

/** Every file or folder under `dirs` whose name or bytes hold `needle` (case-insensitive); the quarantine is skipped when asked. */
function holding(dirs: readonly string[], needle: string, skipQuarantine = false): string[] {
  const out: string[] = [];
  const quarantine = path.join(guardDir(), "quarantine");
  const walk = (p: string) => {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(p);
    } catch {
      return;
    }
    if (skipQuarantine && p === quarantine) return;
    if (path.basename(p).toLowerCase().includes(needle)) out.push(p);
    if (st.isDirectory()) for (const n of fs.readdirSync(p)) walk(path.join(p, n));
    else if (st.isFile() && fs.readFileSync(p).toString("latin1").toLowerCase().includes(needle)) out.push(p);
  };
  for (const d of dirs) walk(d);
  return out;
}

/** The state folder back to empty between cases; the keychain stub the isolation put there stays. */
function wipeHome(): void {
  for (const n of fs.readdirSync(ROOT)) if (n !== "security") fs.rmSync(path.join(ROOT, n), { recursive: true, force: true });
}

afterEach(() => {
  setGuardForTests(guardWrite);
  wipeHome();
});

interface Case {
  store: string;
  /** person: a credential refuses the write; auto: it is redacted, or held while the guard is down. */
  kind: "person" | "auto";
  plant: string;
  needle: string;
  /** Prepares what the writer needs, with the real guard; returns a folder the writer writes into, if any outside the state folder. */
  setup?: () => string;
  /** Runs the writer with `text` in its input. */
  run: (text: string, dir: string) => unknown;
  /** An automated writer whose caller needs the result: with the guard down it throws instead of writing. */
  throwsWhenHeld?: boolean;
  /** Output with no replay (daemon.log): with the guard down the line is withheld and held nowhere. */
  withheldWhenDown?: boolean;
}

function councilTable(): string {
  const cwd = tmp();
  const dir = path.join(cwd, "agents", "runtime", "council", "live", "c-live");
  fs.mkdirSync(dir, { recursive: true });
  const ev = (o: Record<string, unknown>) => JSON.stringify({ v: 1, at: "2026-11-24T10:00:00Z", ...o }) + "\n";
  fs.writeFileSync(path.join(dir, "live.jsonl"), ev({ type: "run.started", subcommand: "run", ask: "Ship it?", seats: [{ id: "anthropic#architect", member: "anthropic", model: "sonnet", role: "Architect" }] }) + ev({ type: "seat.started", seat: "anthropic#architect", turn: 1 }));
  fs.writeFileSync(path.join(dir, "inbox.jsonl"), "");
  return cwd;
}

const hookRoot = (): string => {
  const r = tmp();
  fs.mkdirSync(path.join(r, "claude", "work", "config"), { recursive: true });
  return r;
};

const CASES: Case[] = [
  // ---- person-facing: refused ----
  { store: "pools (create)", kind: "person", plant: PAT, needle: NEEDLE, run: (t) => createPool(t) },
  { store: "pools (rename)", kind: "person", plant: PAT, needle: NEEDLE, setup: () => (createPool("daily"), ""), run: (t) => renamePool("daily", t) },
  { store: "mappings (map --remote)", kind: "person", plant: PAT, needle: NEEDLE, run: (t) => setRemoteMapping(`github.com/acme/${t}`, "claude", "work") },
  {
    store: "login-mail",
    kind: "person",
    plant: PAT,
    needle: NEEDLE,
    run: (t) => writeMailConfig({ v: 3, mailboxes: [{ id: "imap-me", kind: "imap", host: "imap.invalid", port: 993, secure: true, user: t, address: null, addedAt: "2026-12-05T00:00:00Z" }] }),
  },
  {
    store: "profile-dir (rename)",
    kind: "person",
    plant: PAT,
    needle: NEEDLE,
    setup: () => (fs.mkdirSync(path.join(ROOT, "codex", "old", "config"), { recursive: true }), ""),
    run: (t) => renameProfile("codex", "old", t),
  },
  { store: "bridge-inbox (send)", kind: "person", plant: DB_URL, needle: DB_NEEDLE, run: (t) => submitMessage(ROOT, "claude/work/s1", { text: `use ${t} for the migration`, source: "cli" }) },
  { store: "bridge-inbox (answer --reason)", kind: "person", plant: PAT, needle: NEEDLE, run: (t) => submitAnswer(ROOT, "claude/work/s1", { approvalId: "a1", decision: "deny", reason: `use ${t} instead`, source: "cli" }) },
  { store: "council-inbox", kind: "person", plant: DB_URL, needle: DB_NEEDLE, setup: councilTable, run: (t, cwd) => writeInbox(cwd, "c-live", { type: "say", text: `use ${t} for the migration` }) },
  { store: "bracket-run-names", kind: "person", plant: PAT, needle: NEEDLE, setup: tmp, run: (t, dir) => writeRunMeta(dir, { v: 1, name: { text: `run ${t}`, by: "user", at: "2026-12-05T00:00:00Z" } }) },
  {
    store: "attachments (text file)",
    kind: "person",
    plant: DB_URL,
    needle: DB_NEEDLE,
    run: (t) => resolveAttachment({ file: { name: "notes.env", data: Buffer.from(`# app\n${t}\n`).toString("base64") } }, { cwd: tmp(), staging: stagingDir(ROOT, "claude/work/s1") }),
  },
  {
    store: "attachments (file name)",
    kind: "person",
    plant: PAT,
    needle: NEEDLE,
    run: (t) => resolveAttachment({ file: { name: `${t}.txt`, data: Buffer.from("plain notes\n").toString("base64") } }, { cwd: tmp(), staging: stagingDir(ROOT, "claude/work/s1") }),
  },

  // ---- automated: redacted, or held while the guard is down ----
  { store: "notifications", kind: "auto", plant: GOOGLE, needle: NEEDLE, run: (t) => appendNotification({ kind: "error", title: `fetch failed ${t}`, message: `key ${t}` }) },
  {
    store: "notifications and hook-events through hook-intake",
    kind: "auto",
    plant: GOOGLE,
    needle: NEEDLE,
    setup: hookRoot,
    run: (t, r) => takeInHook({ hook_event_name: "StopFailure", session_id: "s1", error: `rate ${t}` }, { CLAUDE_CONFIG_DIR: path.join(r, "claude", "work", "config") }, r),
  },
  { store: "activity", kind: "auto", plant: GOOGLE, needle: NEEDLE, run: (t) => appendActivity({ kind: "login", target: "claude/work", action: "failed", reason: `server said ${t}`, ok: false }) },
  { store: "debug-log", kind: "auto", plant: GOOGLE, needle: NEEDLE, run: (t) => appendDebug([{ kind: "error", what: "call", error: `boom ${t}` }]) },
  {
    store: "hook-events",
    kind: "auto",
    plant: GOOGLE,
    needle: NEEDLE,
    run: (t) => appendEvent(path.join(ROOT, "events", "claude-work.jsonl"), { event: "StopFailure", sessionId: "s1", error: t, at: "2026-12-05T00:00:00.000Z" }),
  },
  {
    store: "store (events)",
    kind: "auto",
    plant: GOOGLE,
    needle: NEEDLE,
    throwsWhenHeld: true,
    run: async (t) => {
      const s = await Store.open(storeFile(ROOT));
      try {
        s.ingest({ producer: "ring:claude/work", seq: 1, provider: "claude", account: "work", record: { event: "StopFailure", sessionId: "s1", error: t, at: "2026-12-05T00:00:00Z" } });
      } finally {
        s.close();
      }
    },
  },
  {
    store: "store (launches)",
    kind: "auto",
    plant: GOOGLE,
    needle: NEEDLE,
    run: (t) => {
      const file = storeFile(ROOT);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeLaunch(file, { id: "l1", provider: "claude", account: "work", sessionId: "s1", origin: "as-chat", cwd: "/w", startedAt: "2026-12-05T00:00:00Z" }, { failReason: `spawn ${t}` });
      recordResumeError(file, "l1", `resume said ${t}`);
    },
  },
  {
    store: "attention",
    kind: "auto",
    plant: GOOGLE,
    needle: NEEDLE,
    run: (t) => writeAttention(path.join(ROOT, "attention.json"), { snoozed: {}, last: { a: { kind: "waiting", who: `session ${t}`, what: "waits" } } as never, history: [], lastSeenAt: null }),
  },
  {
    store: "bridge-pending",
    kind: "auto",
    plant: GOOGLE,
    needle: NEEDLE,
    run: (t) => writePending(ROOT, { key: "claude/work/s1", pid: process.pid, items: [{ id: "t1", tool: "Bash", summary: `curl -H key:${t}`, since: "2026-12-05T00:00:00Z" }] }),
  },
  {
    store: "handoff-briefs",
    kind: "auto",
    plant: GOOGLE,
    needle: NEEDLE,
    throwsWhenHeld: true,
    setup: () => {
      fs.mkdirSync(path.join(ROOT, "claude", "work", "config"), { recursive: true });
      return "";
    },
    run: (t) => writeBrief(path.join(ROOT, "claude", "work", "config"), "s1", `# Handoff\n\nThe session used ${t}.\n`),
  },
  // The task is kept as its sha only (swarm 1.1); the folder is still stored text.
  { store: "swarms", kind: "auto", plant: GOOGLE, needle: NEEDLE, throwsWhenHeld: true, run: (t) => addSwarm({ folder: `/w/${t}`, task: "deploy", worktree: false, members: [] }) },
  // The name and the members' model are what the person types into a saved line-up (swarm 6.3): a credential refuses the write. The name is capped at 40 characters, so the credential rides in a model.
  { store: "swarm-lineups", kind: "person", plant: PAT, needle: NEEDLE, run: (t) => saveLineup({ name: "pair", shape: "compete", members: [{ tool: "claude", model: t, effort: "" }], mode: "council" }) },
  {
    store: "swarm-bundle",
    kind: "auto",
    plant: GOOGLE,
    needle: NEEDLE,
    throwsWhenHeld: true,
    run: (t) => writeBundle(path.join(ROOT, HOME_BUNDLES, "sw-20261202-abcdef"), `deploy with ${t}\n`, [{ label: "A", facts: { state: "done" }, claims: `I used ${t}\n`, patch: `+key=${t}\n` }]),
  },
  {
    store: "switch-requests",
    kind: "auto",
    plant: GOOGLE,
    needle: NEEDLE,
    run: (t) => new RequestStore(path.join(ROOT, "switch-requests")).raise({ account: "claude/work", session: `claude/work/${t}`, reason: { window: "5h", fill: 90, resetsAt: null }, raisedBy: "as-daemon", candidates: [] }),
  },
  {
    store: "daemon-log",
    kind: "auto",
    withheldWhenDown: true,
    plant: GOOGLE,
    needle: NEEDLE,
    // The service manager redirects the daemon's stdout into daemon.log; here the redirect is a file in a temp folder.
    setup: tmp,
    run: (t, dir) => {
      const log = console.log;
      console.log = (line: string) => fs.appendFileSync(path.join(dir, "daemon.log"), `${line}\n`);
      try {
        daemonLog(`follow sync: ${t}`);
      } finally {
        console.log = log;
      }
    },
  },
];

/** A person's write refused: StoreRefused, or AttachmentRefused carrying its message (what the chat shows). */
const refused = (pattern: RegExp, needle: string) => (e: unknown) => {
  assert.ok(e instanceof StoreRefused || e instanceof AttachmentRefused, String(e));
  assert.match((e as Error).message, pattern);
  assert.ok(!(e as Error).message.toLowerCase().includes(needle), "the message names store and category, never the value");
  return true;
};

async function prepared(c: Case): Promise<string> {
  setGuardForTests(guardWrite);
  return c.setup?.() ?? "";
}

for (const c of CASES) {
  test(`${c.store}: a planted credential reaches no file`, async () => {
    const dir = await prepared(c);
    if (c.kind === "person") await assert.rejects(async () => c.run(c.plant, dir), refused(/^write to [\w-]+ refused: secret-found \(/, c.needle));
    else await c.run(c.plant, dir);
    assert.deepEqual(holding([ROOT, dir].filter(Boolean), c.needle), []);
  });

  test(`${c.store}: with the guard gone the write is ${c.kind === "person" ? "refused" : c.withheldWhenDown ? "withheld" : "held in quarantine"}`, async () => {
    const dir = await prepared(c);
    setGuardForTests(null);
    if (c.kind === "person") await assert.rejects(async () => c.run(c.plant, dir), refused(/guard-missing: the credential check is not working, so nothing was saved/, c.needle));
    else if (c.throwsWhenHeld) await assert.rejects(async () => c.run(c.plant, dir), /not working/);
    else await c.run(c.plant, dir);
    assert.deepEqual(holding([ROOT, dir].filter(Boolean), c.needle, true), [], "nothing outside the quarantine");
    if (c.withheldWhenDown) assert.equal(quarantineState().total, 0, "daemon output is withheld, not held");
    else if (c.kind === "auto") assert.ok(quarantineState().total >= 1, "held");
    else assert.equal(quarantineState().total, 0, "a refused write is not held");
  });

  test(`${c.store}: positive control, a guard that passes everything lets the planted value through`, async () => {
    const dir = await prepared(c);
    setGuardForTests(passAll);
    await c.run(c.plant, dir);
    assert.ok(holding([ROOT, dir].filter(Boolean), c.needle).length > 0, "the search sees the value when nothing stops it");
  });
}

test("profile-dir: add and import refuse a credential in the new name before anything is written or started", async () => {
  for (const g of [guardWrite, null]) {
    setGuardForTests(g);
    assert.throws(() => cmdAdd("claude", PAT), refused(g ? /secret-found/ : /guard-missing/, NEEDLE));
    await assert.rejects(() => cmdImport("codex", PAT), refused(g ? /secret-found/ : /guard-missing/, NEEDLE));
    assert.deepEqual(holding([ROOT], NEEDLE), []);
  }
});

test("the planted values are ones the product's older redaction let through, so the guard is what stops them", async () => {
  const { redactSecrets } = await import("../src/activity.js");
  const { clean } = await import("../src/debug-log.js");
  for (const v of [GOOGLE, DB_URL]) assert.equal(redactSecrets(v), v);
  assert.ok(clean(GOOGLE).includes(GOOGLE));
});

test("a binary attachment is staged as dropped: the detector reads text, and a binary's bytes are not scanned", () => {
  const staging = stagingDir(ROOT, "claude/work/s2");
  const bytes = Buffer.concat([Buffer.from([0, 1, 2, 0xff]), Buffer.from(DB_URL)]);
  const r = resolveAttachment({ file: { name: "blob.bin", data: bytes.toString("base64") } }, { cwd: tmp(), staging });
  assert.equal(r.kind, "ref");
  assert.equal(holding([staging], DB_NEEDLE).length, 1);
});

test("held entries of the append-style stores are written once the guard works again; a held credential is dropped", () => {
  setGuardForTests(null);
  appendActivity({ kind: "switch", target: "claude/work", action: "activated", reason: "user ran use", ok: true });
  appendActivity({ kind: "switch", target: "claude/work", action: "activated", reason: `with ${GOOGLE}`, ok: true });
  appendDebug([{ kind: "action", what: "open-session" }]);
  const events = path.join(ROOT, "events", "claude-work.jsonl");
  assert.equal(appendEvent(events, { event: "Stop", sessionId: "s1", at: "2026-12-05T00:00:00.000Z" }), null);
  assert.equal(fs.existsSync(ACTIVITY_FILE), false);
  assert.equal(fs.existsSync(events), false);
  setGuardForTests(guardWrite);
  const r = rearmGuard();
  assert.deepEqual([r.working, r.replayed, r.refused], [true, 3, 1]);
  assert.deepEqual(readActivity().map((e) => e.reason), ["user ran use"]);
  assert.deepEqual(readDebug().map((e) => e.what), ["open-session"]);
  assert.equal(fs.readFileSync(events, "utf8").trim(), JSON.stringify({ event: "Stop", sessionId: "s1", at: "2026-12-05T00:00:00.000Z" }));
  assert.equal(holding([ROOT], NEEDLE).length, 0);
});

test("the hook ring line the store keys on is the line written, redacted or not", () => {
  const r = hookRoot();
  const env = { CLAUDE_CONFIG_DIR: path.join(r, "claude", "work", "config") };
  const t = takeInHook({ hook_event_name: "StopFailure", session_id: "s1", error: `x ${GOOGLE}` }, env, r)!;
  const ring = fs.readFileSync(path.join(r, "events", "claude-work.jsonl"), "utf8").trim().split("\n");
  assert.ok(ring.includes(t.line));
  assert.ok(!t.line.toLowerCase().includes(NEEDLE));
  assert.equal(JSON.stringify(t.record), t.line);
});

test("cleanJson keeps the shape a store reads back", () => {
  const n = cleanJson("notifications", { id: "1", ts: 1, kind: "info", title: `t ${GOOGLE}`, message: "m" });
  assert.deepEqual(Object.keys(n!), ["id", "ts", "kind", "title", "message"]);
});
