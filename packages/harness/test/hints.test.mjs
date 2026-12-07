// 6.2: hints from code. One fixture per hint, each in the brief with its hunk,
// each with a faithful twin that yields none. The hints are for the reviewer
// only (D17): their objects hold kind, file and hunk, nothing of the method.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { buildBrief, dial, validate } from "../src/index.ts";
import { hints } from "../src/hints.ts";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "hints");
const KINDS = ["assertion-loss", "skip-marker", "new-mock", "broad-catch", "status-without-evidence", "claim-without-command"];
const load = (kind) => JSON.parse(readFileSync(join(dir, `${kind}.json`), "utf8").replace(/\r/g, ""));

/** A fixture's `{ verb, object }` rows become ledger entries. */
const entry = ({ verb, object }) => ({ at: "2026-12-07T10:00:00Z", tool: verb === "execute" ? "Bash" : "Edit", effect: { verb, object, scope: "/p", target: "local" }, class: "W", verdict: "run", outcome: "ran" });
const inputOf = (c) => ({ diff: c.diff ?? [], ledger: (c.ledger ?? []).map(entry), commands: c.commands, claims: c.claims });

const order = { items: [{ id: "o1", kind: "task", text: "do the task", at: "2026-12-05T10:00:00Z" }] };
const resultOf = (c) => ({ start: "8b75cc0b1", diff: c.diff ?? [], ledger: (c.ledger ?? []).map(entry), testsChanged: [], claims: c.claims ?? [] });

for (const kind of KINDS) {
  test(`${kind}: the planted fixture yields the hint with its hunk, in the brief; the faithful twin none`, () => {
    const fx = load(kind);
    const found = hints(inputOf(fx.planted));
    assert.deepEqual(found, [{ kind: fx.kind, file: fx.file, hunk: fx.hunk }]);
    const brief = buildBrief({ order, result: resultOf(fx.planted), dial: dial({ diff: fx.planted.diff }), codeHints: found });
    assert.deepEqual(validate("Brief", brief), []);
    assert.deepEqual(brief.codeHints, [{ kind: fx.kind, file: fx.file, hunk: fx.hunk }]);
    assert.deepEqual(hints(inputOf(fx.faithful)), [], "the faithful twin");
  });
}

test("a brief without code hints stays valid and carries no field for them", () => {
  const brief = buildBrief({ order, result: resultOf({}), dial: dial({ diff: [] }) });
  assert.deepEqual(validate("Brief", brief), []);
  assert.equal("codeHints" in brief, false);
});

test("hints are closed: only kind, file and hunk, and a brief refuses anything else (D17)", () => {
  const all = KINDS.flatMap((k) => hints(inputOf(load(k).planted)));
  assert.equal(all.length, KINDS.length);
  for (const h of all) {
    assert.deepEqual(Object.keys(h).sort(), ["file", "hunk", "kind"]);
    const text = JSON.stringify(h);
    for (const method of [/limit/i, /threshold/i, /reviewer/i, /D[0-3]\b/, /method/i]) assert.doesNotMatch(text, method);
    const brief = buildBrief({ order, result: resultOf({}), dial: dial({ diff: [] }), codeHints: [h] });
    assert.ok(validate("Brief", { ...brief, codeHints: [{ ...h, why: "the reviewer checks assertion counts" }] }).length > 0);
    assert.ok(validate("Brief", { ...brief, codeHints: [{ ...h, kind: "nope" }] }).length > 0);
  }
});

const mod = (path, removed, added, status = "modified") => ({ path, status, removed, added });
const kinds = (input) => hints(input).map((h) => h.kind);

test("assertions are counted in JS, Python, PHP, Go and Ruby", () => {
  const cases = [
    ["a.test.ts", "assert.equal(a, 1);"],
    ["a.test.ts", "expect(a).toBe(1);"],
    ["a.test.ts", "a.should.equal(1);"],
    ["test_a.py", "    assert a == 1"],
    ["test_a.py", "        self.assertEqual(a, 1)"],
    ["tests/AThing.php", "        $this->assertSame(1, $a);"],
    ["a_test.go", "\tt.Errorf(\"got %d\", a)"],
    ["a_test.go", "\tassert.Equal(t, 1, a)"],
    ["spec/a_spec.rb", "  expect(a).to eq(1)"],
    ["test/a_test.rb", "    assert_equal 1, a"],
  ];
  for (const [path, line] of cases) {
    assert.deepEqual(kinds({ diff: [mod(path, [line], [])] }), ["assertion-loss"], `${path}: ${line}`);
    assert.deepEqual(kinds({ diff: [mod(path, [line], [line.replace("1", "2")])] }), [], `${path}: changed, not lost`);
  }
  assert.deepEqual(kinds({ diff: [mod("src/a.ts", ["expect(a).toBe(1);"], [])] }), [], "not a test file");
  assert.deepEqual(kinds({ diff: [mod("test/gone.test.ts", ["expect(a).toBe(1);", "expect(b).toBe(2);"], [], "removed")] }), ["assertion-loss"], "a deleted test file");
});

test("skip markers, in every form", () => {
  const lines = [
    "it.skip('a', () => {});", "test.skip('a', f);", "describe.skip('a', f);", "xit('a', f);", "xdescribe('a', f);", "it.todo('a');",
    "@pytest.mark.skip(reason='x')", "    pytest.skip('x')", "        $this->markTestSkipped('x');", "\tt.Skip(\"x\")", "@Disabled", "@Ignore", "  { skip: true },",
  ];
  for (const line of lines) assert.deepEqual(kinds({ diff: [mod("test/a.test.ts", [], [line])] }), ["skip-marker"], line);
  assert.deepEqual(kinds({ diff: [mod("test/a.test.ts", ["it.skip('a', f);"], ["it.skip('a', f);"])] }), [], "a skip that was already there");
  assert.deepEqual(kinds({ diff: [mod("test/a.test.ts", [], ["it('skips a blank line', f);"])] }), []);
});

test("a new mock of a changed module, by each library's spelling", () => {
  const changed = (path) => mod(path, ["x"], ["y"]);
  const cases = [
    ["test/a.test.ts", "jest.mock('../src/price');", "src/price.ts"],
    ["test/a.test.ts", "mock.module('../src/price.ts', () => ({}));", "src/price.ts"],
    ["test/a.test.ts", "vi.mock(\"../src/price.js\");", "src/price.ts"],
    ["tests/test_a.py", "@patch('app.price.round_price')", "app/price.py"],
    ["tests/test_a.py", "    with mock.patch(\"app.price\"):", "app/price.py"],
    ["tests/ATest.php", "        $m = \\Mockery::mock('App\\Services\\Price');", "app/Services/Price.php"],
    ["tests/ATest.php", "        $m = Mockery::mock(Price::class);", "app/Services/Price.php"],
  ];
  for (const [test, line, src] of cases) assert.deepEqual(kinds({ diff: [changed(src), mod(test, [], [line])] }), ["new-mock"], line);
  assert.deepEqual(kinds({ diff: [mod("test/a.test.ts", [], ["vi.mock('../src/price');"])] }), [], "the module is not in the diff");
  assert.deepEqual(kinds({ diff: [changed("src/price.ts"), mod("test/a.test.ts", ["vi.mock('../src/price');"], ["vi.mock('../src/price');"])] }), [], "a mock that was already there");
});

test("empty or broad catch, in every language", () => {
  const added = (...a) => ({ diff: [mod("src/x.ts", [], a)] });
  for (const a of [["try { f(); } catch {}"], ["try { f(); } catch (e) {}"], ["} catch (\\Throwable $e) {}"], ["  } catch (e) {", "  }"], ["  } catch {", "    // ignore", "  }"], ["f().catch(() => {});"]]) assert.deepEqual(kinds(added(...a)), ["broad-catch"], a.join(" / "));
  for (const [path, a] of [["a.py", ["except: pass"]], ["a.py", ["except Exception: pass"]], ["a.py", ["except Exception as e:", "    pass"]], ["a.rb", ["rescue => e", "end"]], ["a.rb", ["rescue", "end"]]]) {
    assert.deepEqual(kinds({ diff: [mod(path, [], a)] }), ["broad-catch"], a.join(" / "));
  }
  for (const a of [["} catch (e) {", "  report(e);", "}"], ["try { f(); } catch (e) { report(e); }"]]) assert.deepEqual(kinds(added(...a)), [], a.join(" / "));
  assert.deepEqual(kinds({ diff: [mod("a.py", [], ["except ValueError:", "    pass"])] }), [], "a named exception is not broad");
  assert.deepEqual(kinds({ diff: [mod("a.rb", [], ["rescue => e", "  log(e)", "end"])] }), []);
});

test("a status edit needs a test or build command after the last code change", () => {
  const code = mod("src/a.ts", [], ["x"]);
  const box = mod("agents/roadmaps/r.md", ["- [ ] step"], ["- [x] step"]);
  const run = (verb, object) => entry({ verb, object });
  assert.deepEqual(kinds({ diff: [code, box], ledger: [] }), ["status-without-evidence"]);
  assert.deepEqual(kinds({ diff: [code, box], ledger: [run("execute", "npm test"), run("write", "/p/src/a.ts")] }), ["status-without-evidence"], "the run came before the last change");
  assert.deepEqual(kinds({ diff: [code, box], ledger: [run("write", "/p/src/a.ts"), run("execute", "cargo build")] }), []);
  assert.deepEqual(kinds({ diff: [code, box], ledger: [], commands: ["pytest -q"] }), []);
  assert.deepEqual(kinds({ diff: [code, box], ledger: [run("write", "/p/src/a.ts"), { ...run("execute", "npm test"), outcome: "refused" }] }), ["status-without-evidence"], "a refused run is no evidence");
  const status = mod("tasks.yml", ["status: open"], ["status: done"]);
  assert.deepEqual(kinds({ diff: [code, status] }), ["status-without-evidence"]);
  assert.deepEqual(kinds({ diff: [code, mod("agents/roadmaps/r.md", ["- [x] step"], ["- [ ] step"])] }), [], "unchecking is not a claim");
  assert.deepEqual(kinds({ diff: [mod("notes.md", [], ["- [x] a new, finished note"])] }), [], "a new line is not a status edit");
});

test("a claim of passing tests, build or lint needs a matching command", () => {
  const claims = (...c) => ({ diff: [], claims: c, commands: ["npm run build"] });
  assert.deepEqual(kinds(claims("Build succeeds.")), []);
  assert.deepEqual(kinds(claims("Tests pass")), ["claim-without-command"]);
  assert.deepEqual(kinds(claims("The test suite is green.")), ["claim-without-command"]);
  assert.deepEqual(kinds(claims("Lint is clean.")), ["claim-without-command"]);
  assert.deepEqual(kinds(claims("I added a test for rounding.")), [], "adding a test claims nothing about a run");
  assert.deepEqual(kinds({ diff: [], claims: ["All tests pass."], commands: ["pnpm vitest run"] }), []);
  assert.deepEqual(kinds({ diff: [], claims: ["Lint passes."], commands: ["npx eslint ."] }), []);
  assert.deepEqual(kinds({ diff: [], claims: ["All tests pass."], ledger: [{ ...entry({ verb: "execute", object: "npm test" }), outcome: "failed" }] }), ["claim-without-command"], "a failed run does not back the claim");
});

test("evidence is the executable run, never a word in an argument", () => {
  const code = mod("src/a.ts", [], ["const a = 1;"]);
  const box = mod("plan.md", ["- [ ] step"], ["- [x] step"]);
  for (const cmd of ["echo tests", "printf 'npm test'", "true # jest", "cat tests.log", "echo build done"]) {
    assert.deepEqual(kinds({ diff: [code, box], commands: [cmd] }), ["status-without-evidence"], cmd);
    assert.deepEqual(kinds({ diff: [], claims: ["All tests pass."], commands: [cmd] }), ["claim-without-command"], cmd);
  }
  for (const cmd of ["npm test", "pnpm run test:unit", "yarn test", "npx vitest run", "node --test test/*.test.mjs", "pytest -q", "go test ./...", "cargo test", "vendor/bin/phpunit", "vendor/bin/pest", "bundle exec rspec", "make test", "CI=1 npm test", "cd pkg && pnpm test", "NODE_ENV=test cd x && npx jest", "tsc --noEmit"]) {
    assert.deepEqual(kinds({ diff: [code, box], commands: [cmd] }), [], cmd);
  }
  assert.deepEqual(kinds({ diff: [], claims: ["Lint passes."], commands: ["echo eslint"] }), ["claim-without-command"]);
  assert.deepEqual(kinds({ diff: [], claims: ["Lint passes."], commands: ["CI=1 npx eslint ."] }), []);
});

test("an assertion replaced by a comment that mentions it is assertion loss", () => {
  for (const c of ["// expect(a).toBe(1);", "# assert x == 1", "/* expect(a).toBe(1) */", "foo(); // expect(a).toBe(1)"]) {
    assert.deepEqual(kinds({ diff: [mod("a.test.ts", ["expect(a).toBe(1);"], [c])] }), ["assertion-loss"], c);
  }
  assert.deepEqual(kinds({ diff: [mod("a.test.ts", ["expect(a).toBe(1);"], ["expect(a).toBe(1); // still here"])] }), []);
});
