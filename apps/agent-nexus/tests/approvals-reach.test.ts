// road-to-projects-that-know-their-repositories 2.4 (J7, AC6): the approval card
// reads the session's reach, not the project's membership. A change in a reached
// checkout is inside; one in a member the session does not reach stays class C;
// mixed effects take the strictest class; the loss lookup runs in the affected
// checkout. Pure inputs and a fake status reader only.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";

import { classifyRequest, lossFolder, ownerCard } from "../src/approvals.js";
import { ApprovalInterposer, type StatusReader } from "../src/approvals-record.js";
import { reachRoots } from "../src/launches.js";

const api = "/work/api";
const web = "/work/web";
const lib = "/work/javascript";

test("2.4: a write in a reached checkout is inside; a member the session does not reach stays C (AC6)", () => {
  const write = (file: string) => ({ tool: "Write", input: { file_path: file, content: "x" } });
  assert.equal(classifyRequest({ ...write(`${web}/a.ts`), cwd: api }).class, "C", "no reach: as at the pin");
  assert.equal(classifyRequest({ ...write(`${web}/a.ts`), cwd: api, roots: [web] }).class, "B");
  assert.equal(classifyRequest({ ...write(`${lib}/a.ts`), cwd: api, roots: [web] }).class, "C");
  const card = ownerCard({ tool: "Bash", summary: "copy", input: { command: `cp a ${web}/a && cp a ${lib}/a` }, cwd: api, roots: [web], reach: null });
  assert.equal(card.class, "C", "mixed effects take the strictest class");
});

test("2.4: the roots handed to the harness are the launch's reach without the start checkout, never more", () => {
  // reachRoots resolves each root, so on Windows `/work/web` comes back as `<drive>:\\work\\web`.
  const native = path.resolve(web);
  assert.deepEqual(reachRoots({ cwd: api, reach: [api, web] }), [native]);
  assert.deepEqual(reachRoots({ cwd: api, reach: [api] }), []);
  assert.deepEqual(reachRoots({ cwd: api, reach: [api, "relative", "/", web, web] }), [native], "relative and filesystem roots are dropped, duplicates once");
});

test("2.4: the loss lookup looks in the checkout the delete lands in", () => {
  const c = classifyRequest({ tool: "Bash", input: { command: `rm -rf ${web}/build` }, cwd: api, roots: [web] });
  assert.equal(lossFolder(c, api, [web]), web);
  const own = classifyRequest({ tool: "Bash", input: { command: "rm -rf build" }, cwd: api, roots: [web] });
  assert.equal(lossFolder(own, api, [web]), api);
  const both = classifyRequest({ tool: "Bash", input: { command: `rm -rf build ${web}/build` }, cwd: api, roots: [web] });
  assert.equal(lossFolder(both, api, [web]), null, "two checkouts: no single status can tell it");
});

test("2.4: the interposer classifies with the roots and asks git status in the affected checkout", async () => {
  const asked: string[] = [];
  const status: StatusReader = (cwd, done) => {
    asked.push(cwd);
    done({ top: cwd, out: "" });
  };
  const ix = new ApprovalInterposer({ agent: "claude", key: () => "claude/work/s1", cwd: api, roots: [web], write: () => {}, status });
  const write = ix.request("t1", "Write", "write", { file_path: `${web}/a.ts`, content: "x" }, null);
  assert.equal(write?.class, "B");
  const card = ix.request("t2", "Bash", "rm", { command: `rm -rf ${web}/build` }, null);
  assert.equal(card?.lossState, "computing");
  const updated = await new Promise<string>((res) => ix.settle("t2", (c) => res(c.lossState)));
  assert.notEqual(updated, "computing");
  assert.deepEqual(asked, [web], "status ran in the reached checkout, not the start folder");
});
