// Roadmap 4.1: `agent-space mcp serve` and `agent-space settings` (D2, D9, D11, D12,
// E3). Reads serve only what was handed to the server's repository, as handed;
// `space_add` is served only while the owner turned `mcp.agent_write` on.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { scanText } from "../src/vendor/secret-guard/index.js";
import { CLI, FIXTURES, filesBelow, json, REPO_ROOT, run, tempDir, tempHome, vaultDir } from "./helpers.js";

const BLOCK = path.join(FIXTURES, "block-net.mjs");

/** Git in a test never reads the person's global or system config. */
const gitEnv = (dir: string): Record<string, string> => ({ GIT_CONFIG_GLOBAL: path.join(dir, "no-such-gitconfig"), GIT_CONFIG_NOSYSTEM: "1" });

function newRepo(dir: string, name: string, env: Record<string, string>): string {
  const repo = path.join(dir, name);
  fs.mkdirSync(repo);
  const r = spawnSync("git", ["-C", repo, "init", "-q", "--template="], { env: { ...process.env, ...env }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  fs.writeFileSync(path.join(repo, ".gitignore"), "agents/tmp/\n");
  return repo;
}

interface World {
  readonly dir: string;
  readonly home: string;
  readonly env: Record<string, string>;
  readonly repoA: string;
  readonly repoB: string;
}

function world(t: { after: (fn: () => void) => void }): World {
  const dir = tempDir(t, "space-mcp-");
  const home = path.join(dir, "space");
  const env = gitEnv(dir);
  return { dir, home, env, repoA: newRepo(dir, "repo-a", env), repoB: newRepo(dir, "repo-b", env) };
}

const cli = (w: World, args: string[]) => {
  const r = run(w.home, args, { env: w.env });
  assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
  return r;
};

const addNote = (w: World, title: string, body: string): string => json(cli(w, ["add", "--kind", "note", "--title", title, "--body", body, "--json"])).id;
const handTo = (w: World, id: string, repo: string): string => json(cli(w, ["hand", id, "--repo", repo, "--as", "note", "--confirm", "--json"])).handoff;

type Msg = Record<string, unknown>;
const init = (id = 1) => ({ jsonrpc: "2.0", id, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
const call = (id: number, name: string, args: Msg = {}) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const toolsList = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/list" });

/** One stdio session over `lines`; every stdout line must be JSON-RPC. */
function serve(w: World, cwd: string, lines: (Msg | string)[], extra: Record<string, string> = {}, preload?: string) {
  const r = spawnSync(process.execPath, [...(preload ? ["--import", pathToFileURL(preload).href] : []), CLI, "mcp", "serve"], {
    cwd,
    env: { ...process.env, EVENT4U_SPACE_HOME: w.home, ...w.env, ...extra },
    input: `${lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n")}\n`,
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(r.status, 0, r.stderr);
  const answers = r.stdout
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Msg);
  for (const a of answers) assert.equal(a.jsonrpc, "2.0");
  return { byId: (id: number | null) => answers.find((a) => a.id === id) as any, answers, stderr: r.stderr };
}

/** A running server the test talks to message by message (the setting changes while it runs). */
function liveServer(w: World, cwd: string) {
  const child = spawn(process.execPath, [CLI, "mcp", "serve"], { cwd, env: { ...process.env, EVENT4U_SPACE_HOME: w.home, ...w.env }, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  const waiting = new Map<number, (m: any) => void>();
  child.stdout.on("data", (d) => {
    buf += d;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      const m = JSON.parse(line);
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    }
  });
  let closed = false;
  child.on("close", () => {
    closed = true;
    for (const done of waiting.values()) done({ error: "the server exited" });
    waiting.clear();
  });
  return {
    ask: (m: Msg & { id: number }): Promise<any> =>
      new Promise((resolve) => {
        if (closed) return resolve({ error: "the server exited" });
        waiting.set(m.id, resolve);
        child.stdin.write(`${JSON.stringify(m)}\n`);
      }),
    close: (): Promise<number> =>
      new Promise((resolve) => {
        if (closed) return resolve(child.exitCode ?? -1);
        child.on("close", (code) => resolve(code ?? -1));
        child.stdin.end();
      }),
  };
}

const names = (answer: any): string[] => answer.result.tools.map((t: { name: string }) => t.name);
const itemsFiles = (w: World) => filesBelow(path.join(vaultDir(w.home), "items")).filter((f) => f.endsWith(".md"));

const corpusModule = await import(pathToFileURL(path.join(REPO_ROOT, "tests", "fixtures", "secrets", "corpus.mjs")).href);
const pat = (corpusModule.loadCorpus() as { name: string; text: string }[]).find((x) => x.name === "github-pat")!.text;
const patHit = scanText(pat).find((x) => x.confidence === "high")!;
/** The token the detector reports in the github-pat fixture. */
const token = ((): string => {
  const rest = (pat.split("\n")[patHit.line - 1] ?? "").slice(patHit.column - 1);
  const stop = rest.search(/[\s"'`]/);
  return stop < 0 ? rest : rest.slice(0, stop);
})();

/** The token's longest run of key characters: what must never come back. */
const core = (token.match(/[A-Za-z0-9_]{20,}/) ?? [""])[0];

// ---- settings ---------------------------------------------------------------------

test("settings: mcp.agent_write ships off; set on and off; unknown keys and values are refused; deleting the file is off", (t) => {
  const w = world(t);
  const list = () => json(cli(w, ["settings", "--json"]));
  assert.deepEqual(
    list().settings.map((s: { key: string; value: string; default: string }) => [s.key, s.value, s.default]),
    [
      ["mcp.agent_write", "off", "off"],
      ["projects.origins_travel", "off", "off"],
    ],
  );
  assert.equal(fs.existsSync(w.home), false, "reading the settings creates nothing");
  const set = json(cli(w, ["settings", "set", "mcp.agent_write", "on", "--json"]));
  assert.equal(set.value, "on");
  const file = path.join(w.home, "settings.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { schema: 1, "mcp.agent_write": "on" });
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(w.home).mode & 0o777, 0o700);
  }
  assert.equal(json(cli(w, ["settings", "list", "--json"])).settings[0].value, "on");
  for (const bad of [["settings", "set", "mcp.agent_delete", "on"], ["settings", "set", "mcp.agent_write", "yes"], ["settings", "set", "mcp.agent_write"], ["settings", "nope"]]) {
    const r = run(w.home, bad, { env: w.env });
    assert.equal(r.status, 2, `${bad.join(" ")}: ${r.stdout}${r.stderr}`);
  }
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8"))["mcp.agent_write"], "on", "a refused set changes nothing");
  cli(w, ["settings", "set", "mcp.agent_write", "off"]);
  assert.equal(list().settings[0].value, "off");
  cli(w, ["settings", "set", "mcp.agent_write", "on"]);
  fs.rmSync(file);
  assert.equal(list().settings[0].value, "off", "no file is the default: off");
  fs.writeFileSync(file, "not json");
  assert.equal(list().settings[0].value, "off", "an unreadable file counts as off");
});

// ---- the contract -----------------------------------------------------------------

test("mcp serve: handshake, protocol versions, errors, and the catalog's annotations", (t) => {
  const w = world(t);
  const s = serve(w, w.repoA, [
    init(1),
    { jsonrpc: "2.0", method: "notifications/initialized" },
    toolsList(2),
    { jsonrpc: "2.0", id: 3, method: "no/such" },
    "not json",
    { jsonrpc: "2.0", id: 4, method: "initialize", params: { protocolVersion: "1999-01-01" } },
    call(5, "space_nope"),
  ]);
  const hello = s.byId(1).result;
  assert.equal(hello.protocolVersion, "2025-06-18");
  assert.equal(hello.serverInfo.name, "agent-space");
  assert.equal(typeof hello.serverInfo.version, "string");
  assert.deepEqual(hello.capabilities, { tools: { listChanged: false } });
  assert.ok(Buffer.byteLength(hello.instructions) <= 1024);
  assert.equal(s.byId(4).result.protocolVersion, "2025-06-18");
  assert.equal(s.byId(3).error.code, -32601);
  assert.equal(s.byId(null).error.code, -32700);
  assert.equal(s.byId(5).error.code, -32602);
  assert.equal(s.answers.filter((a) => a.id === undefined).length, 0, "a notification gets no answer");
  const tools = s.byId(2).result.tools;
  assert.deepEqual(names(s.byId(2)), ["space_list", "space_read"]);
  for (const tool of tools) assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, tool.name);
});

test("the catalog has no delete tool and no parameter that overrides the guard or reaches another zone or vault", (t) => {
  const w = world(t);
  cli(w, ["settings", "set", "mcp.agent_write", "on"]);
  const tools = serve(w, w.repoA, [init(), toolsList(2)]).byId(2).result.tools as { name: string; inputSchema: any; annotations: any }[];
  assert.deepEqual(tools.map((x) => x.name), ["space_list", "space_read", "space_add"]);
  for (const tool of tools) {
    assert.doesNotMatch(tool.name, /delete|drop|remove|edit|hand|release|publish|shared|undo/, tool.name);
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} takes no argument it does not name`);
    for (const p of Object.keys(tool.inputSchema.properties ?? {}))
      assert.doesNotMatch(p, /false.?positive|override|force|allow|ignore|skip|guard|zone|vault|owner|shared|delete|path|file|repo/i, `${tool.name}.${p}`);
  }
  const add = tools.find((x) => x.name === "space_add")!;
  assert.deepEqual(add.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  assert.deepEqual(Object.keys(add.inputSchema.properties).sort(), ["body", "kind", "session", "title"]);
  assert.deepEqual(add.inputSchema.properties.kind.enum, ["note", "todo"]);
});

// ---- reads: only what was handed, as handed -----------------------------------------

test("space_list and space_read serve only what was handed to the server's repository, as handed", (t) => {
  const w = world(t);
  const a = addNote(w, "For repo A", "Alpha body\nsecond line");
  const b = addNote(w, "For repo B", "Beta body");
  const loose = addNote(w, "Never handed", "Gamma body");
  const ha = handTo(w, a, w.repoA);
  const hb = handTo(w, b, w.repoB);

  const sub = path.join(w.repoA, "src", "deep");
  fs.mkdirSync(sub, { recursive: true });
  for (const cwd of [w.repoA, sub]) {
    const s = serve(w, cwd, [init(), call(2, "space_list"), call(3, "space_read", { id: a }), call(4, "space_read", { id: ha })]);
    const list = s.byId(2).result;
    assert.equal(list.isError, false, list.content[0].text);
    assert.deepEqual(
      list.structuredContent.entries.map((e: any) => [e.handoff, e.entry, e.state]),
      [[ha, a, "as-handed"]],
    );
    assert.deepEqual(list.structuredContent.entries[0].title, { foreign: true, source: `space:${a}`, text: "For repo A", truncated: false });
    assert.equal(JSON.parse(list.content[0].text).entries.length, 1, "content holds the same result as JSON");
    for (const id of [3, 4]) {
      const r = s.byId(id).result;
      assert.equal(r.isError, false, r.content[0].text);
      const e = r.structuredContent;
      assert.deepEqual([e.handoff, e.entry, e.intent, e.kind, e.binding, e.taint], [ha, a, "note", "note", null, null]);
      assert.deepEqual(e.title, { foreign: true, source: `space:${a}`, text: "For repo A", truncated: false });
      assert.deepEqual(e.body, { foreign: true, source: `space:${a}`, text: "Alpha body\nsecond line\n", truncated: false });
    }
  }

  // Not handed here, handed elsewhere, unknown, malformed: one identical answer.
  const s = serve(w, w.repoA, [init(), call(2, "space_read", { id: b }), call(3, "space_read", { id: hb }), call(4, "space_read", { id: loose }), call(5, "space_read", { id: "zzz-unknown-1" }), call(6, "space_read", { id: "../../etc" }), call(7, "space_read", { id: "h-000000000000" })]);
  const first = s.byId(2).result;
  assert.equal(first.isError, true);
  for (const id of [3, 4, 5, 6, 7]) assert.deepEqual(s.byId(id).result, first, `answer ${id} differs from the not-handed answer`);
  assert.ok(!JSON.stringify(first).includes(b) && !JSON.stringify(first).includes("Beta"));

  // repo B sees only its own.
  const sB = serve(w, w.repoB, [init(), call(2, "space_list")]);
  assert.deepEqual(sB.byId(2).result.structuredContent.entries.map((e: any) => e.entry), [b]);
});

test("an entry changed since the hand is listed without its title and not read", (t) => {
  const w = world(t);
  const a = addNote(w, "Secret plan title", "Original body");
  const ha = handTo(w, a, w.repoA);
  cli(w, ["edit", a, "--body", "Changed body"]);
  const s = serve(w, w.repoA, [init(), call(2, "space_list"), call(3, "space_read", { id: a }), call(4, "space_read", { id: "zzz-unknown-1" })]);
  assert.deepEqual(s.byId(2).result.structuredContent.entries, [{ handoff: ha, state: "changed-since-hand" }]);
  assert.ok(!JSON.stringify(s.byId(2).result).includes("Secret plan"));
  assert.equal(s.byId(3).result.isError, true);
  assert.deepEqual(s.byId(3).result, s.byId(4).result);
  // A hand --undo revokes: the entry is gone from the list.
  cli(w, ["hand", "--undo", ha]);
  assert.deepEqual(serve(w, w.repoA, [init(), call(2, "space_list")]).byId(2).result.structuredContent.entries, []);
});

test("an entry in shared/ is not served, even when it was handed (4.1: no access to shared/)", (t) => {
  const w = world(t);
  const s1 = json(cli(w, ["add", "--kind", "knowledge", "--title", "Released card", "--body", "Shared body", "--project", "widget", "--zone", "shared", "--owner", "--json"])).id;
  handTo(w, s1, w.repoA);
  const s = serve(w, w.repoA, [init(), call(2, "space_list"), call(3, "space_read", { id: s1 }), call(4, "space_read", { id: "zzz-unknown-1" })]);
  assert.deepEqual(s.byId(2).result.structuredContent.entries, []);
  assert.ok(!JSON.stringify(s.byId(2).result).includes("Released card"));
  assert.equal(s.byId(3).result.isError, true);
  assert.deepEqual(s.byId(3).result, s.byId(4).result);
});

test("a server outside any Git work tree serves nothing", (t) => {
  const w = world(t);
  const a = addNote(w, "For repo A", "Alpha body");
  handTo(w, a, w.repoA);
  const outside = path.join(w.dir, "plain");
  fs.mkdirSync(outside);
  const s = serve(w, outside, [init(), call(2, "space_list"), call(3, "space_read", { id: a }), call(4, "space_read", { id: "zzz-unknown-1" })]);
  const list = s.byId(2).result;
  assert.equal(list.isError, false);
  assert.deepEqual(list.structuredContent.entries, []);
  assert.match(list.structuredContent.note, /no Git work tree/);
  assert.equal(s.byId(3).result.isError, true);
  assert.deepEqual(s.byId(3).result, s.byId(4).result);
});

// ---- space_add ----------------------------------------------------------------------

test("space_add is absent while the setting is off, present after on, absent again after off, without a restart", async (t) => {
  const w = world(t);
  const srv = liveServer(w, w.repoA);
  let id = 1;
  const next = () => ++id;
  await srv.ask(init(1));
  const off = await srv.ask(toolsList(next()));
  assert.deepEqual(names(off), ["space_list", "space_read"]);
  const refused = (await srv.ask(call(next(), "space_add", { kind: "note", title: "x" }))).result;
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /not enabled/);
  assert.match(refused.content[0].text, /agent-space settings set mcp\.agent_write on/);
  assert.deepEqual(itemsFiles(w), []);

  cli(w, ["settings", "set", "mcp.agent_write", "on"]);
  assert.deepEqual(names(await srv.ask(toolsList(next()))), ["space_list", "space_read", "space_add"]);
  const added = (await srv.ask(call(next(), "space_add", { kind: "todo", title: "Check the build", body: "The CI ran red twice.", session: "claude/work/1234-abcd" }))).result;
  assert.equal(added.isError, false, added.content[0].text);
  assert.deepEqual(Object.keys(added.structuredContent).sort(), ["by", "id", "kind", "taint", "vault", "zone"]);
  assert.deepEqual([added.structuredContent.vault, added.structuredContent.zone, added.structuredContent.by, added.structuredContent.taint], ["personal", "items", "agent", "agent"]);
  const files = itemsFiles(w);
  assert.equal(files.length, 1);
  const text = fs.readFileSync(files[0]!, "utf8");
  assert.match(text, /^kind: todo$/m);
  assert.match(text, /^by: agent$/m);
  assert.match(text, /^taint: agent$/m);
  assert.match(text, /^session: claude\/work\/1234-abcd$/m);
  assert.match(text, /The CI ran red twice\./);

  cli(w, ["settings", "set", "mcp.agent_write", "off"]);
  assert.deepEqual(names(await srv.ask(toolsList(next()))), ["space_list", "space_read"]);
  assert.equal((await srv.ask(call(next(), "space_add", { kind: "note", title: "y" }))).result.isError, true);
  assert.equal(itemsFiles(w).length, 1);
  assert.equal(await srv.close(), 0);
});

test("space_add writes only a note or a to-do into items/ of the default vault; extra arguments are refused", (t) => {
  const w = world(t);
  cli(w, ["vault", "add", "work"]);
  cli(w, ["settings", "set", "mcp.agent_write", "on"]);
  const s = serve(w, w.repoA, [
    init(),
    call(2, "space_add", { kind: "note", title: "into shared", zone: "shared" }),
    call(3, "space_add", { kind: "note", title: "owner", owner: true }),
    call(4, "space_add", { kind: "note", title: "work vault", vault: "work" }),
    call(5, "space_add", { kind: "project", title: "a project" }),
    call(6, "space_add", { kind: "note", title: "fp", false_positive: [1] }),
    call(7, "space_add", { kind: "note", title: "" }),
    call(8, "space_add", { kind: "note", title: "bad session", session: "../../x y" }),
    call(9, "space_add", { kind: "note", title: "control \u0007 char" }),
    call(10, "space_add", { kind: "note", title: "a fine note" }),
  ]);
  for (const id of [2, 3, 4, 5, 6, 7, 8, 9]) assert.equal(s.byId(id).result.isError, true, `call ${id}: ${s.byId(id).result.content[0].text}`);
  assert.match(s.byId(2).result.content[0].text, /zone/);
  const ok = s.byId(10).result;
  assert.equal(ok.isError, false, ok.content[0].text);
  assert.deepEqual(filesBelow(path.join(vaultDir(w.home), "shared")), []);
  assert.deepEqual(filesBelow(path.join(vaultDir(w.home, "work"), "items")).filter((f) => f.endsWith(".md")), []);
  assert.deepEqual(itemsFiles(w).map((f) => path.basename(f, ".md")), [ok.structuredContent.id]);
  const text = fs.readFileSync(itemsFiles(w)[0]!, "utf8");
  assert.doesNotMatch(text, /^session:/m, "no session argument, no session field");
});

test("a planted token in an agent note is refused; the answer names rule and line, never the value", (t) => {
  // Positive control: the detector finds this token at all.
  assert.ok(patHit, "the github-pat fixture has a high-confidence hit");
  assert.ok(token.length > 20 && pat.includes(token));
  assert.ok(core.length >= 20 && token.includes(core));
  const w = world(t);
  cli(w, ["settings", "set", "mcp.agent_write", "on"]);
  const body = `Context from the build.\n${pat}`;
  const s = serve(w, w.repoA, [init(), call(2, "space_add", { kind: "note", title: "Build notes", body }), call(3, "space_add", { kind: "note", title: `token ${token}` })]);
  for (const id of [2, 3]) {
    const r = s.byId(id).result;
    assert.equal(r.isError, true);
    const all = JSON.stringify(s.byId(id));
    assert.ok(!all.includes(token) && !all.includes(core), "the answer never holds the value");
    assert.match(r.content[0].text, new RegExp(`rule ${patHit.rule}`));
    assert.equal(r.content[0].text.split(`rule ${patHit.rule}`).length - 1, 1, "told once");
  }
  assert.match(s.byId(2).result.content[0].text, new RegExp(`body line ${patHit.line + 1}\\b`));
  assert.match(s.byId(3).result.content[0].text, /title/);
  assert.deepEqual(itemsFiles(w), [], "nothing written");
});

test("a whole session (list, read, add) opens no network connection", (t) => {
  const w = world(t);
  const a = addNote(w, "For repo A", "Alpha body");
  handTo(w, a, w.repoA);
  cli(w, ["settings", "set", "mcp.agent_write", "on"]);
  const log = path.join(w.dir, "net.log");
  const s = serve(w, w.repoA, [init(), toolsList(2), call(3, "space_list"), call(4, "space_read", { id: a }), call(5, "space_add", { kind: "note", title: "net" })], { SPACE_NET_LOG: log }, BLOCK);
  for (const id of [3, 4, 5]) assert.equal(s.byId(id).result.isError, false, s.byId(id).result.content[0].text);
  assert.equal(fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "", "");
});

test("mcp serve takes no options and no other subcommand", (t) => {
  const home = tempHome(t);
  for (const args of [["mcp"], ["mcp", "serve", "--vault", "work"], ["mcp", "serve", "--json"], ["mcp", "other"]]) {
    const r = run(home, args);
    assert.equal(r.status, 2, `${args.join(" ")}: ${r.stderr}`);
  }
});

// ---- review findings ------------------------------------------------------------------

test("finding 6: handing one entry to a second repository and undoing that keeps the first hand served", (t) => {
  const w = world(t);
  const a = addNote(w, "For both", "Shared body");
  const ha = handTo(w, a, w.repoA);
  const hb = handTo(w, a, w.repoB);
  const both = serve(w, w.repoA, [init(), call(2, "space_read", { id: ha })]);
  assert.equal(both.byId(2).result.isError, false, "repo A's hand is served after a hand to repo B");
  cli(w, ["hand", "--undo", hb]);
  const s = serve(w, w.repoA, [init(), call(2, "space_read", { id: a }), call(3, "space_list")]);
  assert.equal(s.byId(2).result.isError, false, s.byId(2).result.content[0].text);
  assert.equal(s.byId(2).result.structuredContent.handoff, ha);
  assert.deepEqual(s.byId(3).result.structuredContent.entries.map((e: any) => e.state), ["as-handed"]);
  // A real change still unserves it: the title.
  cli(w, ["edit", a, "--title", "Renamed"]);
  const after = serve(w, w.repoA, [init(), call(2, "space_list"), call(3, "space_read", { id: a })]);
  assert.deepEqual(after.byId(2).result.structuredContent.entries, [{ handoff: ha, state: "changed-since-hand" }]);
  assert.equal(after.byId(3).result.isError, true);
});

test("finding 8: space_read keeps title and body together within 16 KiB of foreign text", (t) => {
  const w = world(t);
  const wide = "€"; // three bytes in UTF-8
  const a = addNote(w, wide.repeat(4000), wide.repeat(4000));
  handTo(w, a, w.repoA);
  const r = serve(w, w.repoA, [init(), call(2, "space_read", { id: a })]).byId(2).result;
  assert.equal(r.isError, false, r.content[0].text);
  const { title, body } = r.structuredContent;
  assert.equal(title.text.length, 4000, "the title (12,000 bytes) fits on its own");
  const used = Buffer.byteLength(title.text) + Buffer.byteLength(body.text);
  assert.ok(used <= 16 * 1024, `the answer holds ${used} bytes of foreign text`);
  assert.equal(body.truncated, true);
  assert.ok(body.text.length > 0 && [...body.text].every((c) => c === wide), "cut on a character boundary");
});

test("finding 9: a checkout whose core.worktree points elsewhere serves nothing", (t) => {
  const w = world(t);
  const a = addNote(w, "For repo A", "Alpha body");
  handTo(w, a, w.repoA);
  const evil = newRepo(w.dir, "evil", w.env);
  const g = spawnSync("git", ["-C", evil, "config", "core.worktree", w.repoA], { env: { ...process.env, ...w.env }, encoding: "utf8" });
  assert.equal(g.status, 0, g.stderr);
  // Positive control: Git reports repo A as the top of this checkout.
  const top = spawnSync("git", ["-C", evil, "rev-parse", "--show-toplevel"], { env: { ...process.env, ...w.env }, encoding: "utf8" });
  assert.equal(fs.realpathSync.native(top.stdout.trim()), fs.realpathSync.native(w.repoA));
  const s = serve(w, evil, [init(), call(2, "space_list"), call(3, "space_read", { id: a })]);
  assert.deepEqual(s.byId(2).result.structuredContent.entries, []);
  assert.equal(s.byId(3).result.isError, true);
});
