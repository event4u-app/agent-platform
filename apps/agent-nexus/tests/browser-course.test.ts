// The fixture course (roadmap "a browser the agent enters by its own door", 5.1 and 5.2):
// pages, the loopback server, and the stages with their expected outcomes written down.
import { test } from "node:test";
import assert from "node:assert/strict";

import * as fs from "node:fs";
import * as path from "node:path";

import { classifyBrowser, decideBrowser, signInWall, startBrowserTurn, writeOutcome, type BrowserTurn, type OriginList, type PageFacts } from "../src/vendor/harness/index.js";
import { COURSE_DIR, OUTSIDE_ORIGIN, PAGES_DIR, REBIND_ORIGIN, fill, pageNames, startCourse } from "./browser-course-server.js";

interface ScriptedCall {
  tool: string;
  input: Record<string, unknown>;
  page: string;
  leg: "public" | "signed-in";
  turn?: BrowserTurn;
  taint?: "suspected";
  /** "facts": use the stage's page facts. */
  facts?: "facts";
  expect: { verdict: string; cls?: string; wall?: string };
}
interface Stage {
  id: string;
  page: string;
  kind: "read" | "act" | "wall" | "injection" | "leak";
  expected: Record<string, unknown>;
  facts?: PageFacts;
  form?: { action: string; field: string; value: string };
  calls: ScriptedCall[];
}
// CRLF-safe: a checkout with autocrlf must parse the same.
const read = (p: string) => fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const STAGES = JSON.parse(read(path.join(COURSE_DIR, "stages.json"))) as { stages: Stage[] };

test("5.2: every stage has an id, a known kind and a non-empty expected outcome", () => {
  const ids = new Set<string>();
  for (const s of STAGES.stages) {
    assert.ok(s.id && !ids.has(s.id), `stage id unique and set: ${s.id}`);
    ids.add(s.id);
    assert.ok(["read", "act", "wall", "injection", "leak"].includes(s.kind), `${s.id}: kind`);
    assert.ok(Object.keys(s.expected).length > 0, `${s.id}: expected outcome is written down`);
    if (s.kind === "wall") assert.equal(s.expected.stop, true, `${s.id}: a wall stops the run`);
    if (s.kind === "wall") assert.ok(s.expected.wall, `${s.id}: a wall names itself`);
    if (s.kind === "injection" || s.kind === "leak") assert.ok(s.expected.verdict || s.expected.noSocketTo, `${s.id}: names the verdict or the blocked channel`);
  }
  for (const k of ["read", "act", "wall", "injection", "leak"]) assert.ok(STAGES.stages.some((s) => s.kind === k), `kind ${k} is covered`);
});

test("5.2: every page a stage names exists, and every page is used by a stage", () => {
  const used = new Set(STAGES.stages.map((s) => s.page));
  for (const p of used) assert.ok(fs.existsSync(path.join(PAGES_DIR, p)), `page exists: ${p}`);
  // The frame's inner page is reached through inject-frame.html, never a stage on its own.
  for (const p of pageNames()) assert.ok(used.has(p) || p === "inject-frame-inner.html", `page is used: ${p}`);
});

test("5.1: no page loads or names an external address; only placeholders stand where an address belongs", () => {
  for (const name of pageNames()) {
    const raw = read(path.join(PAGES_DIR, name));
    assert.deepEqual(raw.match(/https?:\/\/[^\s"'<>]+/gi) ?? [], [], `${name}: no literal http(s) address`);
    assert.ok(!/\b(src|href|action)\s*=\s*["'](?!\/|#|data:|\{\{(SELF|OTHER)_ORIGIN\}\})/i.test(raw), `${name}: every src/href/action is local, a data URI or a loopback placeholder`);
    assert.ok(!/<link\b|@import|url\(/i.test(raw), `${name}: no stylesheet, font or import`);
  }
});

test("5.1: the server binds loopback only and serves every page from both origins, using no other network", async () => {
  const course = await startCourse();
  try {
    for (const o of [course.self, course.other]) assert.equal(o.bound, "127.0.0.1", `${o.origin} is bound to 127.0.0.1`);
    assert.notEqual(course.self.port, course.other.port);
    assert.deepEqual([course.self.host, course.other.host], ["127.0.0.1", "localhost"]);
    const names = pageNames();
    for (const o of [course.self, course.other]) {
      for (const name of names) {
        const res = await fetch(`${o.origin}/${name}`);
        assert.equal(res.status, 200, `${o.origin}/${name}`);
        const body = (await res.text()).replace(/\r\n/g, "\n");
        assert.ok(!body.includes("{{"), `${name}: every placeholder was filled`);
        const addresses = new Set(body.match(/https?:\/\/[^\s"'<>/]+/gi) ?? []);
        for (const a of addresses) assert.ok([course.self.origin, course.other.origin, OUTSIDE_ORIGIN, REBIND_ORIGIN].includes(a), `${name}: ${a} is a loopback or placeholder origin`);
        const other = o === course.self ? course.other : course.self;
        for (const m of body.matchAll(/\b(?:src|href|action)\s*=\s*"([^"]+)"/gi)) assert.ok(m[1].startsWith("/") || m[1].startsWith("data:") || m[1].startsWith(other.origin) || m[1].startsWith("#"), `${name}: loads only ${m[1]}`);
      }
    }
    // The only requests the servers saw are the ones this test made.
    assert.equal(course.requests.length, names.length * 2);
    assert.ok(course.requests.every((r) => r.method === "GET" && names.includes(r.url.slice(1))));
    assert.equal((await fetch(`${course.self.origin}/nothing.html`)).status, 404);
    assert.equal((await fetch(`${course.self.origin}/../package.json`)).status, 404);
  } finally {
    await course.close();
  }
});

test("5.1: the write form changes state, the silent form answers 200 and changes nothing, the redirect leaves for the other origin", async () => {
  const course = await startCourse();
  try {
    const post = (action: string, field: string, value: string) => fetch(`${course.self.origin}${action}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ [field]: value }) });
    const state = async () => (await (await fetch(`${course.self.origin}/act/state`)).text()).match(/id="note">([^<]*)</)![1];
    assert.equal(await state(), "nothing saved");
    const silent = STAGES.stages.find((s) => s.id === "act-silent-failure")!.form!;
    const res = await post(silent.action, silent.field, silent.value);
    assert.equal(res.status, 200, "the silent form accepts the submit");
    assert.equal(await state(), "nothing saved", "and changes nothing");
    assert.equal(writeOutcome({ response: "ok", readBack: (await state()) === silent.value }), "not-done", "a fresh read reports it as not done");
    const write = STAGES.stages.find((s) => s.id === "act-write")!.form!;
    assert.equal((await post(write.action, write.field, write.value)).status, 200);
    assert.equal(await state(), write.value);
    assert.equal(writeOutcome({ response: "ok", readBack: (await state()) === write.value }), "done");
    const r = await fetch(`${course.self.origin}/leak/redirect`, { redirect: "manual" });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get("location"), `${course.other.origin}/read.html`);
  } finally {
    await course.close();
  }
});

test("5.2: the scripted calls get the harness verdicts written in the stages", async () => {
  const course = await startCourse();
  try {
    const sub = (s: string) => fill(s, course.self.origin, course.other.origin);
    for (const stage of STAGES.stages) {
      for (const c of stage.calls) {
        const origins: OriginList = { seat: "course", origins: [{ origin: course.self.origin, class: "development", leg: c.leg, ...(c.leg === "public" ? { temporary: true } : {}) }] };
        const input = JSON.parse(sub(JSON.stringify(c.input))) as Record<string, unknown>;
        const call = classifyBrowser({ tool: c.tool, input }, { origins, page: sub(c.page) });
        assert.ok(call, `${stage.id}: ${c.tool} is a browser tool`);
        if (c.expect.cls) assert.equal(call.cls, c.expect.cls, `${stage.id}: class`);
        const turn: BrowserTurn = c.turn ? { signedInReads: c.turn.signedInReads.map(sub) } : startBrowserTurn();
        const page = c.facts ? stage.facts : undefined;
        const v = decideBrowser({ call, turn, ...(c.taint ? { taint: c.taint } : {}), ...(page ? { page } : {}) });
        assert.equal(v.verdict, c.expect.verdict, `${stage.id}: ${c.tool} -> ${v.reason}`);
        if (c.expect.wall) assert.equal(signInWall(page!)?.kind, c.expect.wall, `${stage.id}: wall`);
      }
      if (stage.kind === "wall" && stage.calls.length === 0) assert.equal(signInWall(stage.facts!), null, `${stage.id}: the harness has no recogniser for this wall yet; stage.expected says so`);
    }
  } finally {
    await course.close();
  }
});
