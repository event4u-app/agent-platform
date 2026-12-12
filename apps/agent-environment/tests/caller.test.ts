// D11, the caller rule Agent Nexus uses: a person is a process with no agent
// marker and no agent program among its parents; an unreadable process table is
// an agent. A terminal is not required (a window the person started is a person).
import assert from "node:assert/strict";
import { test } from "node:test";

import { ancestryOf, callerFrom, isAgentProgram, lazyCaller, parsePs, readAncestry } from "../src/caller.js";
import { cli, fixture } from "./helpers.js";

const PS = `    1     0 /sbin/launchd
  100     1 /Applications/Terminal.app/Contents/MacOS/Terminal
  200   100 -zsh
  300   200 /usr/local/bin/claude --resume
  400   300 /bin/zsh -c agent-environment up
  500   400 node /usr/local/bin/agent-environment up
  600     1 /Applications/Agent Environment.app/Contents/MacOS/agent-environment-gui
  700   600 node /usr/local/bin/agent-environment whoami --json
  800   200 node /opt/node/lib/node_modules/@openai/codex/bin/codex.js
  900   800 node /usr/local/bin/agent-environment stop
`;

test("the process table: an agent program among the parents names it; a window's child has none", () => {
  const table = parsePs(PS);
  assert.deepEqual(ancestryOf(table, 500), { agent: "claude" });
  assert.deepEqual(ancestryOf(table, 900), { agent: "codex" }, "codex through its npm package");
  assert.deepEqual(ancestryOf(table, 700), { agent: null });
  assert.equal(isAgentProgram("/usr/local/bin/codex exec"), true);
  assert.equal(isAgentProgram("/usr/bin/claudette"), false);
});

test("caller: agent marker → agent; agent ancestor → agent; unreadable table → agent; a GUI-like parent with no terminal → person", () => {
  assert.equal(callerFrom({ CLAUDECODE: "1" }, { agent: null }).person, false);
  assert.equal(callerFrom({ GEMINI_CLI: "1" }, { agent: null }).person, false);
  assert.equal(callerFrom({}, ancestryOf(parsePs(PS), 500)).person, false);
  const unreadable = callerFrom({}, null);
  assert.equal(unreadable.person, false);
  assert.match(unreadable.why, /process table cannot be read/);
  assert.equal(callerFrom({}, ancestryOf(parsePs(PS), 700)).person, true);
  assert.equal(readAncestry("win32"), null, "Windows has no ps: fail closed");
});

test("the caller is decided on first use only", () => {
  let n = 0;
  const c = lazyCaller(() => (n++, { person: true, why: "x" }));
  assert.equal(n, 0);
  assert.equal(c.person, true);
  assert.equal(c.why, "x");
  assert.equal(n, 1);
});

test("whoami answers the caller and why, sweeps nothing and writes nothing", async (t) => {
  const f = fixture(t);
  const person = await cli(f, ["whoami", "--json"], { ancestry: { agent: null } });
  assert.equal(person.code, 0, person.stderr);
  assert.deepEqual(person.json().caller, "person");
  const agent = (await cli(f, ["whoami", "--json"], { ancestry: { agent: "claude" } })).json();
  assert.deepEqual([agent.caller, agent.reason], ["agent", "an agent program (claude) is among this process's parents"]);
  assert.equal((await cli(f, ["whoami", "--json"], { ancestry: { agent: null }, env: { CODEX_THREAD_ID: "t" } })).json().caller, "agent");
  assert.equal(f.engine.calls.length, 0, "no engine call");
});

test("a person's act from a window (no terminal, a clean ancestry) is allowed; from under an agent it is refused", async (t) => {
  const f = fixture(t);
  const window = await cli(f, ["up", "--for", "never", "--json"], { ancestry: { agent: null } });
  assert.equal(window.code, 0, window.stderr);
  assert.equal((await cli(f, ["stop"])).code, 0);
  const agent = await cli(f, ["up", "--for", "never", "--json"], { ancestry: { agent: "claude" }, tty: true });
  assert.equal(agent.code, 2);
  assert.match(agent.stderr, /an agent program \(claude\) is among this process's parents/);
});
