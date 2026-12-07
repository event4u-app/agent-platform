import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { EXECUTING_STALE_MS, RequestStore, type RaiseInput } from "../src/link/requests.js";

const T0 = Date.parse("2026-11-05T12:00:00Z");
const MIN = 60_000;

function store(now: { t: number }, dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-req-"))) {
  return { dir, s: new RequestStore(dir, () => now.t) };
}

function raise(over: Partial<RaiseInput> = {}): RaiseInput {
  return {
    account: "claude/work",
    session: "claude/work/sess-1",
    reason: { window: "five_hour", fill: 91, resetsAt: new Date(T0 + 90 * MIN).toISOString() },
    raisedBy: "as-daemon",
    candidates: [{ target: "claude/home", provider: "claude", fill: 20, resetsAt: null, how: ["after-turn", "now"] }],
    ...over,
  };
}

test("raising twice for the same account, session, window and reset returns one request", () => {
  const now = { t: T0 };
  const { s } = store(now);
  const a = s.raise(raise());
  const b = s.raise(raise({ raisedBy: "ac" }));
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(a.request.id, b.request.id);
  assert.equal(b.request.raisedBy, "as-daemon", "the first raiser is kept");
  assert.equal(s.list().length, 1);
});

test("a new reset cycle is a new request", () => {
  const now = { t: T0 };
  const { s } = store(now);
  const a = s.raise(raise());
  const b = s.raise(raise({ reason: { window: "five_hour", fill: 91, resetsAt: new Date(T0 + 400 * MIN).toISOString() } }));
  assert.notEqual(a.request.id, b.request.id);
});

test("the first decision wins; a later one from the other tool is not applied", () => {
  const now = { t: T0 };
  const { dir, s } = store(now);
  const { request } = s.raise(raise());
  // Two independent readers of the same directory — the GUI and agent-config.
  const gui = new RequestStore(dir, () => now.t);
  const ac = new RequestStore(dir, () => now.t);
  const first = gui.decide(request.id, { kind: "approve", target: "claude/home", how: "after-turn", by: "as-gui" });
  const second = ac.decide(request.id, { kind: "decline", by: "ac:claude" });
  assert.equal(first.applied, true);
  assert.equal(second.applied, false);
  assert.equal(second.request.state, "approved");
  assert.equal(second.request.decision?.by, "as-gui");
  assert.equal(s.get(request.id)?.state, "approved");
  assert.ok(second.request.rev > request.rev);
});

test("approving needs a target that is one of the candidates", () => {
  const now = { t: T0 };
  const { s } = store(now);
  const { request } = s.raise(raise());
  assert.throws(() => s.decide(request.id, { kind: "approve", target: "claude/nobody", how: "now", by: "as-cli" }), /not a candidate/);
  assert.throws(() => s.decide(request.id, { kind: "approve", target: "claude/home", how: "handoff", by: "as-cli" }), /not offered/);
  assert.equal(s.get(request.id)?.state, "open");
});

test("decline and snooze close the request for this cycle", () => {
  const now = { t: T0 };
  const { s } = store(now);
  const a = s.raise(raise({ account: "claude/a", session: null }));
  const b = s.raise(raise({ account: "claude/b", session: null }));
  assert.equal(s.decide(a.request.id, { kind: "decline", by: "ac:claude" }).request.state, "declined");
  assert.equal(s.decide(b.request.id, { kind: "snooze", by: "as-gui" }).request.state, "snoozed");
  // Raising again in the same cycle returns the closed request, it does not reopen it.
  assert.equal(s.raise(raise({ account: "claude/a", session: null })).request.state, "declined");
});

test("an open request past its reset expires and can no longer be decided", () => {
  const now = { t: T0 };
  const { s } = store(now);
  const { request } = s.raise(raise());
  now.t = T0 + 91 * MIN;
  assert.equal(s.get(request.id)?.state, "expired");
  const r = s.decide(request.id, { kind: "approve", target: "claude/home", how: "now", by: "as-gui" });
  assert.equal(r.applied, false);
  assert.equal(r.request.state, "expired");
});

test("claim moves an approved request to executing exactly once", () => {
  const now = { t: T0 };
  const { dir, s } = store(now);
  const { request } = s.raise(raise());
  assert.equal(s.claim(request.id), null, "an open request cannot be claimed");
  s.decide(request.id, { kind: "approve", target: "claude/home", how: "now", by: "as-gui" });
  const first = s.claim(request.id);
  const second = new RequestStore(dir, () => now.t).claim(request.id);
  assert.equal(first?.state, "executing");
  assert.equal(second, null);
  const done = s.finish(request.id, { ok: true, detail: "moved", newSession: "claude/home/sess-1" });
  assert.equal(done?.state, "done");
  assert.equal(done?.outcome?.newSession, "claude/home/sess-1");
  assert.equal(s.finish(request.id, { ok: false, detail: "again" }), null, "a finished request is not finished twice");
});

test("a corrupt request file is skipped, not fatal", () => {
  const now = { t: T0 };
  const { dir, s } = store(now);
  s.raise(raise());
  fs.writeFileSync(path.join(dir, "garbage.json"), "{not json");
  assert.equal(s.list().length, 1);
});

test("finished requests older than seven days are pruned; open ones are kept", () => {
  const now = { t: T0 };
  const { s } = store(now);
  const a = s.raise(raise({ account: "claude/a", session: null }));
  s.raise(raise({ account: "claude/b", session: null, reason: { window: "seven_day", fill: 92, resetsAt: new Date(T0 + 30 * 24 * 60 * MIN).toISOString() } }));
  s.decide(a.request.id, { kind: "decline", by: "as-cli" });
  now.t = T0 + 8 * 24 * 60 * MIN;
  assert.equal(s.prune(), 1);
  assert.deepEqual(s.list().map((r) => r.account), ["claude/b"]);
});

test("request files are private to the user", { skip: process.platform === "win32" }, () => {
  const now = { t: T0 };
  const { dir, s } = store(now);
  const { request } = s.raise(raise());
  assert.equal(fs.statSync(path.join(dir, `${request.id}.json`)).mode & 0o777, 0o600);
});

test("a decision the deciding tool already carried out lands as done in one write, so nothing runs it again", () => {
  const now = { t: T0 };
  const { dir, s } = store(now);
  const { request } = s.raise(raise());
  // The app moved the session itself, to an account it picked (not necessarily a candidate).
  const r = s.decide(request.id, { kind: "approve", target: "claude/other", how: "now", by: "as-gui" }, "rebound in the app");
  assert.equal(r.applied, true);
  assert.equal(r.request.state, "done");
  assert.equal(r.request.outcome?.detail, "rebound in the app");
  assert.equal(new RequestStore(dir, () => now.t).claim(request.id), null);
});

test("a limit request keeps the id it had before kinds existed; old files without a kind read as limit", async () => {
  const { createHash } = await import("node:crypto");
  const { requestId, requestKind } = await import("../src/link/requests.js");
  const legacy = createHash("sha256").update(["claude/work", "claude/work/sess-1", "five_hour", "x"].join("\0")).digest("hex").slice(0, 16);
  assert.equal(requestId("claude/work", "claude/work/sess-1", "five_hour", "x"), legacy);
  assert.equal(requestId("claude/work", "claude/work/sess-1", "five_hour", "x", "limit"), legacy);
  const now = { t: T0 };
  const { dir, s } = store(now);
  const { request } = s.raise(raise());
  const old = JSON.parse(fs.readFileSync(path.join(dir, `${request.id}.json`), "utf8"));
  delete old.reason.kind;
  fs.writeFileSync(path.join(dir, `${request.id}.json`), JSON.stringify(old));
  const read = s.get(request.id);
  assert.ok(read);
  assert.equal(requestKind(read), "limit");
});

test("a pace request and a limit request on the same window are two requests", () => {
  const now = { t: T0 };
  const { s } = store(now);
  const resetsAt = new Date(T0 + 90 * MIN).toISOString();
  const pace = s.raise(raise({ reason: { kind: "pace", window: "seven_day", fill: 60, resetsAt, etaFull: 6, burnPerHour: 6 } }));
  const limit = s.raise(raise({ reason: { window: "seven_day", fill: 91, resetsAt } }));
  assert.equal(pace.created && limit.created, true);
  assert.notEqual(pace.request.id, limit.request.id);
});

test("a reset that jitters across a second or minute boundary names the same request; an hour apart stays two", () => {
  for (const kind of [undefined, "pace"] as const) {
    const now = { t: Date.parse("2026-11-07T12:00:00Z") };
    const { s } = store(now);
    const at = (resetsAt: string) => raise({ reason: { ...(kind ? { kind, etaFull: 6, burnPerHour: 6 } : {}), window: "seven_day", fill: 91, resetsAt } });
    const a = s.raise(at("2026-11-07T17:59:59.892533+00:00"));
    const b = s.raise(at("2026-11-07T18:00:00.373531+00:00"));
    const c = s.raise(at("2026-11-07T18:00:00.901Z"));
    assert.equal(a.created, true);
    assert.deepEqual([b.created, c.created], [false, false], `${kind ?? "limit"}: jitter is one cycle`);
    assert.equal(b.request.reason.resetsAt, "2026-11-07T17:59:59.892533+00:00", "the stored reset stays as observed");
    assert.equal(s.raise(at("2026-11-07T19:00:00Z")).created, true, `${kind ?? "limit"}: an hour later is a new cycle`);
  }
});

test("a declined pace request stays closed when the next poll sees the reset a second later", () => {
  const now = { t: Date.parse("2026-11-07T12:00:00Z") };
  const { s } = store(now);
  const pace = (resetsAt: string) => raise({ reason: { kind: "pace", window: "seven_day", fill: 60, resetsAt, etaFull: 6, burnPerHour: 6 } });
  const first = s.raise(pace("2026-11-07T17:59:59.892Z"));
  s.decide(first.request.id, { kind: "decline", by: "as-gui" });
  const again = s.raise(pace("2026-11-07T18:00:00.373Z"));
  assert.equal(again.created, false);
  assert.equal(again.request.state, "declined");
});

/** A request as an older build stored it: the same cycle under an id hashed from the raw reset. */
function legacy(dir: string, id: string, resetsAt: string, raisedAt: string, state: "open" | "declined" = "open") {
  const r = {
    v: 1, id, rev: 1, ...raise({ reason: { window: "seven_day", fill: 91, resetsAt } }),
    raisedAt, expiresAt: "2026-11-07T18:00:00.000Z", state,
    ...(state === "declined" ? { decision: { kind: "decline", by: "as-gui", at: raisedAt } } : {}),
  };
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(r));
}

test("duplicates already on disk: the oldest open one stays, the rest expire and are written back", () => {
  const now = { t: Date.parse("2026-11-07T12:00:00Z") };
  const { dir, s } = store(now);
  legacy(dir, "cd65cd4f4dd9ad14", "2026-11-07T18:00:00.373531+00:00", "2026-11-07T10:05:00.000Z");
  legacy(dir, "2f85b9b821e796c4", "2026-11-07T17:59:59.892533+00:00", "2026-11-07T10:00:00.000Z");
  const open = s.list().filter((r) => r.state === "open");
  assert.deepEqual(open.map((r) => r.id), ["2f85b9b821e796c4"]);
  const other = JSON.parse(fs.readFileSync(path.join(dir, "cd65cd4f4dd9ad14.json"), "utf8"));
  assert.equal(other.state, "expired");
  assert.equal(other.rev, 2);
});

test("a raise finds the cycle's request under its old id instead of opening another", () => {
  const now = { t: Date.parse("2026-11-07T12:00:00Z") };
  const { dir, s } = store(now);
  legacy(dir, "2f85b9b821e796c4", "2026-11-07T17:59:59.892533+00:00", "2026-11-07T10:00:00.000Z");
  const r = s.raise(raise({ reason: { window: "seven_day", fill: 92, resetsAt: "2026-11-07T18:00:00.373531+00:00" } }));
  assert.equal(r.created, false);
  assert.equal(r.request.id, "2f85b9b821e796c4");
  assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith(".json")).length, 1);
});

test("a cycle declined under its old id stays declined; the next poll opens nothing", () => {
  const now = { t: Date.parse("2026-11-07T12:00:00Z") };
  const { dir, s } = store(now);
  legacy(dir, "2f85b9b821e796c4", "2026-11-07T17:59:59.892533+00:00", "2026-11-07T10:00:00.000Z", "declined");
  const r = s.raise(raise({ reason: { window: "seven_day", fill: 92, resetsAt: "2026-11-07T18:00:00.1Z" } }));
  assert.equal(r.created, false);
  assert.equal(r.request.state, "declined");
  assert.equal(s.list().filter((x) => x.state === "open").length, 0);
});

test("claimDecided: the deciding tool records its approval and claims the move in one write, only while open", () => {
  const now = { t: T0 };
  const { dir, s } = store(now);
  const { request } = s.raise(raise());
  // The app moves to an account it picked, which need not be a candidate.
  const c = s.claimDecided(request.id, { kind: "approve", target: "claude/other", how: "now", by: "as-gui" });
  assert.equal(c.applied, true);
  assert.equal(c.request.state, "executing");
  assert.equal(c.request.decision?.by, "as-gui");
  assert.equal(c.request.decision?.target, "claude/other");
  assert.equal(c.request.claimedAt, new Date(T0).toISOString());
  // agent-config answering afterwards changes nothing; the daemon cannot claim it.
  const other = new RequestStore(dir, () => now.t);
  assert.equal(other.decide(request.id, { kind: "decline", by: "ac:claude" }).applied, false);
  assert.equal(other.claim(request.id), null);
  const done = s.finish(request.id, { ok: true, detail: "rebound in the app" });
  assert.equal(done?.state, "done");
  assert.equal(done?.outcome?.detail, "rebound in the app");
});

test("claimDecided on a request agent-config already approved is not applied and returns that approval", () => {
  const now = { t: T0 };
  const { dir, s } = store(now);
  const { request } = s.raise(raise());
  new RequestStore(dir, () => now.t).decide(request.id, { kind: "approve", target: "claude/home", how: "after-turn", by: "ac:claude" });
  const c = s.claimDecided(request.id, { kind: "approve", target: "claude/home", how: "now", by: "as-gui" });
  assert.equal(c.applied, false);
  assert.equal(c.request.state, "approved");
  assert.equal(c.request.decision?.by, "ac:claude");
});

test("finish with a claimer closes only a move that claimer claimed through claimDecided", () => {
  const now = { t: T0 };
  const { s } = store(now);
  const a = s.raise(raise({ account: "claude/a", session: null }));
  const b = s.raise(raise({ account: "claude/b", session: null }));
  s.claimDecided(a.request.id, { kind: "approve", target: "claude/home", how: "now", by: "as-gui" });
  assert.equal(s.get(a.request.id)?.claimedBy, "as-gui");
  assert.equal(s.finish(a.request.id, { ok: true, detail: "x", by: "as-cli" }), null, "another claimer");
  assert.equal(s.get(a.request.id)?.state, "executing");
  assert.equal(s.finish(a.request.id, { ok: true, detail: "moved", by: "as-gui" })?.state, "done");
  // The daemon's own claim after an approval: nobody else may report its outcome.
  s.decide(b.request.id, { kind: "approve", target: "claude/home", how: "now", by: "ac:claude" });
  s.claim(b.request.id);
  assert.equal(s.get(b.request.id)?.claimedBy, undefined);
  assert.equal(s.finish(b.request.id, { ok: true, detail: "x", by: "ac:claude" }), null, "a daemon claim");
  assert.equal(s.finish(b.request.id, { ok: false, detail: "the daemon's own report" })?.state, "failed", "the daemon still finishes it");
});

test("finish is refused (null) unless the request is executing", () => {
  const now = { t: T0 };
  const { s } = store(now);
  const { request } = s.raise(raise());
  assert.equal(s.finish(request.id, { ok: true, detail: "x" }), null, "open");
  s.decide(request.id, { kind: "approve", target: "claude/home", how: "now", by: "as-gui" });
  assert.equal(s.finish(request.id, { ok: true, detail: "x" }), null, "approved");
  assert.equal(s.get(request.id)?.state, "approved");
});

test("an executing request whose claim is older than the bound settles to failed when read, so a crash never leaves it stuck", () => {
  const now = { t: T0 };
  const { dir, s } = store(now);
  const a = s.raise(raise({ account: "claude/a", session: null }));
  const b = s.raise(raise({ account: "claude/b", session: null }));
  s.claimDecided(a.request.id, { kind: "approve", target: "claude/home", how: "now", by: "as-gui" });
  s.decide(b.request.id, { kind: "approve", target: "claude/home", how: "now", by: "ac:claude" });
  s.claim(b.request.id); // the daemon's claim, never finished
  now.t = T0 + EXECUTING_STALE_MS - 1;
  assert.equal(s.get(a.request.id)?.state, "executing", "still within the bound");
  now.t = T0 + EXECUTING_STALE_MS + 1;
  assert.equal(s.peek(a.request.id)?.state, "failed", "a pure read settles in the answer");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, `${a.request.id}.json`), "utf8")).state, "executing", "…and writes nothing");
  for (const r of s.list()) {
    assert.equal(r.state, "failed");
    assert.match(r.outcome?.detail ?? "", /did not report back/);
    assert.equal(r.outcome?.ok, false);
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, `${a.request.id}.json`), "utf8")).state, "failed", "written back");
  assert.equal(s.finish(a.request.id, { ok: true, detail: "late" }), null, "a late report does not reopen it");
  now.t = T0 + 8 * 24 * 60 * MIN;
  assert.equal(s.prune(), 2, "a settled request is pruned like any finished one");
});

test("an executing request written before claims were stamped is timed from its decision", () => {
  const now = { t: T0 };
  const { dir, s } = store(now);
  const { request } = s.raise(raise());
  s.decide(request.id, { kind: "approve", target: "claude/home", how: "now", by: "as-gui" });
  const f = path.join(dir, `${request.id}.json`);
  const old = JSON.parse(fs.readFileSync(f, "utf8"));
  fs.writeFileSync(f, JSON.stringify({ ...old, state: "executing" }));
  now.t = T0 + EXECUTING_STALE_MS + 1;
  assert.equal(s.get(request.id)?.state, "failed");
});
