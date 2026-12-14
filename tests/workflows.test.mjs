// GitHub rejects a whole workflow file for mistakes nothing local would notice.
// This pins the ones that have happened.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".github", "workflows");
const FILES = fs.readdirSync(DIR).filter((f) => f.endsWith(".yml"));

/** The lines of one top-level key, up to the next top-level key. */
function topLevel(text, key) {
  const lines = text.split("\n");
  const from = lines.indexOf(`${key}:`);
  if (from < 0) return [];
  const rest = lines.slice(from + 1);
  const to = rest.findIndex((l) => /^[A-Za-z]/.test(l));
  return to < 0 ? rest : rest.slice(0, to);
}

test("workflow-level defaults and concurrency use no context they may not use", () => {
  assert.ok(FILES.length >= 5, FILES.join(" "));
  for (const file of FILES) {
    const text = fs.readFileSync(path.join(DIR, file), "utf8");
    assert.deepEqual(
      topLevel(text, "defaults").filter((l) => l.includes("${{")),
      [],
      `${file}: workflow-level defaults take no expressions; set them per job`,
    );
  }
});

test("the contract step runs after both products are built", () => {
  const text = fs.readFileSync(path.join(DIR, "module-ci.yml"), "utf8");
  const build = text.indexOf("      - name: Build both products\n        run: pnpm run build\n        working-directory: .\n");
  assert.ok(build >= 0 && build < text.indexOf("tests/contract/"), "the contract tests need both builds");
});

test("every job of the module checks runs inside its module", () => {
  const text = fs.readFileSync(path.join(DIR, "module-ci.yml"), "utf8");
  const jobs = topLevel(text, "jobs").join("\n").split(/\n(?= {2}[a-z-]+:\n)/);
  assert.ok(jobs.length >= 7, String(jobs.length));
  for (const job of jobs) {
    assert.match(job, / {4}defaults:\n {6}run:\n {8}working-directory: apps\/\$\{\{ inputs\.module \}\}\n/, job.split("\n")[0]);
  }
});

// agent-config's derived workflows keep AC's own node pins until the cutover
// (they test AC as AC's repository does); none of them runs node 20.
const DERIVED = (f) => f.startsWith("config-") && f !== "config-ci.yml";

test("node comes from .node-version, except the test matrix of 22.17 and 24", () => {
  const ROOT = path.join(DIR, "..", "..");
  assert.equal(fs.readFileSync(path.join(ROOT, ".node-version"), "utf8").trim(), "24");
  for (const file of FILES.filter((f) => !DERIVED(f))) {
    const text = fs.readFileSync(path.join(DIR, file), "utf8");
    const pins = text.split("\n").filter((l) => /node-version:/.test(l));
    for (const pin of pins) {
      assert.match(pin, /node-version(-file)?: (\.node-version|\$\{\{ matrix\.node \}\})$/, `${file}: ${pin.trim()}`);
    }
    assert.doesNotMatch(text, /node: \[[^\]]*\b20\b/, `${file}: no job on node 20`);
  }
  const matrix = fs.readFileSync(path.join(DIR, "module-ci.yml"), "utf8");
  assert.match(matrix, /\n {8}node: \["22\.17", "24"\]\n/);
});

test("root requires node 22.18 (type stripping), Nexus 22.17; Switch keeps 20 until its bridge release", () => {
  const ROOT = path.join(DIR, "..", "..");
  const engines = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8")).engines.node;
  assert.equal(engines("package.json"), ">=22.18");
  assert.equal(engines("apps/agent-nexus/package.json"), ">=22.17");
  assert.equal(engines("apps/agent-switch/package.json"), ">=20");
});

/** The jobs of ci.yml, each as its id and the text of its block. */
function ciJobs() {
  const text = fs.readFileSync(path.join(DIR, "ci.yml"), "utf8");
  return topLevel(text, "jobs")
    .join("\n")
    .split(/\n(?= {2}[a-z-]+:\n)/)
    .map((block) => ({ id: block.match(/^ {2}([a-z-]+):/m)?.[1], block }))
    .filter((j) => j.id);
}

test("one always-running \"Platform result\" job needs every other CI job", () => {
  const jobs = ciJobs();
  const result = jobs.filter((j) => /\n {4}name: Platform result\n/.test(j.block));
  assert.equal(result.length, 1, "exactly one job is named Platform result");
  const { id, block } = result[0];
  assert.match(block, /\n {4}if: always\(\)\n/);
  const needs = block.match(/\n {4}needs: \[([^\]]*)\]\n/)?.[1].split(",").map((s) => s.trim()) ?? [];
  assert.deepEqual(needs.sort(), jobs.map((j) => j.id).filter((j) => j !== id).sort());
  assert.match(block, /affected-products\.mjs --verdict/);
});

test("CI runs every night, so PR selections have a full run to compare with", () => {
  const text = fs.readFileSync(path.join(DIR, "ci.yml"), "utf8");
  assert.match(topLevel(text, "on").join("\n"), /\n {2}schedule:\n {4}- cron: "[^"]+"/);
  assert.match(text, /\*\) node scripts\/affected-products\.mjs --all ;;/, "a scheduled run selects every product");
});

test("the changes job sees the whole history for the merge base", () => {
  const changes = ciJobs().find((j) => j.id === "changes");
  assert.ok(changes, "a changes job");
  assert.match(changes.block, /fetch-depth: 0/);
});

// agent-config's workflows (road-to-agent-config-in-the-platform 4.5).
import YAML from "yaml";
import { CLASSES, COMMIT_RANGE, DEFERRED_STEPS, DIFF_BASE_STEP, GATE_JOB, portAll, targetName, actionCopy } from "../scripts/port-config-workflows.mjs";

const ROOT = path.join(DIR, "..", "..");
const derivedFiles = () => FILES.filter(DERIVED);
const load = (file) => YAML.parse(fs.readFileSync(path.join(DIR, file), "utf8"));
const classOfFile = (file) => Object.entries(CLASSES).find(([, names]) => names.map(targetName).includes(file))?.[0];

test("every agent-config workflow is derived from its inert source, and is current", () => {
  const derived = portAll(ROOT);
  const names = Object.keys(derived);
  assert.equal(names.length, 37, names.join(" "));
  assert.deepEqual(derivedFiles().sort(), names.map(targetName).sort(), "one config-*.yml per source workflow, no orphan");
  for (const [name, text] of Object.entries(derived)) {
    assert.equal(fs.readFileSync(path.join(DIR, targetName(name)), "utf8"), text, `${targetName(name)} is stale: run node scripts/port-config-workflows.mjs --write`);
  }
  const { from, to } = actionCopy(ROOT);
  assert.equal(fs.readFileSync(to, "utf8"), fs.readFileSync(from, "utf8"), "the setup-task action is a copy of AC's");
});

test("every agent-config workflow runs in apps/agent-config and names its files from the root", () => {
  for (const file of derivedFiles()) {
    const wf = load(file);
    assert.equal(wf.defaults?.run?.["working-directory"], "apps/agent-config", file);
    for (const [event, filter] of Object.entries(wf.on ?? {})) {
      for (const key of ["paths", "paths-ignore"]) {
        for (const p of filter?.[key] ?? []) {
          assert.match(p.replace(/^!/, ""), /^(apps\/agent-config\/|\.github\/workflows\/config-|\.github\/actions\/config-setup-task\/)/, `${file}: on.${event}.${key} ${p}`);
        }
      }
    }
    for (const [id, job] of Object.entries(wf.jobs)) {
      for (const step of job.steps ?? []) {
        assert.ok(!String(step.uses ?? "").startsWith("./.github/actions/setup-task"), `${file}/${id}: the root copy of setup-task`);
        const wd = step["working-directory"];
        if (wd && id !== GATE_JOB && step.name !== DIFF_BASE_STEP) assert.match(wd, /^apps\/agent-config\b/, `${file}/${id}: ${wd}`);
        const w = step.with ?? {};
        for (const key of ["path", "cache-dependency-path"]) {
          for (const p of String(w[key] ?? "").split("\n").map((l) => l.trim()).filter(Boolean)) {
            assert.match(p, /^(apps\/agent-config\/|\/|~|\$\{\{ runner\.)|^apps\/agent-config\/\$\{\{/, `${file}/${id}: ${key} ${p}`);
          }
        }
        if (/^actions\/setup-node@/.test(step.uses ?? "") && w.cache) assert.ok(w["cache-dependency-path"], `${file}/${id}: AC's lockfile for the npm cache`);
      }
    }
    assert.doesNotMatch(fs.readFileSync(path.join(DIR, file), "utf8"), /node: \[[^\]]*\b20\b|node-version: ['"]?20\b/, `${file}: no job on node 20`);
  }
});

test("agent-config's required checks run as the ci.yml job \"config\" and report into Platform result", () => {
  const ci = load("ci.yml");
  assert.equal(ci.jobs.config.uses, "./.github/workflows/config-ci.yml");
  assert.equal(ci.jobs.config.if, "needs.changes.outputs.agent-config == 'true'");
  assert.ok(ci.jobs.result.needs.includes("config"));
  const called = Object.values(load("config-ci.yml").jobs).map((j) => j.uses).sort();
  assert.deepEqual(called, CLASSES.called.map((n) => `./.github/workflows/${targetName(n)}`).sort());
  for (const n of CLASSES.called) {
    const wf = load(targetName(n));
    assert.deepEqual(Object.keys(wf.on).filter((e) => e !== "workflow_dispatch"), ["workflow_call"], `${n}: called only`);
    assert.equal(wf.concurrency, undefined, `${n}: shares the caller's concurrency`);
  }
});

test("agent-config's other gates select themselves by AC paths only, never by schedule or tag", () => {
  for (const n of CLASSES.active) {
    const wf = load(targetName(n));
    assert.deepEqual(Object.keys(wf.on).filter((e) => !["pull_request", "push", "workflow_dispatch"].includes(e)), [], n);
    for (const e of ["pull_request", "push"]) {
      if (!(e in wf.on)) continue;
      assert.ok(wf.on[e]?.paths?.length, `${n}: on.${e} has a path filter`);
      assert.equal(wf.on[e].tags, undefined, `${n}: no tag trigger`);
    }
  }
});

test("no agent-config workflow can publish, release or deploy until agent-config is released from here (6.3)", () => {
  const PUBLISH = /\bnpm publish\b(?![^\n]*--dry-run)|\bwrangler deploy\b(?![^\n]*--dry-run)|mcp-publisher"? publish|actions\/deploy-pages|\bgh release (create|upload|edit)|\bgit push\b|\bid-token: write/;
  for (const file of derivedFiles()) {
    const cls = classOfFile(file);
    assert.ok(cls, `${file} is classified`);
    const wf = load(file);
    if (cls !== "dispatch") {
      for (const [id, job] of Object.entries(wf.jobs)) {
        // A step only a schedule runs cannot run here: active workflows have no schedule.
        const reachable = (job.steps ?? []).filter((st) => !/^github\.event_name == 'schedule'$/.test(String(st.if ?? "")));
        const runs = reachable.map((st) => `${st.uses ?? ""}\n${st.run ?? ""}`).join("\n");
        const text = `${runs}\n${YAML.stringify({ permissions: job.permissions ?? wf.permissions ?? {} })}`.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
        assert.doesNotMatch(text, PUBLISH, `${file}/${id} publishes, so it must be dispatch-only`);
      }
      continue;
    }
    assert.deepEqual(Object.keys(wf.on), ["workflow_dispatch"], `${file}: dispatch only`);
    const dry = wf.on.workflow_dispatch.inputs.dry_run;
    assert.equal(dry.type, "boolean");
    assert.equal(dry.default, true, `${file}: a dispatch is a dry run unless said otherwise`);
    const gate = wf.jobs[GATE_JOB];
    assert.ok(gate, `${file}: the release gate`);
    assert.ok(gate.steps.some((s) => s.run === "node scripts/release-gate.mjs agent-config" && s.env?.DRY_RUN === "${{ inputs.dry_run }}"), file);
    for (const [id, job] of Object.entries(wf.jobs)) {
      if (id === GATE_JOB) continue;
      assert.ok([job.needs].flat().includes(GATE_JOB), `${file}/${id} needs the gate`);
      assert.match(String(job.if), /^\$\{\{ needs\.release-gate\.result == 'success' && !inputs\.dry_run( && \(.*\))? \}\}$/s, `${file}/${id}: ${job.if}`);
    }
  }
});

test("agent-config's diff-scoped gates resolve their base first, so a sync-line join is measured from the previous import", () => {
  for (const n of [...CLASSES.called, ...CLASSES.active]) {
    const others = Object.values(load(targetName(n)).jobs).flatMap((j) => (j.steps ?? []).filter((s) => s.name !== DIFF_BASE_STEP && !COMMIT_RANGE.test(s.run ?? "")));
    assert.doesNotMatch(YAML.stringify(others), /\$\{\{ github\.event\.pull_request\.base\.sha \}\}/, `${n}: the base SHA comes through env.CONFIG_DIFF_BASE`);
    for (const [id, job] of Object.entries(load(targetName(n)).jobs)) {
      const steps = job.steps ?? [];
      const at = steps.findIndex((s) => s.name === DIFF_BASE_STEP);
      const reads = /origin\/main|base_ref|base\.sha|merge-base|resolve_lint_scope/.test(YAML.stringify(steps));
      if (reads && !job.container && !/windows/.test(String(job["runs-on"]))) assert.ok(at > 0, `${n}/${id} reads the base but does not resolve it`);
      if (at < 0) continue;
      assert.match(steps[at - 1].uses ?? "", /^actions\/checkout@/, `${n}/${id}: right after the checkout`);
      assert.equal(steps[at].run, 'node scripts/config-diff-base.mjs --base "$PR_BASE" --branch "$PR_BRANCH" --fetch --pin');
      // A push to main after a join (the merge of a join pull request) measures
      // from the commit before the push, the same way the pull request did.
      // It never runs where its checkout did not: a PR-only checkout keeps the
      // step PR-only, or the push run has no scripts/ to start.
      const events = "github.event_name == 'pull_request' || github.event_name == 'push'";
      const checkoutIf = steps[at - 1].if;
      assert.equal(steps[at].if, checkoutIf == null ? events : `(${checkoutIf}) && (${events})`, `${n}/${id}`);
      assert.equal(steps[at].env.PR_BASE, "${{ github.event.pull_request.base.sha || github.event.before }}", `${n}/${id}`);
      assert.equal(steps[at].env.PR_BRANCH, "${{ github.base_ref || github.ref_name }}", `${n}/${id}`);
    }
  }
});

test("an agent-config job that does not check out the repository runs its shell at the workspace root", () => {
  let checked = 0;
  for (const file of derivedFiles()) {
    for (const [id, job] of Object.entries(load(file).jobs)) {
      if (job.uses || (job.steps ?? []).some((s) => /^actions\/checkout@/.test(s.uses ?? ""))) continue;
      checked += 1;
      assert.equal(job.defaults?.run?.["working-directory"], ".", `${file}/${id}: apps/agent-config does not exist without a checkout`);
    }
  }
  assert.ok(checked > 0, "the aggregate jobs (Tests result) are among them");
});

test("the commit-subject lint takes the commit range base: a pinned first-import base would lint the platform's whole history, the plain base AC's", () => {
  const steps = load(targetName("commit-subjects")).jobs.lint.steps;
  const lint = steps.find((s) => COMMIT_RANGE.test(s.run ?? ""));
  assert.equal(lint.env.BASE_SHA, "${{ env.CONFIG_COMMIT_BASE || github.event.pull_request.base.sha }}");
  const golden = steps.find((s) => /check_golden_intent/.test(s.run ?? ""));
  assert.equal(golden.env.BASE_SHA, "${{ env.CONFIG_DIFF_BASE || github.event.pull_request.base.sha }}");
});

test("the kernel-ratification step is deferred here until the cutover, and says so", () => {
  const steps = load(targetName("consistency")).jobs[Object.keys(load(targetName("consistency")).jobs)[0]].steps;
  const step = steps.find((s) => s.name === "Kernel / governance-hook edits carry a ratification artifact");
  assert.ok(step, "the step is still there, by name");
  assert.doesNotMatch(step.run, /scripts-run|tsx|\.ts\b/, "the gate is not invoked");
  assert.match(step.run, /::notice::/);
  assert.match(step.run, /road-to-agent-config-in-the-platform/);
  assert.equal(DEFERRED_STEPS[step.name].length > 0, true);
});

// Every product declares its stores; a red store check fails CI and refuses a
// release tag before any installer is built (privacy roadmap 1.4).
test("the store check runs in the platform job and in the release resolve job before the installers", () => {
  const ci = fs.readFileSync(path.join(DIR, "ci.yml"), "utf8");
  assert.ok(ci.includes("      - run: node scripts/check-stores.mjs\n"), "ci.yml platform job runs check-stores");
  const release = fs.readFileSync(path.join(DIR, "release.yml"), "utf8");
  const step = release.indexOf("      - run: node scripts/check-stores.mjs ${{ steps.v.outputs.module }}\n");
  assert.ok(step >= 0 && step < release.indexOf("\n  installers:"), "release.yml resolve job runs check-stores for the tagged module");
});

// road-to-ac-tooling-at-the-root A10/A11: the root source and secret gates run on every PR.
test("the platform job runs the root source and secret gates", () => {
  const runs = load("ci.yml").jobs.platform.steps.map((s) => s.run);
  assert.ok(runs.includes("node scripts/check-sources.mjs"), "platform job runs check-sources");
  assert.ok(runs.includes("node scripts/check-secrets.mjs"), "platform job runs check-secrets");
});

// road-to-ci-that-runs-what-changed Phase 2 / 3.1: tests by file.
test("the changes job selects tests by file on a pull request and everything otherwise", () => {
  const changes = load("ci.yml").jobs.changes;
  assert.equal(changes.outputs.tests, "${{ steps.tests.outputs.tests }}");
  const step = changes.steps.find((s) => s.id === "tests");
  assert.match(step.run, /pull_request\) node scripts\/select-tests\.mjs --base "\$PR_BASE" --head HEAD ;;/);
  assert.match(step.run, /\*\) node scripts\/select-tests\.mjs --all ;;/);
});

test("the shared packages' tests run by the package selection", () => {
  const steps = load("ci.yml").jobs.platform.steps;
  assert.ok(!steps.some((s) => /pnpm --filter "\.\/packages\/\*"/.test(s.run ?? "")), "no unconditional run of every package");
  const run = steps.find((s) => /select-tests\.mjs --run packages/.test(s.run ?? ""));
  assert.equal(run?.env?.SELECTION, "${{ toJSON(fromJSON(needs.changes.outputs.tests).packages) }}");
});

test("each product's suites run their selection, and default to all when none is passed", () => {
  const ci = load("ci.yml").jobs;
  for (const [job, product] of [["switch", "agent-switch"], ["nexus", "agent-nexus"]]) {
    assert.equal(ci[job].with.tests, `\${{ toJSON(fromJSON(needs.changes.outputs.tests)['${product}'].node) }}`);
    assert.equal(ci[job].with["gui-tests"], `\${{ toJSON(fromJSON(needs.changes.outputs.tests)['${product}'].gui) }}`);
  }
  const m = load("module-ci.yml");
  const inputs = m.on.workflow_call.inputs;
  assert.equal(inputs.tests.default, '"all"');
  assert.equal(inputs["gui-tests"].default, '"all"');
  const node = m.jobs.test.steps.find((s) => /select-tests\.mjs --run node/.test(s.run ?? ""));
  assert.equal(node?.env?.SELECTION, "${{ inputs.tests }}");
  assert.ok(!m.jobs.test.steps.some((s) => s.run === "pnpm test"), "the unit suite runs only through the selection");
  const gui = m.jobs.gui.steps.find((s) => /select-tests\.mjs --run gui/.test(s.run ?? ""));
  assert.equal(gui?.env?.SELECTION, "${{ inputs.gui-tests }}");
  assert.ok(!m.jobs.gui.steps.some((s) => s.run === "pnpm test"), "the gui suite runs only through the selection");
});

test("a coverage floor is measured only on a full suite", () => {
  const steps = load("module-ci.yml").jobs.coverage.steps;
  const cov = steps.filter((s) => s.run === "pnpm run coverage");
  assert.equal(cov.length, 2);
  assert.equal(cov[0].if, "${{ fromJSON(inputs.tests) == 'all' }}");
  assert.equal(cov[1].if, "${{ fromJSON(inputs.gui-tests) == 'all' }}");
});

test("the nightly run records failed tests and reports selection misses", () => {
  const m = load("module-ci.yml").jobs;
  const nodeRun = m.test.steps.find((s) => /select-tests\.mjs --run node/.test(s.run ?? ""));
  assert.match(nodeRun.env.JUNIT_OUT, /github\.event_name == 'schedule'/);
  assert.match(nodeRun.env.JUNIT_OUT, /matrix\.os == 'ubuntu-latest'/);
  const guiRun = m.gui.steps.find((s) => /select-tests\.mjs --run gui/.test(s.run ?? ""));
  assert.match(guiRun.env.JUNIT_OUT, /github\.event_name == 'schedule'/);
  for (const job of [m.test, m.gui]) {
    const up = job.steps.find((s) => /^actions\/upload-artifact@/.test(s.uses ?? ""));
    assert.ok(up, "an upload of the JUnit file");
    assert.match(up.if, /always\(\)/);
    assert.match(up.if, /github\.event_name == 'schedule'/);
  }
  // Both Linux legs: a test a PR skipped can fail on node 22.17 only.
  assert.match(nodeRun.env.JUNIT_OUT, /\{1\}-node-\{2\}\.xml', github\.workspace, inputs\.module, matrix\.node\)/);
  assert.doesNotMatch(nodeRun.env.JUNIT_OUT, /matrix\.node ==/);
  const result = load("ci.yml").jobs.result;
  assert.equal(result.permissions.actions, "read");
  // A number 0 is falsy in an expression (`x && 0 || 1` is 1): the depth is a string.
  assert.equal(result.steps[0].with["fetch-depth"], "${{ github.event_name == 'schedule' && '0' || '1' }}");
  assert.match(result.steps.find((s) => /selection-misses\.mjs/.test(s.run ?? "")).run, /junit\/\$p-node-\*\.xml/);
  const verdict = result.steps.findIndex((s) => /--verdict/.test(s.run ?? ""));
  const report = result.steps.findIndex((s) => /selection-misses\.mjs/.test(s.run ?? ""));
  assert.ok(report > verdict, "the report comes after the verdict");
  assert.match(result.steps[report].if, /always\(\) && github\.event_name == 'schedule'/);
});

test("the voice rows build the release ear and run the no-audio watcher against it on both OSes", () => {
  const voice = load("module-ci.yml").jobs.voice;
  assert.deepEqual(voice.strategy.matrix.os, ["ubuntu-latest", "windows-latest"]);
  const steps = voice.steps;
  const build = steps.findIndex((s) => s.run === "cargo build --release --manifest-path voice/Cargo.toml");
  assert.ok(build >= 0, "a release build of the ear");
  assert.equal(steps[build].if, undefined, "on every row, not only Windows");
  const node = steps.findIndex((s) => /^actions\/setup-node@/.test(s.uses ?? ""));
  assert.equal(steps[node]?.with?.["node-version-file"], ".node-version");
  assert.equal(steps[node].if, undefined, "node is set up on every row");
  const watch = steps.findIndex((s) => s.run === "node --test voice/watch/no-audio.test.mjs");
  assert.ok(watch > build && watch > node, "the watcher runs after the build, on node");
  assert.equal(steps[watch].if, undefined);
  // The rows run when the voice folder changes, and the watcher lives in it.
  assert.match(fs.readFileSync(path.join(DIR, "ci.yml"), "utf8"), /\^\(apps\/agent-nexus\/voice\//);
  assert.ok(load("ci.yml").jobs.result.needs.includes("nexus"), "a red voice row fails Platform result");
});

test("the git lock watch: pinned actions, a weekly run over three gits, and a released git's 'no' turns the run red", async (t) => {
  const { spawnSync } = await import("node:child_process");
  const os = await import("node:os");
  const wf = load("git-lock-versions.yml");
  assert.match(wf.on.schedule[0].cron, /^\S+ \S+ \* \* [0-6]$/, "weekly");
  assert.ok("workflow_dispatch" in wf.on);
  const job = wf.jobs.locks;
  assert.deepEqual(job.strategy.matrix.git, ["runner", "latest-tag", "master"]);
  for (const s of job.steps.filter((s) => s.uses)) assert.match(s.uses, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, `${s.uses}: pinned by SHA`);
  const close = job.steps.find((s) => /closing row/i.test(s.name ?? ""));
  assert.ok(close, "a step that flags env-repository 5.5f's closing row");
  assert.equal(close.if, "always()");
  assert.equal(close.env.WHICH, "${{ matrix.git }}");
  assert.doesNotMatch(close.run, /\$\{\{/, "the script reads its inputs from the environment");
  // The step runs under bash on ubuntu; a test host without bash keeps the pins above and skips running it.
  if (spawnSync("bash", ["-c", "true"]).status !== 0) return t.skip("no bash on PATH");
  const run =(which, report) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lock-watch-"));
    try {
      if (report !== undefined) fs.writeFileSync(path.join(dir, `locks-${which}.md`), `| case |\n\n${report}\n`);
      const r = spawnSync("bash", ["-e", "-o", "pipefail", "-c", close.run], { cwd: dir, encoding: "utf8", env: { ...process.env, WHICH: which, GITHUB_STEP_SUMMARY: path.join(dir, "summary.md") } });
      return { status: r.status, out: r.stdout + r.stderr };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const no = "absolute lock rename/unlink after swap: no, git 2.60.0";
  for (const which of ["latest-tag", "runner"]) {
    const r = run(which, no);
    assert.equal(r.status, 1, `${which}: a released git without the absolute call closes 5.5f, so the run says so`);
    assert.match(r.out, /::error::.*5\.5f/);
  }
  const master = run("master", no);
  assert.equal(master.status, 0, "master is not a release: a notice, not a red run");
  assert.match(master.out, /::notice::.*5\.5f/);
  assert.equal(run("latest-tag", "absolute lock rename/unlink after swap: yes, git 2.56.1").status, 0);
  assert.equal(run("latest-tag", "absolute lock rename/unlink after swap: unmeasured (a), git 2.56.1").status, 0, "an incomplete run is already red from the probe step");
  assert.equal(run("latest-tag", undefined).status, 0, "no report: the probe step already failed");
});
