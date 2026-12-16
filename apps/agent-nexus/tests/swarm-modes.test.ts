import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { profileDir } from "../src/profiles.js";
import { evaluatingProfile, everyFamilyCompeted, judgingProfile, MODE_FILES, probeModes } from "../src/swarm-modes.js";

const put = (tool: "claude" | "codex", name: string, rel: string) => {
  const file = path.join(profileDir(tool, name), "config", ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "# command\n");
};

test("probeModes (4.1): a Claude profile with all three command files offers all three, as advisory", () => {
  for (const rel of Object.values(MODE_FILES)) put("claude", "full", rel);
  const p = probeModes("claude", "full");
  assert.deepEqual(p.modes, { council: "advisory", arena: "advisory", panel: "advisory" });
  assert.deepEqual(p.modeReasons, {});
});

test("probeModes (4.1): a profile without agent-config shows three unavailable modes, each naming the missing file and the profile", () => {
  fs.mkdirSync(path.join(profileDir("claude", "bare"), "config"), { recursive: true });
  const p = probeModes("claude", "bare");
  assert.deepEqual(p.modes, { council: "unavailable", arena: "unavailable", panel: "unavailable" });
  for (const [mode, file] of Object.entries(MODE_FILES)) {
    assert.match(p.modeReasons[mode as keyof typeof MODE_FILES]!, new RegExp(`claude profile bare has no ${file.replace(/[/.]/g, "\\$&")}`));
  }
});

test("probeModes (4.1): only the mode whose file is missing is unavailable", () => {
  put("claude", "partial", MODE_FILES.council);
  put("claude", "partial", MODE_FILES.panel);
  const p = probeModes("claude", "partial");
  assert.deepEqual(p.modes, { council: "advisory", arena: "unavailable", panel: "advisory" });
  assert.deepEqual(Object.keys(p.modeReasons), ["arena"]);
});

test("probeModes (4.1): a Codex profile whose config folder holds no command file says Codex has none Nexus can find", () => {
  fs.mkdirSync(path.join(profileDir("codex", "cx"), "config"), { recursive: true });
  const p = probeModes("codex", "cx");
  assert.equal(p.modes.council, "unavailable");
  assert.match(p.modeReasons.council!, /codex profile cx/);
  assert.match(p.modeReasons.council!, /no .*command Agent Nexus can find/);
  put("codex", "cx", MODE_FILES.council);
  assert.equal(probeModes("codex", "cx").modes.council, "advisory");
});

test("probeModes (4.1): no account to start the comparison on makes every mode unavailable with that reason; a name that is no profile name never throws", () => {
  const none = probeModes("claude", null);
  assert.deepEqual(none.modes, { council: "unavailable", arena: "unavailable", panel: "unavailable" });
  assert.match(none.modeReasons.arena!, /no claude account/);
  assert.equal(probeModes("claude", "../x").modes.council, "unavailable");
});

test("evaluatingProfile (4.1): --provider wins, else Claude when an account resolves for the folder, else Codex; the account is the resolver's", () => {
  const resolve = (tool: string) => ({ name: tool === "claude" ? "work" : "cx" });
  assert.deepEqual(evaluatingProfile("/f", "codex", resolve as never), { tool: "codex", account: "cx" });
  assert.deepEqual(evaluatingProfile("/f", undefined, resolve as never), { tool: "claude", account: "work" });
  assert.deepEqual(evaluatingProfile("/f", undefined, ((tool: string) => ({ name: tool === "claude" ? null : "cx" })) as never), { tool: "codex", account: "cx" });
  assert.deepEqual(evaluatingProfile("/f", "claude", (() => ({ name: null })) as never), { tool: "claude", account: null });
});

test("probeModes (review 5): a directory where the command file should be is no command", () => {
  const dir = path.join(profileDir("claude", "dirs"), "config", ...MODE_FILES.arena.split("/"));
  fs.mkdirSync(dir, { recursive: true });
  put("claude", "dirs", MODE_FILES.council);
  const p = probeModes("claude", "dirs");
  assert.equal(p.modes.arena, "unavailable");
  assert.equal(p.modes.council, "advisory");
});

test("probeModes (review 9): each unavailable mode carries a code, the tool, the account and the file beside the English reason", () => {
  fs.mkdirSync(path.join(profileDir("claude", "coded"), "config"), { recursive: true });
  assert.deepEqual(probeModes("claude", "coded").modeMissing.arena, { code: "missing-file", tool: "claude", account: "coded", file: MODE_FILES.arena });
  fs.mkdirSync(path.join(profileDir("codex", "coded"), "config"), { recursive: true });
  assert.deepEqual(probeModes("codex", "coded").modeMissing.panel, { code: "not-findable", tool: "codex", account: "coded", file: MODE_FILES.panel });
  assert.deepEqual(probeModes("claude", null).modeMissing.council, { code: "no-account", tool: "claude" });
  put("claude", "coded", MODE_FILES.council);
  assert.equal(probeModes("claude", "coded").modeMissing.council, undefined);
});

test("judgingProfile (4.5): without --provider a family no started member uses judges, when it has an account and offers the mode; else the usual choice", () => {
  const both = (tool: string) => ({ name: tool === "claude" ? "work" : "cx" });
  const yes = () => true;
  // Claude-only swarm, a codex account that offers the mode: Codex judges, from outside.
  assert.deepEqual(judgingProfile("/f", undefined, both as never, ["claude"], yes), { tool: "codex", account: "cx", family: "outside" });
  // Codex-only swarm: Claude judges from outside.
  assert.deepEqual(judgingProfile("/f", undefined, both as never, ["codex", "codex"], yes), { tool: "claude", account: "work", family: "outside" });
  // The outside family's probe does not offer the mode: the usual choice, and it competed.
  assert.deepEqual(judgingProfile("/f", undefined, both as never, ["claude"], (tool) => tool === "claude"), { tool: "claude", account: "work", family: "competed" });
  // No codex account: the usual choice.
  assert.deepEqual(judgingProfile("/f", undefined, ((tool: string) => ({ name: tool === "claude" ? "work" : null })) as never, ["claude"], yes), { tool: "claude", account: "work", family: "competed" });
  // Both families competed: no outside judge exists.
  assert.deepEqual(judgingProfile("/f", undefined, both as never, ["claude", "codex"], yes), { tool: "claude", account: "work", family: "competed" });
  // --provider always wins, even when an outside family is there.
  assert.deepEqual(judgingProfile("/f", "claude", both as never, ["claude"], yes), { tool: "claude", account: "work", family: "competed" });
  assert.deepEqual(judgingProfile("/f", "codex", both as never, ["claude"], () => false), { tool: "codex", account: "cx", family: "outside" });
  // A family that is no judge tool never counts as one that competed for the judge.
  assert.deepEqual(judgingProfile("/f", undefined, both as never, ["antigravity"], yes), { tool: "claude", account: "work", family: "outside" });
});

test("everyFamilyCompeted (4.5): true only when the started members cover both Claude and Codex", () => {
  assert.equal(everyFamilyCompeted(["claude", "codex"]), true);
  assert.equal(everyFamilyCompeted(["codex", "antigravity", "claude"]), true);
  assert.equal(everyFamilyCompeted(["claude", "claude"]), false);
  assert.equal(everyFamilyCompeted([]), false);
});
