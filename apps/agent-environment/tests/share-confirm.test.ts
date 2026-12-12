// A `real` share confirmed in a window (roadmap 8.7): the read-only preview, the
// one-time proof the window writes and the act consumes, and every abuse case of
// environment.md § Sharing — threat model (T2, T10–T22) as a negative test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { main } from "../src/cli.js";
import { CONFIRM_ENV, confirmDir, consumeProof, MAX_LIFETIME_MS, takeConfirmToken } from "../src/share-confirm.js";
import { cli, type Clock, deps, filesBelow, fixture, START } from "./helpers.js";

const ID = "shop.main";
const ADDRESS = "192.168.1.20";
const USER = { USER: "mathias" };
/** The gateway as a colleague meets it: the shared address asks for access, loopback does not. */
const http = async (url: string) => ({ ok: true, detail: url.startsWith("http://192.168.") ? "HTTP 401" : "HTTP 200" });
const iso = (ms: number): string => new Date(ms).toISOString();
const sha = (token: string): string => createHash("sha256").update(token, "ascii").digest("hex");
const newToken = (): string => randomBytes(32).toString("hex");

interface Facts {
  operation: "share" | "share-for";
  env: string;
  dataClass: string;
  address: string;
  until: string;
  /** The run (share) or the share (share-for) the dialog showed. */
  instance: string;
}

const shareFacts = (until: string, over: Partial<Facts> = {}): Facts => ({ operation: "share", env: ID, dataClass: "real", address: ADDRESS, until, instance: iso(START), ...over });

/** What the window writes: the facts, its times and the token's digest, 0600 in a 0700 folder. */
function writeProof(home: string, facts: Facts, token: string, o: { created?: number; expires?: number; dir?: string; name?: string } = {}): string {
  const dir = o.dir ?? path.join(home, "share-confirm");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const created = o.created ?? START;
  const file = path.join(dir, `${o.name ?? facts.env}.json`);
  fs.writeFileSync(file, JSON.stringify({ schema: 1, ...facts, created, expires: o.expires ?? created + 60_000, sha256: sha(token) }), { mode: 0o600 });
  return file;
}

function homeFiles(home: string) {
  const dir = path.join(home, "environments", ID);
  return {
    state: () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")),
    overlay: () => JSON.parse(fs.readFileSync(path.join(dir, "compose.overlay.json"), "utf8")),
    credential: path.join(dir, "env", "share.htpasswd"),
  };
}

const bound = (overlay: any): string[] => (overlay.services["ae-gateway"].ports ?? []).map((p: any) => `${p.host_ip}:${p.target}`);

/** The window's act: absolute facts, the flag, the token in its one variable. */
function windowShare(until: string, address = ADDRESS): string[] {
  return ["share", ID, "--for", until, "--interface", address, "--from-window", "--json"];
}

const asPerson = (token?: string, extra: Record<string, string> = {}) => ({ tty: true, env: { ...USER, ...(token ? { [CONFIRM_ENV]: token } : {}), ...extra } });

/** A terminal confirmation that must never be asked on the window path. */
function noPrompt(): { asked: () => boolean; confirm: (q: string) => Promise<string> } {
  let asked = false;
  return { asked: () => asked, confirm: async () => ((asked = true), ID) };
}

/** The share is still off the network: loopback only, no credential, no rebind asked of the engine. */
function assertNotShared(f: ReturnType<typeof fixture>, rebindsBefore: number): void {
  const h = homeFiles(f.home);
  assert.equal(h.state().bind.shared, false);
  assert.equal(h.state().share ?? null, null);
  assert.equal(fs.existsSync(h.credential), false, "no credential file");
  assert.deepEqual(bound(h.overlay()), ["127.0.0.1:80"], "the gateway stays on 127.0.0.1");
  assert.equal(f.engine.count((a) => a.includes("--force-recreate")), rebindsBefore, "the engine was never asked to rebind");
}

const THIRTY = iso(START + 30 * 60_000);

test("8.7 preview: read-only for any caller, the resolved address and the absolute deadline after the 30m real cap", async (t) => {
  const f = fixture(t); // no declared class: real
  assert.equal((await cli(f, ["up"])).code, 0);
  const before = filesBelow(f.home).map((p) => `${p} ${fs.statSync(p).mtimeMs}`).sort();
  const p = await cli(f, ["share", ID, "--preview", "--json"], { env: { CLAUDECODE: "1" } });
  assert.equal(p.code, 0, p.stderr);
  const j = p.json();
  assert.deepEqual(
    { id: j.id, operation: j.operation, dataClass: j.dataClass, dataClassDeclared: j.dataClassDeclared, address: j.address, interface: j.interface, url: j.url, until: j.until, capped: j.capped, current: j.current },
    { id: ID, operation: "share", dataClass: "real", dataClassDeclared: false, address: ADDRESS, interface: "en0", url: "http://192.168.1.20:47100/", until: THIRTY, capped: false, current: null },
  );
  assert.deepEqual(j.confirm, { dir: path.join(f.home, "share-confirm"), env: CONFIRM_ENV, maxAgeMs: 60_000 });
  assert.ok(path.isAbsolute(j.confirm.dir));
  assert.deepEqual(filesBelow(f.home).map((x) => `${x} ${fs.statSync(x).mtimeMs}`).sort(), before, "the preview wrote nothing in the home");
  assert.equal(fs.existsSync(j.confirm.dir), false);
  assert.equal(f.engine.count((a) => a.includes("--force-recreate")), 0);

  // The interface name is resolved to the address the act binds; the human text names the same facts.
  const named = await cli(f, ["share", ID, "--preview", "--interface", "en0"], { env: { CLAUDECODE: "1" } });
  assert.equal(named.code, 0, named.stderr);
  assert.match(named.stdout, /192\.168\.1\.20/);
  assert.match(named.stdout, new RegExp(THIRTY.replace(/\./g, "\\.")));
  assert.match(named.stdout, /real/);
  assert.match(named.stdout, /the run started 2026-12-12T09:00:00\.000Z/);
});

test("8.7 preview: the lifetime's deadline caps it; a lapsed environment is refused without a sweep", async (t) => {
  const f = fixture(t);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up", "--for", "1h"], { clock })).code, 0);
  const j = (await cli(f, ["share", ID, "--preview", "--for", "2h", "--json"], { clock })).json();
  assert.equal(j.until, iso(START + 3_600_000));
  assert.equal(j.capped, true);
  clock.t += 61 * 60_000;
  const lapsed = await cli(f, ["share", ID, "--preview", "--json"], { clock });
  assert.equal(lapsed.code, 2);
  assert.doesNotMatch(lapsed.stderr, /sweep:/, "a preview never sweeps");
  assert.notEqual(homeFiles(f.home).state().state, "stopped");
  assert.match((await cli(f, ["status"], { clock })).stderr, /sweep:/, "a plain command would have");
});

test("8.7 preview of a lengthening: only while shared; the share's address, the new deadline and the current one", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  const notShared = await cli(f, ["lifetime", ID, "--share-for", "1h", "--preview", "--json"]);
  assert.equal(notShared.code, 2);
  assert.equal((await cli(f, ["share", ID], { ...asPerson(), http, confirm: async () => ID })).code, 0);
  const p = await cli(f, ["lifetime", ID, "--share-for", "1h", "--preview", "--json"], { env: { CLAUDECODE: "1" } });
  assert.equal(p.code, 0, p.stderr);
  const j = p.json();
  assert.deepEqual([j.operation, j.address, j.until, j.current, j.capped, j.dataClass], ["share-for", ADDRESS, iso(START + 3_600_000), THIRTY, false, "real"]);
  assert.equal(j.confirm.env, CONFIRM_ENV);
  assert.equal((await cli(f, ["lifetime", ID, "--share-for", "1h", "--keep", "1d", "--preview"])).code, 2, "a preview names one change");
  assert.equal(homeFiles(f.home).state().share.until, THIRTY, "the preview changed nothing");
});

test("8.7 window act: a valid proof shares without a terminal prompt, a fresh credential, until the given time; the proof is gone", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  const token = newToken();
  const file = writeProof(f.home, shareFacts(THIRTY), token);
  const p = noPrompt();
  const r = await cli(f, windowShare(THIRTY), { ...asPerson(token), http, confirm: p.confirm });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(p.asked(), false, "never the terminal prompt on the window path");
  assert.equal(r.json().until, THIRTY);
  assert.equal(r.json().address, ADDRESS);
  assert.match(r.json().password, /^[A-Za-z0-9_-]{24}$/);
  const h = homeFiles(f.home);
  assert.equal(fs.existsSync(h.credential), true);
  assert.deepEqual(bound(h.overlay()), ["127.0.0.1:80", "192.168.1.20:81"]);
  assert.equal(fs.existsSync(file), false, "consumed");
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [], "nothing claimed is left behind");

  // T12: the same token again — the proof was used once.
  const replay = await cli(f, windowShare(THIRTY), { ...asPerson(token), http, confirm: p.confirm });
  assert.equal(replay.code, 2);
  assert.equal(replay.json().error.needs, "confirmation");
  assert.equal(h.state().share.until, THIRTY);
});

test("8.7 T10: an agent caller with a valid proof and token is refused before the proof is read", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  for (const o of [{ tty: true, extra: { CLAUDECODE: "1" } }, { tty: true, ancestry: { agent: "codex" } }, { tty: false }]) {
    const token = newToken();
    const file = writeProof(f.home, shareFacts(THIRTY), token);
    const before = fs.readFileSync(file, "utf8");
    const r = await cli(f, windowShare(THIRTY), { ...asPerson(token, (o as { extra?: Record<string, string> }).extra), tty: o.tty, ...("ancestry" in o ? { ancestry: o.ancestry } : {}), http, confirm: noPrompt().confirm });
    assert.equal(r.code, 2, r.stderr);
    assert.equal(r.json().error.needs, "person");
    assert.equal(fs.readFileSync(file, "utf8"), before, "the proof was not read away");
    assertNotShared(f, 0);
    fs.rmSync(file);
  }
});

test("8.7 T11: --from-window without a token, without a proof, or with a wrong token is refused; a wrong token leaves the file", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  const token = newToken();

  const noToken = await cli(f, windowShare(THIRTY), { ...asPerson(), http, confirm: noPrompt().confirm });
  assert.equal(noToken.code, 2);
  assert.equal(noToken.json().error.needs, "confirmation");

  const noFile = await cli(f, windowShare(THIRTY), { ...asPerson(token), http });
  assert.equal(noFile.code, 2);
  assert.equal(noFile.json().error.needs, "confirmation");

  const file = writeProof(f.home, shareFacts(THIRTY), token);
  const wrong = await cli(f, windowShare(THIRTY), { ...asPerson(newToken()), http });
  assert.equal(wrong.code, 2);
  assert.equal(wrong.json().error.needs, "confirmation");
  assert.equal(fs.existsSync(file), true, "whoever lacks the token cannot burn the person's confirmation");
  assertNotShared(f, 0);

  // No flag replaces the proof, and the act carries absolute facts.
  assert.equal((await cli(f, ["share", ID, "--for", "30m", "--interface", ADDRESS, "--from-window"], { ...asPerson(token), http })).code, 2, "a duration would be recomputed");
  assert.equal((await cli(f, ["share", ID, "--for", THIRTY, "--from-window"], { ...asPerson(token), http })).code, 2, "the resolved address is part of the act");
  assert.equal((await cli(f, ["share", ID, "--for", THIRTY, "--interface", ADDRESS, "--from-window", "--preview"], { ...asPerson(token), http })).code, 2);
  assertNotShared(f, 0);
});

test("8.7 T13: an expired proof (61 s old, or living longer than 60 s) is refused", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  for (const times of [{ created: START - 61_000, expires: START - 1_000 }, { created: START - 1_000, expires: START - 1_000 + MAX_LIFETIME_MS + 1 }, { created: START + 10_000, expires: START + 20_000 }]) {
    const token = newToken();
    writeProof(f.home, shareFacts(THIRTY), token, times);
    const r = await cli(f, windowShare(THIRTY), { ...asPerson(token), http });
    assert.equal(r.code, 2, JSON.stringify(times));
    assert.equal(r.json().error.needs, "confirmation");
  }
  assertNotShared(f, 0);
});

test("8.7 T14: a symlinked confirmation folder, or a proof that is a symlink, is refused", { skip: process.platform === "win32" }, async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  const token = newToken();
  const elsewhere = path.join(f.root, "elsewhere");
  writeProof(f.home, shareFacts(THIRTY), token, { dir: elsewhere });
  fs.symlinkSync(elsewhere, path.join(f.home, "share-confirm"));
  const linkedDir = await cli(f, windowShare(THIRTY), { ...asPerson(token), http });
  assert.equal(linkedDir.code, 2);
  assert.match(linkedDir.stderr, /not a plain folder/);
  fs.rmSync(path.join(f.home, "share-confirm"));

  fs.mkdirSync(path.join(f.home, "share-confirm"), { mode: 0o700 });
  fs.symlinkSync(path.join(elsewhere, `${ID}.json`), path.join(f.home, "share-confirm", `${ID}.json`));
  const linkedFile = await cli(f, windowShare(THIRTY), { ...asPerson(token), http });
  assert.equal(linkedFile.code, 2);
  assert.equal(linkedFile.json().error.needs, "confirmation");
  assertNotShared(f, 0);
});

test("8.7 T12: a proof binds the operation, the environment, the data class, the address and the deadline", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  for (const over of [{ operation: "share-for" as const }, { env: "shop.other" }, { dataClass: "synthetic" }, { address: "192.168.1.21" }, { until: iso(START + 31 * 60_000) }]) {
    const token = newToken();
    writeProof(f.home, shareFacts(THIRTY, over), token, { name: ID });
    const r = await cli(f, windowShare(THIRTY), { ...asPerson(token), http });
    assert.equal(r.code, 2, JSON.stringify(over));
    assert.equal(r.json().error.needs, "confirmation");
    assert.match(r.stderr, /does not match/);
  }
  assertNotShared(f, 0);
});

test("8.7: facts changed between the preview and the act (lifetime cut, address moved) are refused under the lock", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  const preview = (await cli(f, ["share", ID, "--preview", "--json"])).json();
  const token = newToken();
  writeProof(f.home, shareFacts(preview.until, { address: preview.address }), token);
  // An agent shortens the lifetime: the share would now end at the lifetime's deadline.
  assert.equal((await cli(f, ["lifetime", ID, "--for", "10m"], { env: { CLAUDECODE: "1" } })).code, 0);
  const cut = await cli(f, windowShare(preview.until), { ...asPerson(token), http });
  assert.equal(cut.code, 2);
  assert.equal(cut.json().error.needs, "confirmation");
  assertNotShared(f, 0);

  const t2 = newToken();
  const until = iso(START + 5 * 60_000);
  writeProof(f.home, shareFacts(until), t2);
  const moved = await cli(f, windowShare(until), { ...asPerson(t2), http, interfaces: () => ({ en0: [{ address: "192.168.1.77", family: "IPv4", internal: false }] }) });
  assert.equal(moved.code, 2);
  assert.equal(moved.json().error.needs, "confirmation");
  assertNotShared(f, 0);
});

test("8.7 lengthening from the window: a valid proof keeps the credential and moves the deadline; a refusal changes nothing", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  assert.equal((await cli(f, ["share", ID], { ...asPerson(), http, confirm: async () => ID })).code, 0);
  const h = homeFiles(f.home);
  const credential = fs.readFileSync(h.credential, "utf8");
  const longer = iso(START + 3_600_000);
  const lengthen = ["lifetime", ID, "--share-for", longer, "--from-window", "--json"];
  const unchanged = (): void => {
    assert.equal(h.state().share.until, THIRTY, "the deadline stays");
    assert.equal(h.state().bind.shared, true);
    assert.equal(fs.readFileSync(h.credential, "utf8"), credential, "the credential stays");
    assert.deepEqual(bound(h.overlay()), ["127.0.0.1:80", "192.168.1.20:81"], "the binding stays");
  };

  // Below an agent, with a valid proof: refused before it is read.
  const agentToken = newToken();
  const agentFile = writeProof(f.home, shareFacts(longer, { operation: "share-for" }), agentToken);
  const agent = await cli(f, lengthen, { ...asPerson(agentToken, { CLAUDECODE: "1" }) });
  assert.equal(agent.code, 2);
  assert.equal(agent.json().error.needs, "person");
  assert.equal(fs.existsSync(agentFile), true);
  unchanged();
  fs.rmSync(agentFile);

  // No token; a share proof for a lengthening; a wrong deadline; a wrong address.
  assert.equal((await cli(f, lengthen, asPerson())).code, 2);
  for (const over of [{ operation: "share" as const }, { until: iso(START + 2 * 3_600_000) }, { address: "192.168.1.21" }, { dataClass: "synthetic" }]) {
    const token = newToken();
    writeProof(f.home, shareFacts(longer, { operation: "share-for", ...over }), token);
    const r = await cli(f, lengthen, asPerson(token));
    assert.equal(r.code, 2, JSON.stringify(over));
    assert.equal(r.json().error.needs, "confirmation");
    unchanged();
  }

  // Only --share-for, as an absolute time, goes with --from-window.
  const token = newToken();
  writeProof(f.home, shareFacts(longer, { operation: "share-for" }), token);
  assert.equal((await cli(f, ["lifetime", ID, "--share-for", "1h", "--from-window"], asPerson(token))).code, 2);
  assert.equal((await cli(f, ["lifetime", ID, "--share-for", longer, "--keep", "1d", "--from-window"], asPerson(token))).code, 2);
  unchanged();

  const ok = await cli(f, lengthen, asPerson(token));
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(h.state().share.until, longer);
  assert.equal(fs.readFileSync(h.credential, "utf8"), credential, "a lengthening keeps the share's credential");
  assert.deepEqual(bound(h.overlay()), ["127.0.0.1:80", "192.168.1.20:81"]);
  assert.equal(fs.existsSync(path.join(f.home, "share-confirm", `${ID}.json`)), false);
});

test("8.7: a lengthening proof cannot open a share, and --from-window on an unshared environment is refused", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  const token = newToken();
  writeProof(f.home, shareFacts(THIRTY, { operation: "share-for" }), token);
  const r = await cli(f, ["lifetime", ID, "--share-for", THIRTY, "--from-window", "--json"], asPerson(token));
  assert.equal(r.code, 2);
  assertNotShared(f, 0);
  assert.equal(homeFiles(f.home).state().clocks.share.source === "flag", false, "nothing was written");
});

test("8.7: the token is read once and deleted from the environment at the start of every command", async (t) => {
  const env: Record<string, string | undefined> = { [CONFIRM_ENV]: "abc", OTHER: "1" };
  assert.equal(takeConfirmToken(env), "abc");
  assert.deepEqual(env, { OTHER: "1" });
  assert.equal(takeConfirmToken(env), undefined);

  const f = fixture(t);
  for (const argv of [["status", "--json"], ["whoami"], ["help"], ["nope"]]) {
    const runEnv: Record<string, string> = { EVENT4U_ENVIRONMENT_HOME: f.home, HOME: f.root, [CONFIRM_ENV]: newToken() };
    process.env[CONFIRM_ENV] = "from-the-process";
    await main(argv, { env: runEnv, tty: false, out: () => {}, err: () => {} }, deps(f, { env: runEnv }));
    assert.equal(CONFIRM_ENV in runEnv, false, argv.join(" "));
    assert.equal(process.env[CONFIRM_ENV], undefined, `${argv.join(" ")}: nothing this process starts inherits it`);
  }
});

test("8.7 consumeProof: the folder is <home>/share-confirm; a swept folder keeps fresh proofs", (t) => {
  const f = fixture(t);
  assert.equal(confirmDir({ EVENT4U_ENVIRONMENT_HOME: f.home }), path.join(f.home, "share-confirm"));
  const token = newToken();
  const keep = writeProof(f.home, shareFacts(THIRTY, { env: "shop.other" }), newToken());
  const stale = writeProof(f.home, shareFacts(THIRTY, { env: "shop.old" }), newToken(), { created: START - 120_000, expires: START - 60_000 });
  writeProof(f.home, shareFacts(THIRTY), token);
  const dir = path.join(f.home, "share-confirm");
  assert.deepEqual(consumeProof(shareFacts(THIRTY), token, { dir, now: START }), { ok: true });
  assert.equal(fs.existsSync(keep), true);
  assert.equal(fs.existsSync(stale), false, "an expired proof is swept after the check");
  assert.deepEqual(consumeProof(shareFacts(THIRTY), "not-hex", { dir, now: START }).hasOwnProperty("refused"), true);
});

// Review round (environment.md § Sharing — threat model T15–T21).

test("8.7 T15: a refused --from-window call (an agent, or no token) runs no sweep, so nothing elsewhere changes", async (t) => {
  const f = fixture(t);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up"], { clock })).code, 0);
  assert.equal((await cli(f, ["share", ID, "--for", "5m"], { ...asPerson(), http, confirm: async () => ID, clock })).code, 0);
  const h = homeFiles(f.home);
  clock.t += 6 * 60_000; // the share's deadline has passed: a sweep would take it back
  const longer = iso(clock.t + 3_600_000);
  const stillShared = (): void => {
    assert.equal(h.state().bind.shared, true, "no sweep took the share back");
    assert.notEqual(h.state().share ?? null, null);
    assert.equal(fs.existsSync(h.credential), true, "no sweep deleted the credential");
  };

  const token = newToken();
  writeProof(f.home, shareFacts(longer, { operation: "share-for" }), token);
  const agent = await cli(f, ["lifetime", ID, "--share-for", longer, "--from-window", "--json"], { ...asPerson(token, { CLAUDECODE: "1" }), clock });
  assert.equal(agent.code, 2);
  assert.equal(agent.json().error.needs, "person");
  assert.doesNotMatch(agent.stderr, /sweep:/);
  stillShared();

  const agentShare = await cli(f, windowShare(longer), { ...asPerson(token, { CLAUDECODE: "1" }), clock, http });
  assert.equal(agentShare.code, 2);
  assert.equal(agentShare.json().error.needs, "person");
  assert.doesNotMatch(agentShare.stderr, /sweep:/);
  stillShared();

  for (const argv of [["lifetime", ID, "--share-for", longer, "--from-window", "--json"], windowShare(longer)]) {
    const noToken = await cli(f, argv, { ...asPerson(), clock, http });
    assert.equal(noToken.code, 2, argv.join(" "));
    assert.equal(noToken.json().error.needs, "confirmation");
    assert.doesNotMatch(noToken.stderr, /sweep:/);
    stillShared();
  }
  assert.match((await cli(f, ["status"], { clock })).stderr, /sweep:/, "a plain command would have swept");
});

test("8.7 T16: a window share needs 60 s left when the proof is consumed", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  const soon = iso(START + 30_000);
  const token = newToken();
  writeProof(f.home, shareFacts(soon), token);
  const r = await cli(f, windowShare(soon), { ...asPerson(token), http });
  assert.equal(r.code, 2, r.stderr);
  assert.equal(r.json().error.needs, "confirmation");
  assertNotShared(f, 0);
});

test("8.7 T16: a deadline that passed while the gateway was rebound takes the share back to loopback", async (t) => {
  const f = fixture(t);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up"], { clock })).code, 0);
  const token = newToken();
  writeProof(f.home, shareFacts(THIRTY), token);
  // Compose took longer than the share was meant to last.
  const slow = async (url: string) => ((clock.t = Date.parse(THIRTY) + 1_000), http(url));
  const r = await cli(f, windowShare(THIRTY), { ...asPerson(token), http: slow, clock });
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /taken back to 127\.0\.0\.1/);
  const h = homeFiles(f.home);
  assert.equal(h.state().bind.shared, false);
  assert.equal(h.state().share ?? null, null);
  assert.equal(fs.existsSync(h.credential), false, "the credential is dropped");
  assert.deepEqual(bound(h.overlay()), ["127.0.0.1:80"]);
});

test("8.7 T17: --from-window never binds every interface", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  for (const all of ["0.0.0.0", "::"]) {
    const token = newToken();
    writeProof(f.home, shareFacts(THIRTY, { address: all }), token);
    const r = await cli(f, windowShare(THIRTY, all), { ...asPerson(token), http });
    assert.equal(r.code, 2, `${all}: ${r.stderr}`);
    assertNotShared(f, 0);
    fs.rmSync(path.join(f.home, "share-confirm", `${ID}.json`), { force: true });
  }
});

test("8.7 T18: a proof names the run it was shown for; a replaced run refuses an old dialog", async (t) => {
  const f = fixture(t);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up"], { clock })).code, 0);
  const first = (await cli(f, ["share", ID, "--preview", "--json"], { clock })).json();
  assert.equal(first.instance, iso(START));
  assert.equal((await cli(f, ["stop", ID], { clock })).code, 0);
  clock.t += 2 * 60_000;
  assert.equal((await cli(f, ["up"], { clock })).code, 0);
  const second = (await cli(f, ["share", ID, "--preview", "--json"], { clock })).json();
  assert.equal(second.instance, iso(clock.t));
  const until = iso(clock.t + 20 * 60_000);

  const old = newToken();
  writeProof(f.home, shareFacts(until, { instance: first.instance }), old, { created: clock.t });
  const r = await cli(f, windowShare(until), { ...asPerson(old), http, clock });
  assert.equal(r.code, 2, r.stderr);
  assert.equal(r.json().error.needs, "confirmation");
  assertNotShared(f, 0);

  const fresh = newToken();
  writeProof(f.home, shareFacts(until, { instance: second.instance }), fresh, { created: clock.t });
  assert.equal((await cli(f, windowShare(until), { ...asPerson(fresh), http, clock })).code, 0);
});

test("8.7 T18: a lengthening names the share it was shown for; a share made again under the same id refuses an old dialog", async (t) => {
  const f = fixture(t);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up"], { clock })).code, 0);
  assert.equal((await cli(f, ["share", ID], { ...asPerson(), http, confirm: async () => ID, clock })).code, 0);
  const shown = (await cli(f, ["lifetime", ID, "--share-for", "1h", "--preview", "--json"], { clock })).json();
  assert.equal(shown.instance, iso(START), "the running share's since");
  const longer = shown.until;
  // The person unshares and shares again at a terminal while the dialog is open, then clicks the old dialog.
  assert.equal((await cli(f, ["unshare", ID], { ...asPerson(), clock })).code, 0);
  clock.t += 60_000;
  assert.equal((await cli(f, ["share", ID], { ...asPerson(), http, confirm: async () => ID, clock })).code, 0);
  const until = homeFiles(f.home).state().share.until;
  const token = newToken();
  writeProof(f.home, shareFacts(longer, { operation: "share-for", instance: shown.instance }), token, { created: clock.t });
  const r = await cli(f, ["lifetime", ID, "--share-for", longer, "--from-window", "--json"], { ...asPerson(token), clock });
  assert.equal(r.code, 2, r.stderr);
  assert.equal(r.json().error.needs, "confirmation");
  assert.equal(homeFiles(f.home).state().share.until, until, "the new share keeps its deadline");

  const fresh = newToken();
  writeProof(f.home, shareFacts(longer, { operation: "share-for", instance: iso(clock.t) }), fresh, { created: clock.t });
  assert.equal((await cli(f, ["lifetime", ID, "--share-for", longer, "--from-window", "--json"], { ...asPerson(fresh), clock })).code, 0, "the new share's own dialog holds");
});

test("8.7 T19: a confirmation folder open to the group or others is refused", { skip: process.platform === "win32" }, async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  const token = newToken();
  writeProof(f.home, shareFacts(THIRTY), token);
  fs.chmodSync(path.join(f.home, "share-confirm"), 0o755);
  const r = await cli(f, windowShare(THIRTY), { ...asPerson(token), http });
  assert.equal(r.code, 2, r.stderr);
  assert.equal(r.json().error.needs, "confirmation");
  assert.match(r.stderr, /not private/);
  assertNotShared(f, 0);
});

test("8.7 T20: a FIFO at the proof's path is refused at once, never waited on", { skip: process.platform === "win32" }, (t) => {
  const f = fixture(t);
  const dir = path.join(f.home, "share-confirm");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const fifo = path.join(dir, `${ID}.json`);
  const made = spawnSync("mkfifo", [fifo]);
  if (made.status !== 0) return t.skip("mkfifo is not available");
  // In a child with a timeout: a blocking open would hang this process for good.
  const code = `const m = await import(process.env.MOD); console.log(JSON.stringify(m.consumeProof(JSON.parse(process.env.FACTS), process.env.TOKEN, { dir: process.env.DIR, now: Number(process.env.NOW) })));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    env: { PATH: process.env.PATH ?? "", MOD: pathToFileURL(fileURLToPath(new URL("../src/share-confirm.js", import.meta.url))).href, FACTS: JSON.stringify(shareFacts(THIRTY)), TOKEN: newToken(), DIR: dir, NOW: String(START) },
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(r.status, 0, `the check returned (signal ${r.signal}): ${r.stderr}`);
  assert.equal("refused" in JSON.parse(r.stdout), true);
});

test("8.7 T21: the proof's expiry is judged at the moment it is consumed", async (t) => {
  const f = fixture(t);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up"], { clock })).code, 0);
  const token = newToken();
  writeProof(f.home, shareFacts(THIRTY), token);
  // Reading the facts under the lock stalls past the proof's 60 s.
  const interfaces = () => ((clock.t = START + 61_000), { en0: [{ address: ADDRESS, family: "IPv4" as const, internal: false }] });
  const r = await cli(f, windowShare(THIRTY), { ...asPerson(token), http, clock, interfaces });
  assert.equal(r.code, 2, r.stderr);
  assert.equal(r.json().error.needs, "confirmation");
  assert.match(r.stderr, /expired/);
  assertNotShared(f, 0);
});

test("8.7 T22: a window's absolute deadline is never kept as the share's setting", async (t) => {
  const f = fixture(t);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up"], { clock })).code, 0);
  const h = homeFiles(f.home);
  const setting = (): unknown => ({ value: h.state().clocks.share.value, source: h.state().clocks.share.source });
  const before = setting();
  const token = newToken();
  writeProof(f.home, shareFacts(THIRTY), token);
  assert.equal((await cli(f, windowShare(THIRTY), { ...asPerson(token), http, clock })).code, 0);
  assert.equal(h.state().clocks.share.deadline, THIRTY);
  assert.deepEqual(setting(), before, "share: the setting stays");
  const longer = iso(START + 50 * 60_000);
  const t2 = newToken();
  writeProof(f.home, shareFacts(longer, { operation: "share-for" }), t2);
  assert.equal((await cli(f, ["lifetime", ID, "--share-for", longer, "--from-window"], { ...asPerson(t2), clock })).code, 0);
  assert.equal(h.state().share.until, longer);
  assert.deepEqual(setting(), before, "share-for: the setting stays");
  assert.equal((await cli(f, ["unshare", ID], { ...asPerson(), clock })).code, 0);

  clock.t = Date.parse(longer) + 60_000;
  const plain = await cli(f, ["share", ID], { ...asPerson(), http, confirm: async () => ID, clock });
  assert.equal(plain.code, 0, plain.stderr);
});
