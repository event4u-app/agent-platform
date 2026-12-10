// The callers of the store guard around a write: a credential in a field the
// guard did not see, a refusal that quotes an unchecked name, and a write the
// guard held (it was not working) that the caller treated as done.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";

import { AttachmentRefused, MAX_ATTACHMENT_BYTES, resolveAttachment, stagingDir } from "../src/bridge/attachments.js";
import { cmdMail } from "../src/commands/mail.js";
import { cmdSwarm, startSwarm, type Self } from "../src/commands/swarm.js";
import { executeApproved, type Runner } from "../src/link/execute.js";
import { RequestStore, type Candidate } from "../src/link/requests.js";
import { readMailConfig, vaultFor, writeMailConfig } from "../src/mail/mailboxes.js";
import { ROOT } from "../src/profiles.js";
import { setGuardForTests } from "../src/store-guard.js";
import { IngestRejected, Store, storeFile } from "../src/store/store.js";
import { addSwarm, readSwarms } from "../src/swarms.js";
import { guardWrite } from "../src/vendor/secret-guard/index.js";

const CORPUS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/secrets");
const fixture = (name: string) => fs.readFileSync(path.join(CORPUS, "found", `${name}.txt`), "utf8").split("{{cut}}").join("").trim();
const PAT = fixture("github-fine-grained-pat").split("=")[1]!;
const GOOGLE = /AIza\w+/.exec(fixture("google-api-key"))![0];
const NEEDLE = "fakefixturenotareal";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "as-gc-"));

/** Every file under `dir` whose bytes hold the needle (case-insensitive). */
function holding(dir: string): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    const st = fs.lstatSync(p);
    if (st.isDirectory()) for (const n of fs.readdirSync(p)) walk(path.join(p, n));
    else if (st.isFile() && fs.readFileSync(p).toString("latin1").toLowerCase().includes(NEEDLE)) out.push(p);
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

afterEach(() => setGuardForTests(guardWrite));

// ---- 1. store ingest: every stored field passes the guard ----

for (const [field, input] of [
  ["account", { producer: "ring:claude/work", seq: 1, provider: "claude", account: `work-${GOOGLE}`, record: { event: "Stop", sessionId: "s1", at: "2026-12-05T00:00:00Z" } }],
  ["producer", { producer: `ring:${GOOGLE}`, seq: 1, provider: "claude", account: "work", record: { event: "Stop", sessionId: "s1", at: "2026-12-05T00:00:00Z" } }],
  ["sessionId", { producer: "ring:claude/work", seq: 1, provider: "claude", account: "work", record: { event: "Stop", sessionId: `s-${GOOGLE}`, at: "2026-12-05T00:00:00Z" } }],
] as const) {
  test(`store ingest: a credential in ${field} refuses the event; it reaches neither events nor sessions`, async () => {
    const dir = tmp();
    const s = await Store.open(storeFile(dir));
    try {
      assert.throws(() => s.ingest(input), IngestRejected);
      assert.equal(s.eventCount(), 0);
      assert.deepEqual(s.db.all("SELECT key FROM sessions"), []);
    } finally {
      s.close();
    }
    assert.deepEqual(holding(dir), []);
  });
}

test("store ingest: a clean identity with a credential in an allowlisted field is stored redacted", async () => {
  const dir = tmp();
  const s = await Store.open(storeFile(dir));
  try {
    assert.equal(s.ingest({ producer: "ring:claude/work", seq: 1, provider: "claude", account: "work", record: { event: "StopFailure", sessionId: "s1", error: `x ${GOOGLE}`, at: "2026-12-05T00:00:00Z" } }), true);
    assert.equal(s.eventCount(), 1);
  } finally {
    s.close();
  }
  assert.deepEqual(holding(dir), []);
});

// ---- 2. attachments: a refusal never quotes a name the guard did not check ----

test("attachments: an oversized file with a credential in its name is refused without quoting the name", () => {
  const big = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 0x61);
  assert.throws(
    () => resolveAttachment({ file: { name: `${PAT}.txt`, data: big.toString("base64") } }, { cwd: tmp(), staging: stagingDir(tmp(), "claude/work/s1") }),
    (e: unknown) => e instanceof AttachmentRefused && !e.message.toLowerCase().includes(NEEDLE) && /larger than/.test(e.message),
  );
});

test("attachments: a dropped link or folder with a credential in its name is refused without quoting the name", () => {
  const root = tmp();
  const cwd = path.join(root, "repo");
  fs.mkdirSync(cwd);
  const target = path.join(root, "real.txt");
  fs.writeFileSync(target, "x");
  const link = path.join(root, `${PAT}.txt`);
  fs.symlinkSync(target, link);
  const folder = path.join(root, `${PAT}-dir`);
  fs.mkdirSync(folder);
  const inside = path.join(cwd, `${PAT}-in`);
  fs.mkdirSync(inside);
  // A path that is gone: the file-system error names the path, so the bridge gets its code only.
  const gone = path.join(root, `${PAT}-gone.txt`);
  const goneInside = path.join(cwd, `${PAT}-gone.txt`);
  for (const p of [link, folder, inside, gone, goneInside]) {
    assert.throws(
      () => resolveAttachment({ path: p }, { cwd, staging: stagingDir(root, "claude/work/s1") }),
      (e: unknown) => e instanceof AttachmentRefused && !e.message.toLowerCase().includes(NEEDLE),
    );
  }
});

// ---- 3. switch requests: a transition that was not saved did not happen ----

const T0 = Date.parse("2026-12-05T12:00:00Z");
const cand: Candidate = { target: "claude/b", provider: "claude", fill: 10, resetsAt: null, how: ["now"] };
function approvedRequest() {
  const s = new RequestStore(tmp(), () => T0);
  const { request } = s.raise({ account: "claude/work", session: null, reason: { window: "five_hour", fill: 92, resetsAt: new Date(T0 + 3_600_000).toISOString() }, raisedBy: "ac", candidates: [cand] });
  s.decide(request.id, { kind: "approve", target: "claude/b", how: "now", by: "as-gui" });
  return { s, id: request.id };
}

test("switch requests: with the guard down a claim is not handed out and nothing executes", () => {
  const { s, id } = approvedRequest();
  setGuardForTests(null);
  assert.equal(s.claim(id), null, "a claim that cannot be saved is no claim");
  let runs = 0;
  const run: Runner = () => (runs++, { status: 0, stdout: "", stderr: "" });
  assert.deepEqual(executeApproved(s, run), []);
  assert.equal(runs, 0, "nothing moved");
  setGuardForTests(guardWrite);
  assert.equal(s.get(id)?.state, "approved");
  assert.equal(s.claim(id)?.state, "executing", "once the guard works the request is claimed once");
  assert.equal(s.claim(id), null);
});

test("switch requests: an outcome that cannot be saved is not reported as finished", () => {
  const { s, id } = approvedRequest();
  assert.ok(s.claim(id));
  setGuardForTests(null);
  assert.equal(s.finish(id, { ok: true, detail: "moved" }), null);
  setGuardForTests(guardWrite);
  assert.equal(s.get(id)?.state, "executing");
});

test("switch requests: a decision or a new request that cannot be saved is not reported as made", () => {
  const s = new RequestStore(tmp(), () => T0);
  const raised = s.raise({ account: "claude/work", session: null, reason: { window: "five_hour", fill: 92, resetsAt: null }, raisedBy: "ac", candidates: [cand] });
  setGuardForTests(null);
  assert.throws(() => s.decide(raised.request.id, { kind: "decline", by: "as-gui" }), /credential check is not working/);
  const held = s.raise({ account: "claude/other", session: null, reason: { window: "five_hour", fill: 92, resetsAt: null }, raisedBy: "ac", candidates: [cand] });
  assert.deepEqual([held.created, held.held], [false, true]);
  setGuardForTests(guardWrite);
  assert.equal(s.get(raised.request.id)?.state, "open");
  assert.equal(s.list().length, 1);
});

// ---- 4. mail add: a refused config never leaves the old mailbox with a new password ----

/** Just enough IMAP for verifyImapLogin: every command is OK. */
async function okImap(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = net.createServer((sock) => {
    let buf = "";
    sock.write("* OK ready\r\n");
    sock.on("data", (d) => {
      buf += d.toString("latin1");
      let i: number;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const [tag, cmd] = line.split(" ");
        if (/^select$/i.test(cmd ?? "")) sock.write(`* 0 EXISTS\r\n* OK [UIDVALIDITY 1] ok\r\n${tag} OK [READ-WRITE] done\r\n`);
        else if (/^logout$/i.test(cmd ?? "")) (sock.write(`* BYE\r\n${tag} OK done\r\n`), sock.end());
        else sock.write(`${tag} OK done\r\n`);
      }
    });
    sock.on("error", () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { port: (server.address() as net.AddressInfo).port, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** A `security` stand-in that keeps entries as files, first on PATH. */
function fakeKeychain(): () => void {
  const dir = tmp();
  const store = path.join(dir, "entries");
  fs.mkdirSync(store);
  const script = `#!${process.execPath}
const fs = require("fs"), path = require("path");
const a = process.argv.slice(2);
const f = path.join(${JSON.stringify(store)}, encodeURIComponent(a[a.indexOf("-s") + 1]));
if (a[0] === "find-generic-password") { if (!fs.existsSync(f)) process.exit(44); process.stdout.write(fs.readFileSync(f, "utf8") + "\\n"); }
else if (a[0] === "add-generic-password") fs.writeFileSync(f, a[a.indexOf("-w") + 1]);
else if (a[0] === "delete-generic-password") { if (!fs.existsSync(f)) process.exit(44); fs.rmSync(f); }
`;
  fs.writeFileSync(path.join(dir, "security"), script, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${before ?? ""}`;
  return () => void (process.env.PATH = before);
}

test("mail add imap: re-adding a mailbox while the guard is down keeps its old password with its old config", { skip: process.platform !== "darwin" && "the login mail is macOS-only" }, async () => {
  const restorePath = fakeKeychain();
  const srv = await okImap();
  const stdin = Object.getOwnPropertyDescriptor(process, "stdin")!;
  const exit = process.exit;
  const { log, error } = console;
  try {
    const id = `imap-gc-${process.pid}`;
    const old = { id, kind: "imap" as const, host: "127.0.0.1", port: srv.port, secure: false, user: "me@example.com", address: "me@example.com", addedAt: "2026-12-01T00:00:00.000Z" };
    writeMailConfig({ v: 3, mailboxes: [old] });
    assert.ok(vaultFor(id).set(JSON.stringify({ password: "old-pass" })));
    setGuardForTests(null);
    Object.defineProperty(process, "stdin", { configurable: true, value: Object.assign(Readable.from(["new-pass\n"]), { isTTY: false }) });
    process.exit = ((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as typeof process.exit;
    console.log = () => undefined;
    console.error = () => undefined;
    await assert.rejects(() => cmdMail("add", ["imap"], { host: "127.0.0.1", port: String(srv.port), "no-tls": true, user: "me@example.com", "password-stdin": true }), /exit 1/);
    Object.assign(console, { log, error });
    assert.deepEqual(readMailConfig().mailboxes, [old], "the config stays");
    assert.equal(vaultFor(id).get(), JSON.stringify({ password: "old-pass" }), "and so does its password");
    vaultFor(id).delete();
  } finally {
    Object.assign(console, { log, error });
    process.exit = exit;
    Object.defineProperty(process, "stdin", stdin);
    await srv.close();
    restorePath();
  }
});

// ---- 5. swarms: a swarm that was not saved does not start, and a removal that was not saved is not reported ----

test("swarm start: with the guard down nothing is saved, no member launches, and the command fails saying so", async () => {
  const file = path.join(tmp(), "swarms.json");
  let launched = 0;
  const self: Self = () => (launched++, { ok: true, out: JSON.stringify({ key: "claude/work/1" }), err: "" });
  setGuardForTests(null);
  await assert.rejects(
    async () => startSwarm({ folder: tmp(), prompt: "plan", worktree: false, members: [{ tool: "claude", model: "", effort: "" }] }, { self, resolve: () => ({ name: "work" }) as never, file }),
    /credential check is not working.*nothing was saved/,
  );
  assert.equal(launched, 0);
  assert.equal(fs.existsSync(file), false);
});

test("swarm remove: with the guard down the swarm stays and the command does not report it removed", () => {
  const s = addSwarm({ folder: tmp(), task: "plan", worktree: false, members: [] });
  setGuardForTests(null);
  const said: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void said.push(a.join(" "));
  try {
    assert.throws(() => cmdSwarm("remove", s.id, {}), /credential check is not working.*nothing was saved/);
  } finally {
    console.log = log;
  }
  assert.deepEqual(said, []);
  setGuardForTests(guardWrite);
  assert.ok(readSwarms().some((x) => x.id === s.id));
  fs.rmSync(path.join(ROOT, "swarms.json"), { force: true });
});

// ---- sweep: needs seen reports what it saved ----

test("needs seen: with the guard down the command fails instead of saying the summary is cleared", async () => {
  const { cmdNeeds } = await import("../src/commands/needs.js");
  setGuardForTests(null);
  const said: string[] = [];
  const { log, error } = console;
  const exit = process.exit;
  console.log = (...a: unknown[]) => void said.push(a.join(" "));
  console.error = (...a: unknown[]) => void said.push(a.join(" "));
  process.exit = ((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as typeof process.exit;
  try {
    assert.throws(() => cmdNeeds("seen", undefined, {}), /exit 1/);
  } finally {
    Object.assign(console, { log, error });
    process.exit = exit;
  }
  assert.ok(!said.some((l) => /cleared/.test(l)), said.join("\n"));
  assert.ok(said.some((l) => /credential check is not working.*nothing was saved/.test(l)), said.join("\n"));
});
