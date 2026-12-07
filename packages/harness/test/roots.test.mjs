// road-to-projects-that-know-their-repositories 2.4 (J7, AC6): the context takes
// the checkouts a session reaches as further roots. A change inside a reached
// root is inside; a change in a member the session does not reach stays C; a
// call with effects on both sides takes the strictest class. A root list never
// widens past what it names: no filesystem root, no relative root, no prefix
// match on a sibling folder, and the reserved paths hold in every root.
import assert from "node:assert/strict";
import { test } from "node:test";

import { classify, untrustedPath } from "../src/index.ts";

const api = "/work/api";
const web = "/work/web";
const lib = "/work/javascript"; // a member the session does not reach
const write = (file) => ({ tool: "Write", input: { file_path: file, content: "x" } });
const bash = (command) => ({ tool: "Bash", input: { command } });
const ctx = (roots) => ({ project: api, cwd: api, ...(roots ? { roots } : {}) });

test("without roots a write in another repository is C, as before", () => {
  assert.equal(classify(write(`${web}/src/a.ts`), ctx()).class, "C");
});

test("a write in a reached root is inside (B); in a member not reached it stays C (AC6)", () => {
  assert.equal(classify(write(`${web}/src/a.ts`), ctx([web])).class, "B");
  const c = classify(write(`${lib}/index.js`), ctx([web]));
  assert.equal(c.class, "C");
  assert.match(c.reasons.join("; "), /outside the project/);
});

test("mixed effects take the strictest class", () => {
  const both = classify(bash(`cp a.txt ${web}/a.txt && cp a.txt ${lib}/a.txt`), ctx([web]));
  assert.equal(both.class, "C");
  const reached = classify(bash(`cp a.txt ${web}/a.txt && touch b.txt`), ctx([web]));
  assert.equal(reached.class, "B");
});

test("a root never widens past what it names", () => {
  // A sibling sharing the prefix is not inside.
  assert.equal(classify(write(`${web}-old/a.ts`), ctx([web])).class, "C");
  // A filesystem root, a relative root, a home root and an empty one are ignored.
  for (const bad of ["/", "C:/", "C:\\", "//", "work/web", "~", "~/work", "", "."]) {
    assert.equal(classify(write("/etc/hosts"), ctx([bad])).class, "C", `root ${JSON.stringify(bad)}`);
    assert.equal(classify(write(`${web}/a.ts`), ctx([bad])).class, "C", `root ${JSON.stringify(bad)}`);
  }
  // A bare network share and a lower-case drive root are roots of a whole volume too.
  for (const bad of ["//server/share", "\\\\server\\share", "d:\\", "//server"]) {
    assert.equal(classify(write("//server/share/x.ts"), ctx([bad])).class, "C", `root ${JSON.stringify(bad)}`);
  }
  // `..` in a path cannot climb out of a reached root into an unreached one.
  assert.equal(classify(write(`${web}/../javascript/a.js`), ctx([web])).class, "C");
  // A root given with `..` is normalized, never read as its prefix.
  assert.equal(classify(write(`${web}/a.ts`), ctx([`${lib}/../web`])).class, "B");
});

test("reserved paths and .git hold in every reached root", () => {
  assert.equal(classify(write(`${web}/.github/workflows/ci.yml`), ctx([web])).class, "R");
  assert.equal(classify(write(`${web}/.git/config`), ctx([web])).class, "C");
  assert.equal(classify(bash(`rm -rf ${web}/src`), ctx([web])).class, "C", "a delete in a reached root still needs its loss");
});

test("untrusted directories are read per root", () => {
  assert.equal(untrustedPath({ project: api, cwd: api, roots: [web] }, `${web}/src/a.ts`), false);
  assert.equal(untrustedPath({ project: api, cwd: api, roots: [web] }, `${lib}/src/a.ts`), true);
  assert.equal(untrustedPath({ project: api, cwd: api }, `${web}/src/a.ts`), true);
});

test("a script in a reached root runs inside; one in an unreached member is C", () => {
  assert.equal(classify(bash(`${web}/scripts/build.sh`), ctx([web])).class, "B");
  assert.equal(classify(bash(`${lib}/scripts/build.sh`), ctx([web])).class, "C");
});
