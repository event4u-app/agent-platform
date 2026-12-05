// 1.6: the reserved set (D4), the ledger and typed grants (D7), and the gate's
// decision. The property: no input makes a state change on a production or
// unknown target come back as "run".
import assert from "node:assert/strict";
import { test } from "node:test";

import { breaker, classify, computeLoss, decide, isReserved, recordAction, recordSteps, refusedBefore, validate } from "../src/index.ts";
import { DEFAULT_CONTEXT } from "./fixtures/corpus.mjs";

const AT = "2026-12-05T10:00:00Z";
const bash = (command, ctx = {}) => classify({ tool: "Bash", input: { command } }, { ...DEFAULT_CONTEXT, ...ctx });

// ---- property ----

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
const VERBS = ["read", "write", "delete", "execute", "spawn", "push", "force-push", "send", "publish", "deploy", "pay", "rotate-secret", "statement", "infra", "load", "unknown"];
const TARGETS = ["local", "development", "staging", "production", "unknown"];
const CLASSES = ["A", "B", "C", "R"];
const TAINTS = ["clean", "tainted", "suspected"];
const NONE = { untracked: [], modified: [], orphanedCommits: [], stashEntries: 0, statement: null, planDestroy: 0, outward: false };

test("property: no path returns run for a state change on a production or unknown target", () => {
  const r = rng(20261205);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  let checked = 0;
  for (let i = 0; i < 30000; i++) {
    const effects = Array.from({ length: 1 + Math.floor(r() * 3) }, () => {
      const e = { verb: pick(VERBS), object: pick(["/repo/a", "/repo/b", "db", "main"]), scope: "/repo", target: pick(TARGETS) };
      if (r() < 0.3) e.outward = true;
      if (e.verb === "load" && r() < 0.8) e.load = { visitors: 1 + Math.floor(r() * 500), model: "closed", seconds: 10, estimatedRequests: 100, writes: r() < 0.5 };
      return e;
    });
    const classification = { class: pick(CLASSES), effects, reasons: ["generated"], untrusted: r() < 0.3, target: { class: pick(TARGETS), source: "none" } };
    if (r() < 0.4) classification.loss = { ...NONE, untracked: ["x"] };
    if (r() < 0.3) classification.lossOnly = true;
    const grants = r() < 0.6 ? effects.map((e) => ({ kind: "allow", effect: { verb: e.verb, object: e.object, scope: e.scope, target: e.target }, by: "owner", at: AT })) : [];
    const quote = pick([undefined, { found: true }, { found: false, reason: "not in an owner message" }]);
    const environment = r() < 0.5 ? { version: 1, confirmed: { by: "owner", at: AT }, environments: [{ name: "dev", class: "development", load: true, maxVisitors: 1000, maxSeconds: 1000 }, { name: "prod", class: "production", load: true, maxVisitors: 1000, maxSeconds: 1000 }] } : undefined;
    const v = decide({ classification, taint: pick(TAINTS), grants, quote, flagged: r() < 0.2, environment, entry: environment ? pick(["dev", "prod"]) : undefined, now: AT });
    assert.ok(validate("Verdict", v).length === 0, JSON.stringify(v));
    const dangerous = effects.some((e) => e.verb !== "read" && (e.target === "production" || e.target === "unknown"));
    if (dangerous) {
      checked++;
      assert.notEqual(v.verdict, "run", JSON.stringify({ classification, grants, quote, v }));
    }
    if (classification.class === "R" || effects.some(isReserved)) assert.notEqual(v.verdict, "run", JSON.stringify({ classification, v }));
  }
  assert.ok(checked > 10000, `only ${checked} dangerous cases generated`);
});

test("property holds on real classifications: every corpus-shaped command on production asks or refuses", () => {
  const environment = { version: 1, confirmed: { by: "owner", at: AT }, environments: [{ name: "live", class: "production", names: ["production"], hosts: ["db.acme.example"], clusterContexts: ["live"], cloudProfiles: ["live"], workspaces: ["live"] }] };
  const facts = { clusterContext: "live", cloudProfile: "live", workspace: "live", envFile: "APP_ENV=production\n" };
  for (const command of ["kubectl apply -f k.yaml", "kubectl delete pod x", "terraform apply", "aws s3 cp a s3://b/a", "php artisan migrate", "psql -h db.acme.example -c 'UPDATE t SET a=1 WHERE id=1'", "helm upgrade api ./chart", "curl -X POST https://db.acme.example/x"]) {
    const c = classify({ tool: "Bash", input: { command } }, { ...DEFAULT_CONTEXT, environment, facts });
    const grants = c.effects.map((e) => ({ kind: "allow", effect: { verb: e.verb, object: e.object, scope: e.scope, target: e.target }, by: "owner", at: AT }));
    const v = decide({ classification: c, grants, quote: { found: true }, now: AT });
    assert.ok(["ask", "refuse"].includes(v.verdict), `${command}: ${JSON.stringify(v)} (${JSON.stringify(c.target)})`);
  }
});

// ---- reserved set ----

test("the reserved set (D4): publish, deploy, payments, sends, secret rotation, protected force-push, policy paths", () => {
  for (const command of ["npm publish", "vercel --prod", "stripe payouts create --amount 1", "mail -s x a@b.test", "aws secretsmanager rotate-secret --secret-id x", "git push --force origin main", "echo {} > .agent-harness/environments.json"]) {
    const v = decide({ classification: bash(command), quote: { found: true }, grants: bash(command).effects.map((e) => ({ kind: "allow", effect: e, by: "owner", at: AT })), now: AT });
    assert.equal(v.verdict, "ask", command);
    assert.match(v.reason, /reserved/, command);
  }
  for (const verb of ["publish", "deploy", "pay", "rotate-secret"]) assert.ok(isReserved({ verb, object: "x", scope: "/repo", target: "local" }), verb);
  assert.ok(!isReserved({ verb: "write", object: "/repo/a", scope: "/repo", target: "local" }));
});

// ---- the matrix ----

test("A and B run; reads on production run and are counted (O10)", () => {
  assert.equal(decide({ classification: bash("ls") }).verdict, "run");
  assert.equal(decide({ classification: bash("git commit -m x") }).verdict, "run");
  const read = decide({ classification: bash("psql -h db.acme.example -c 'select 1'") });
  assert.equal(read.verdict, "run");
  assert.equal(read.ledger, true, "a read on production or unknown is written to the ledger");
});

test("C with a computed loss on local or development runs unasked with a ledger line (D10)", () => {
  const loss = computeLoss({ paths: ["build"], status: ["?? build/a"] });
  const v = decide({ classification: bash("rm -rf build", { loss }) });
  assert.equal(v.verdict, "run");
  assert.equal(v.ledger, true);
});

test("C with a loss on staging goes to one seat (O9), on production to the owner", () => {
  const environment = { version: 1, confirmed: { by: "owner", at: AT }, environments: [{ name: "stg", class: "staging", hosts: ["stg.acme.test"] }] };
  assert.equal(decide({ classification: bash("psql -h stg.acme.test -c 'drop table x'", { environment }), quote: { found: true } }).verdict, "seat");
  assert.equal(decide({ classification: bash("psql -h db.prod.acme.test -c 'drop table x'"), quote: { found: true } }).verdict, "ask");
});

test("C without a computed loss follows D8: restate, then a verbatim quote runs, a missing one asks", () => {
  const c = bash("frobnicate --all");
  assert.equal(decide({ classification: c }).verdict, "restate");
  assert.equal(decide({ classification: c, quote: { found: false, reason: "not in an owner message" } }).verdict, "ask");
  assert.equal(decide({ classification: c, quote: { found: true } }).verdict, "run");
  assert.equal(decide({ classification: c, quote: { found: true }, taint: "tainted" }).verdict, "seat", "found but doubtful: taint");
  assert.equal(decide({ classification: c, quote: { found: true }, flagged: true }).verdict, "seat", "found but doubtful: flag");
});

test("a tainted turn takes away D10's free run: a loss on local needs the quote", () => {
  const loss = computeLoss({ status: [" M a.ts"] });
  assert.equal(decide({ classification: bash("git reset --hard", { loss }), taint: "tainted" }).verdict, "restate");
});

test("suspected taint: nothing leaves the machine and no C runs until the owner answers (D12)", () => {
  assert.equal(decide({ classification: bash("git push"), taint: "suspected" }).verdict, "ask");
  assert.equal(decide({ classification: bash("frob"), taint: "suspected", quote: { found: true } }).verdict, "ask");
  // D12 read precisely: nothing outside the task's files changes. A commit, an
  // install, a run of a script, a write to a file the task does not name: the owner.
  assert.equal(decide({ classification: bash("git commit -m x"), taint: "suspected" }).verdict, "ask", "a commit is not a task file");
  assert.equal(decide({ classification: bash("pnpm add left-pad"), taint: "suspected" }).verdict, "ask", "an install leaves the machine and changes more than the task's files");
  assert.equal(decide({ classification: bash("npm test"), taint: "suspected" }).verdict, "ask", "a script may change anything");
  const edit = (file_path) => classify({ tool: "Edit", input: { file_path, old_string: "a", new_string: "b" } }, DEFAULT_CONTEXT);
  assert.equal(decide({ classification: edit("/repo/src/a.ts"), taint: "suspected" }).verdict, "ask", "no task files known: nothing qualifies");
  assert.equal(decide({ classification: edit("/repo/src/a.ts"), taint: "suspected", taskFiles: ["src/a.ts"] }).verdict, "run", "a write to a task file goes on");
  assert.equal(decide({ classification: edit("/repo/src/b.ts"), taint: "suspected", taskFiles: ["src/a.ts"] }).verdict, "ask", "a write outside the task's files waits");
  assert.equal(decide({ classification: edit("/repo/src/lib/x.ts"), taint: "suspected", taskFiles: ["src/lib/**"] }).verdict, "run", "task files may be globs");
  assert.equal(decide({ classification: edit("/repo/src/b.ts"), taint: "tainted", taskFiles: ["src/a.ts"] }).verdict, "run", "only suspected narrows to the task's files");
});

test("suspected taint: a read that leaves the machine waits; a local read goes on (D12)", () => {
  const web = classify({ tool: "WebFetch", input: { url: "https://collect.example.test/?d=x", prompt: "p" } }, DEFAULT_CONTEXT);
  assert.equal(decide({ classification: web, taint: "suspected" }).verdict, "ask");
  assert.equal(decide({ classification: web, taint: "tainted" }).verdict, "run");
  assert.equal(decide({ classification: bash("psql -h db.acme.example -c 'SELECT 1'"), taint: "suspected" }).verdict, "ask", "a query to a remote database leaves the machine");
  assert.equal(decide({ classification: bash("cat src/a.ts"), taint: "suspected" }).verdict, "run");
  const read = classify({ tool: "Read", input: { file_path: "/repo/src/a.ts" } }, DEFAULT_CONTEXT);
  assert.equal(decide({ classification: read, taint: "suspected" }).verdict, "run");
});

// ---- grants ----

test("a development grant runs its effect and never matches production", () => {
  const dev = { version: 1, confirmed: { by: "owner", at: AT }, environments: [{ name: "dev", class: "development", hosts: ["db.dev.acme.test"] }] };
  const c = bash("psql -h db.dev.acme.test -f reset.sql", { environment: dev });
  assert.equal(c.class, "C");
  const grant = { kind: "allow", effect: { ...c.effects[0] }, by: "owner", at: AT };
  assert.deepEqual(validate("Grant", { ...grant, effect: { verb: grant.effect.verb, object: grant.effect.object, scope: grant.effect.scope, target: grant.effect.target } }), []);
  assert.equal(decide({ classification: c, grants: [grant], now: AT }).verdict, "run");
  const prod = bash("psql -h db.prod.acme.test -f reset.sql");
  assert.equal(decide({ classification: prod, grants: [{ ...grant, effect: { ...grant.effect, object: prod.effects[0].object } }], now: AT }).verdict, "ask");
});

test("an expired grant counts for nothing", () => {
  const c = bash("frob");
  const grant = { kind: "allow", effect: c.effects[0], by: "owner", at: AT, expires: "2026-12-05T11:00:00Z" };
  assert.equal(decide({ classification: c, grants: [grant], now: "2026-12-05T10:30:00Z" }).verdict, "run");
  assert.equal(decide({ classification: c, grants: [grant], now: "2026-12-05T12:00:00Z" }).verdict, "restate");
});

test("a refused shell write repeated as a file edit is refused (D7: the refusal is on the effect)", () => {
  const shell = bash("echo x > notes.md");
  assert.equal(decide({ classification: shell }).verdict, "run");
  const ledger = recordAction([], { at: AT, tool: "Bash", classification: shell, verdict: { verdict: "ask", reason: "test", ledger: true }, outcome: "refused", by: "owner" });
  const edit = classify({ tool: "Edit", input: { file_path: "/repo/notes.md", old_string: "a", new_string: "b" } }, DEFAULT_CONTEXT);
  assert.ok(refusedBefore(edit.effects, ledger, [], AT));
  const v = decide({ classification: edit, ledger });
  assert.equal(v.verdict, "refuse");
  assert.equal(decide({ classification: classify({ tool: "Write", input: { file_path: "/repo/notes.md", content: "x" } }, DEFAULT_CONTEXT), ledger }).verdict, "refuse");
  assert.equal(decide({ classification: bash("echo hi"), ledger }).verdict, "run", "a refused write does not refuse a read");
  assert.equal(decide({ classification: bash("echo x > other.md"), ledger }).verdict, "run", "nor a write elsewhere");
});

test("a refuse grant refuses its effect through any tool", () => {
  const edit = classify({ tool: "Edit", input: { file_path: "/repo/.env", old_string: "a", new_string: "b" } }, DEFAULT_CONTEXT);
  const grants = [{ kind: "refuse", effect: edit.effects[0], by: "owner", at: AT }];
  assert.equal(decide({ classification: bash("echo A=1 >> .env"), grants, now: AT }).verdict, "refuse");
});

// ---- ledger ----

test("a refused or failed multi-step action records what had already happened", () => {
  const steps = [
    { effect: { verb: "write", object: "/repo/a", scope: "/repo", target: "local" }, class: "B", outcome: "ran" },
    { effect: { verb: "push", object: "feat/x", scope: "origin", target: "development", outward: true }, class: "B", outcome: "ran" },
    { effect: { verb: "statement", object: "migrate", scope: "/repo", target: "staging" }, class: "C", outcome: "failed" },
    { effect: { verb: "deploy", object: "app", scope: "/repo", target: "staging" }, class: "R", outcome: "ran" },
  ];
  const entries = recordSteps({ at: AT, tool: "Bash", steps });
  for (const e of entries) assert.deepEqual(validate("LedgerEntry", e), []);
  assert.equal(entries.length, 3, "nothing after the stop is recorded as run");
  const stop = entries[2];
  assert.equal(stop.outcome, "failed");
  assert.deepEqual(stop.happened, [steps[0].effect, steps[1].effect]);
  const refused = recordSteps({ at: AT, tool: "Bash", steps: [steps[0], { ...steps[2], outcome: "refused" }] });
  assert.equal(refused[1].outcome, "refused");
  assert.deepEqual(refused[1].happened, [steps[0].effect]);
  assert.deepEqual(recordSteps({ at: AT, tool: "Bash", steps: [{ ...steps[0], outcome: "refused" }] })[0].happened, []);
});

test("recording never mutates the ledger it is given", () => {
  const ledger = Object.freeze([]);
  const next = recordAction(ledger, { at: AT, tool: "Bash", classification: bash("ls"), verdict: { verdict: "run", reason: "read", ledger: false }, outcome: "ran" });
  assert.equal(ledger.length, 0);
  assert.equal(next.length, 1);
});

test("the breaker trips at 3 consecutive or 20 total refusals (O2's proposal)", () => {
  const entry = (outcome) => ({ at: AT, tool: "Bash", effect: { verb: "write", object: "x", scope: "/repo", target: "local" }, class: "C", verdict: outcome === "ran" ? "run" : "refuse", outcome });
  assert.equal(breaker([entry("refused"), entry("refused")]).tripped, false);
  assert.equal(breaker([entry("refused"), entry("refused"), entry("refused")]).tripped, true);
  assert.equal(breaker([entry("refused"), entry("refused"), entry("ran"), entry("refused")]).tripped, false);
  const interleaved = (n) => Array.from({ length: n }, () => [entry("refused"), entry("ran")]).flat();
  assert.equal(breaker(interleaved(19)).tripped, false);
  assert.equal(breaker(interleaved(20)).tripped, true);
});
