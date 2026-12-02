#!/usr/bin/env node
// agent-config's workflows, run from the platform root (road-to-agent-config-in-
// the-platform 4.5). GitHub reads workflows at the repository root only, so each
// of AC's workflow files, which arrive inert under apps/agent-config/.github/
// workflows/ with every catch-up, is derived into .github/workflows/config-<name>.yml.
//
//   node scripts/port-config-workflows.mjs           # exit 1 when a derived file differs
//   node scripts/port-config-workflows.mjs --write   # write them
//
// Every derived workflow runs in apps/agent-config, its path filters and file
// arguments name apps/agent-config/..., and it falls in one of three classes:
//   called    AC's required checks; ci.yml runs them through config-ci.yml when
//             agent-config is selected, so they report into "Platform result".
//   active    AC's other pull-request gates, selected by their own path filters
//             as in AC (D4); no schedule, no merge queue.
//   dispatch  release, publish, deploy, measurement, or anything needing secrets
//             the platform does not have: workflow_dispatch only, and every job
//             waits for a gate that refuses unless dry_run is false and the
//             registry no longer names another repository as agent-config's
//             publisher (`releasedFrom`, until 6.3). A dry run runs no job.
//
// In called and active workflows, every job that measures against the pull
// request's base first runs scripts/config-diff-base.mjs (DIFF_BASE_STEP): on a
// pull request that carries a sync-line join or catch-up it pins origin/main
// and the base SHA to the previous import, so the files the import brings do
// not count as new; the base SHA reaches AC's steps as env.CONFIG_DIFF_BASE.
// A push to main runs it as well, from the commit before the push, so the merge
// of such a pull request is measured the way the pull request was.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import YAML, { isMap, isScalar, isSeq } from "yaml";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DIR = "apps/agent-config";
const SOURCE = `${DIR}/.github/workflows`;
const TARGET = ".github/workflows";
export const PREFIX = "config-";
export const ACTION = { from: "./.github/actions/setup-task", to: "./.github/actions/config-setup-task" };

export const CLASSES = {
  called: ["commit-subjects", "consistency", "standing-payload-delta", "tests"],
  active: [
    "consumer-matrix",
    "evaluator-umbrella",
    "glama-mcp-smoke",
    "nested-layout",
    "no-python-in-src",
    "pr-metadata-sources",
    "proof-demo",
    "rule-backstops",
    "skill-lint",
    "smoke",
    "smoke-public-install",
  ],
  dispatch: [
    "adoption-snapshot",
    "bench-drift",
    "check-visibility-drift",
    "ci-time-to-green",
    "cloud-release",
    "cross-model-canary",
    "deploy-mcp-worker",
    "deploy-site",
    "description-route",
    "gate-canary",
    "host-docs-digest",
    "publish-npm",
    "release",
    "release-adjacent-health",
    "release-drift",
    "release-guard",
    "release-validation",
    "risk-class-drift",
    "self-review-gate",
    "site",
    "source-surface-sweep",
    "sync-visibility",
  ],
};
export const GATE_JOB = "release-gate";
/** Gates over the pull request's commit range, not over a diff. */
export const COMMIT_RANGE = /\blint_commit_subjects\b/;
export const DIFF_BASE_STEP = "agent-config diff base (sync-line joins)";
/**
 * AC steps that do not run here until the cutover, by step name, with the
 * reason. Owner decision 2026-12-01: check_kernel_edit_ratified takes its digest
 * over a commit and refuses a package that is not the git top level. Until
 * AC's repository stops being the only writer (6.2) it keeps running there in
 * full; teaching it the subfolder is a governance change that must land in AC,
 * ratified, before 6.2 (road-to-agent-config-in-the-platform 6.0).
 */
export const DEFERRED_STEPS = {
  "Kernel / governance-hook edits carry a ratification artifact":
    "check_kernel_edit_ratified needs the package at the git top level; it runs in event4u-app/agent-config until the cutover, see agents/roadmaps/road-to-agent-config-in-the-platform.md 6.0",
};
const BASE_SHA = "${{ github.event.pull_request.base.sha }}";
const PINNED_BASE_SHA = "${{ env.CONFIG_DIFF_BASE || github.event.pull_request.base.sha }}";
const RANGE_BASE_SHA = "${{ env.CONFIG_COMMIT_BASE || github.event.pull_request.base.sha }}";
/** A job that measures against the pull request's base. */
const DIFF_SCOPED = /base\.sha|base_ref|base\.ref|origin\/main|merge-base|--base\b|--baseline\b|resolve_lint_scope|fetch-depth: 0/;

/**
 * The step that resolves the base of a pull request that carries a sync-line
 * join or catch-up (scripts/config-diff-base.mjs): there, AC's diff-scoped
 * gates measure from the previous import, not from a base without it, so the
 * files the import brings do not all count as new. An ordinary pull request
 * changes nothing.
 */
function diffBaseStep(doc, checkoutIf) {
  // A push runs it too: the merge of a join pull request lands on main as a
  // join, and measured from the commit before it every imported file is new.
  // Never where its checkout did not run: a PR-only checkout leaves a push
  // run without scripts/ to start.
  const events = "github.event_name == 'pull_request' || github.event_name == 'push'";
  return doc.createNode({
    name: DIFF_BASE_STEP,
    if: checkoutIf == null ? events : `(${unwrap(String(checkoutIf))}) && (${events})`,
    "working-directory": ".",
    env: { PR_BASE: "${{ github.event.pull_request.base.sha || github.event.before }}", PR_BRANCH: "${{ github.base_ref || github.ref_name }}" },
    run: 'node scripts/config-diff-base.mjs --base "$PR_BASE" --branch "$PR_BRANCH" --fetch --pin',
  });
}

export const classOf = (name) => Object.entries(CLASSES).find(([, names]) => names.includes(name))?.[0];

/** A path relative to AC's package root, as the platform root names it. */
export function prefixPath(p) {
  if (p.startsWith("!")) return `!${prefixPath(p.slice(1))}`;
  if (p === ".github/workflows/**") return `${TARGET}/${PREFIX}*.yml`;
  const workflow = /^\.github\/workflows\/([^/]+)\.ya?ml$/.exec(p);
  if (workflow) return `${TARGET}/${PREFIX}${workflow[1]}.yml`;
  if (p === ".github/actions/setup-task/**") return ".github/actions/config-setup-task/**";
  if (p === "." || p === "./") return DIR;
  return `${DIR}/${p.replace(/^\.\//, "")}`;
}

/** A file argument of an action (upload path, cache path, lockfile), as the
 *  root names it; absolute and runner-temp paths stay. */
function prefixFileArg(p) {
  const t = p.trim();
  if (!t || t.startsWith("/") || t.startsWith("~") || (t.startsWith("$") && !t.startsWith("${{ steps."))) return p;
  if (/^\$\{\{\s*(runner|github\.workspace)/.test(t)) return p;
  return prefixPath(t);
}

const lines = (s) => s.split("\n").map((l) => (l.trim() ? prefixFileArg(l) : l)).join("\n");

/** `git diff` reports root-relative paths, AC's scripts read package-relative
 *  ones; a path built on the workspace means AC's package root. */
export function relativeGitDiff(script) {
  return script
    .split("\n")
    .map((l) => (l.trim().startsWith("#") || /git diff --relative\b/.test(l) ? l : l.replace(/\bgit diff (?=[-"'$])/g, "git diff --relative ")))
    .map(inWorkspace)
    .join("\n");
}

const inWorkspace = (s) => s.replace(/(\$GITHUB_WORKSPACE|\$\{GITHUB_WORKSPACE\}|\$\{\{ github\.workspace \}\})\/(?!apps\/agent-config\b)/g, `$1/${DIR}/`);

function setScalar(map, key, value) {
  const node = map.get(key, true);
  if (isScalar(node)) node.value = value;
  else map.set(key, value);
}

/** Puts `key` before `before` in a map (new keys land at the end otherwise). */
function moveBefore(map, key, before) {
  const keyOf = (p) => (isScalar(p.key) ? p.key.value : p.key);
  const i = map.items.findIndex((p) => keyOf(p) === key);
  const j = map.items.findIndex((p) => keyOf(p) === before);
  if (i < 0 || j < 0 || i < j) return;
  const [pair] = map.items.splice(i, 1);
  map.items.splice(j, 0, pair);
}

const unwrap = (expr) => String(expr).trim().replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, "$1");

function prefixPaths(doc, trigger) {
  for (const key of ["paths", "paths-ignore"]) {
    const seq = doc.getIn(["on", trigger, key], true);
    if (!isSeq(seq)) continue;
    for (const item of seq.items) if (isScalar(item)) item.value = prefixPath(String(item.value));
  }
}

function triggers(doc, name, cls) {
  const on = doc.get("on", true);
  if (cls === "called") {
    const dispatch = isMap(on) && on.has("workflow_dispatch");
    const next = doc.createNode(dispatch ? { workflow_call: {}, workflow_dispatch: {} } : { workflow_call: {} });
    next.commentBefore = ` Called by config-ci.yml (ci.yml, job "config") when agent-config is selected.`;
    doc.set("on", next);
    doc.delete("concurrency"); // a called workflow shares the caller's group
    return;
  }
  if (cls === "dispatch") {
    const inputs = on?.getIn?.(["workflow_dispatch", "inputs"], true);
    const next = doc.createNode({ workflow_dispatch: { inputs: {} } });
    const nextInputs = next.getIn(["workflow_dispatch", "inputs"], true);
    if (isMap(inputs)) for (const pair of inputs.items) nextInputs.items.push(pair);
    nextInputs.set("dry_run", doc.createNode({ description: "Run no job (agent-config is still released from event4u-app/agent-config)", type: "boolean", default: true }));
    next.commentBefore = ` Dispatch only until agent-config is released from here (roadmap 6.3); see scripts/port-config-workflows.mjs.`;
    doc.set("on", next);
    return;
  }
  // active
  for (const t of ["schedule", "merge_group", "release", "workflow_run"]) on.delete(t);
  for (const t of ["pull_request", "push"]) {
    if (!on.has(t)) continue;
    let filter = on.get(t, true);
    if (!isMap(filter)) {
      filter = doc.createNode({});
      on.set(t, filter);
    }
    filter.delete("tags");
    if (!filter.has("paths") && !filter.has("paths-ignore")) filter.set("paths", doc.createNode([`${DIR}/**`, `${TARGET}/${PREFIX}${name}.yml`]));
    prefixPaths(doc, t);
  }
}

function gateJob(doc) {
  const job = doc.createNode({
    name: "release gate",
    "runs-on": "ubuntu-latest",
    defaults: { run: { "working-directory": "." } },
    steps: [
      { uses: "actions/checkout@v4", with: { "persist-credentials": false } },
      { uses: "actions/setup-node@v4", with: { "node-version-file": ".node-version" } },
      { run: "node scripts/release-gate.mjs agent-config", env: { DRY_RUN: "${{ inputs.dry_run }}" } },
    ],
  });
  job.commentBefore = " Refuses a real run while another repository releases agent-config.";
  return job;
}

function steps(job) {
  const seq = job.get("steps", true);
  if (!isSeq(seq)) return;
  for (const step of seq.items) {
    if (!isMap(step)) continue;
    const deferred = DEFERRED_STEPS[String(step.get("name") ?? "")];
    if (deferred) {
      step.set("run", `echo "::notice::Not run in the platform until the cutover: ${deferred}"`);
      step.delete("env");
      continue;
    }
    const uses = String(step.get("uses") ?? "");
    const wd = step.get("working-directory");
    if (typeof wd === "string" && !wd.startsWith("/") && !wd.includes("${{")) setScalar(step, "working-directory", prefixPath(wd));
    // A commit-range gate judges the pull request's own commits: from the
    // pinned base of a first import its range would be the platform's whole
    // history, and from the plain base it would be AC's whole history, so it
    // takes the commit range base (the base plus AC's old tip).
    const commitRange = COMMIT_RANGE.test(String(step.get("run") ?? ""));
    const to = commitRange ? RANGE_BASE_SHA : PINNED_BASE_SHA;
    const node = step.get("run", true);
    if (isScalar(node) && typeof node.value === "string" && node.value.includes(BASE_SHA)) node.value = node.value.split(BASE_SHA).join(to);
    for (const key of ["env", "with"]) {
      const map = step.get(key, true);
      if (isMap(map)) for (const pair of map.items) if (isScalar(pair.value) && pair.value.value === BASE_SHA) pair.value.value = to;
    }
    const run = step.get("run", true);
    if (isScalar(run) && typeof run.value === "string" && relativeGitDiff(run.value) !== run.value) run.value = relativeGitDiff(run.value);
    const env = step.get("env", true);
    if (isMap(env)) for (const pair of env.items) if (isScalar(pair.value) && typeof pair.value.value === "string" && inWorkspace(pair.value.value) !== pair.value.value) pair.value.value = inWorkspace(pair.value.value);
    if (uses === ACTION.from || uses.startsWith(`${ACTION.from}@`)) setScalar(step, "uses", ACTION.to);
    const w = step.get("with", true);
    if (!isMap(w)) continue;
    if (/^actions\/setup-node@/.test(uses) && w.has("cache")) {
      const dep = w.get("cache-dependency-path", true);
      if (isScalar(dep)) dep.value = lines(String(dep.value));
      else w.set("cache-dependency-path", `${DIR}/package-lock.json`);
    }
    if (/^actions\/(upload-artifact|upload-pages-artifact|cache|cache\/(save|restore))@/.test(uses)) {
      const p = w.get("path", true);
      if (isScalar(p)) p.value = lines(String(p.value));
    }
  }
}

/** The derived workflow for one of AC's workflow files. */
export function port(name, source) {
  const cls = classOf(name);
  if (!cls) throw new Error(`${name}.yml is not classified: add it to CLASSES in scripts/port-config-workflows.mjs`);
  const doc = YAML.parseDocument(source, { keepSourceTokens: false });
  if (doc.errors.length) throw new Error(`${name}.yml: ${doc.errors[0].message}`);

  const title = doc.get("name");
  doc.set("name", `agent-config · ${title ?? name}`);
  triggers(doc, name, cls);

  let defaults = doc.get("defaults", true);
  if (!isMap(defaults)) {
    defaults = doc.createNode({});
    doc.set("defaults", defaults);
  }
  let run = defaults.get("run", true);
  if (!isMap(run)) {
    run = doc.createNode({});
    defaults.set("run", run);
  }
  const wd = run.get("working-directory");
  run.set("working-directory", typeof wd === "string" ? prefixPath(wd) : DIR);
  moveBefore(doc.contents, "defaults", "jobs");

  const jobs = doc.get("jobs", true);
  for (const pair of jobs.items) {
    const job = pair.value;
    const jobRun = job.getIn(["defaults", "run"], true);
    const jobWd = isMap(jobRun) ? jobRun.get("working-directory") : undefined;
    if (typeof jobWd === "string" && !jobWd.includes("${{")) jobRun.set("working-directory", prefixPath(jobWd));
    steps(job);
    // A job that never checks out the repository (an aggregate such as
    // "Tests result", a reusable-workflow call) has no apps/agent-config to
    // start a shell in: it runs at the workspace root.
    const checksOut = isSeq(job.get("steps", true)) && job.get("steps", true).items.some((st) => isMap(st) && /^actions\/checkout@/.test(String(st.get("uses") ?? "")));
    if (!checksOut && !job.has("uses") && typeof jobWd !== "string") {
      if (isMap(job.get("defaults", true))) job.setIn(["defaults", "run", "working-directory"], ".");
      else job.set("defaults", doc.createNode({ run: { "working-directory": "." } }));
      moveBefore(job, "defaults", "steps");
    }
    if (cls !== "dispatch" && !job.has("container") && !/windows/.test(String(job.get("runs-on"))) && DIFF_SCOPED.test(YAML.stringify(job))) {
      const seq = job.get("steps", true);
      const at = isSeq(seq) ? seq.items.findIndex((st) => isMap(st) && /^actions\/checkout@/.test(String(st.get("uses") ?? ""))) : -1;
      if (at >= 0) seq.items.splice(at + 1, 0, diffBaseStep(doc, seq.items[at].get("if")));
    }
    if (cls !== "dispatch") continue;
    const needs = job.get("needs");
    job.set("needs", doc.createNode([GATE_JOB, ...(needs == null ? [] : Array.isArray(needs) ? needs : typeof needs === "string" ? [needs] : needs.toJSON?.() ?? [])]));
    const own = job.get("if");
    const guard = `needs.${GATE_JOB}.result == 'success' && !inputs.dry_run`;
    job.set("if", `\${{ ${guard}${own == null ? "" : ` && (${unwrap(own)})`} }}`);
    moveBefore(job, "needs", "runs-on");
    moveBefore(job, "if", "runs-on");
  }
  if (cls === "dispatch") jobs.items.unshift(doc.createPair(GATE_JOB, gateJob(doc)));

  const header =
    ` Derived from ${SOURCE}/${name}.yml by scripts/port-config-workflows.mjs (${cls}).\n` +
    ` Do not edit: change the source in event4u-app/agent-config, catch it up\n` +
    ` (scripts/sync-line.mjs --line config), then run the port with --write.`;
  doc.commentBefore = doc.commentBefore ? `${header}\n\n${doc.commentBefore}` : header;
  return doc.toString({ lineWidth: 0, minContentWidth: 0, flowCollectionPadding: false });
}

export const targetName = (name) => `${PREFIX}${name}.yml`;

/** source name → derived text, for every workflow AC tracks. */
export function portAll(root = ROOT) {
  const dir = path.join(root, SOURCE);
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => f.replace(/\.ya?ml$/, "")).sort() : [];
  const known = Object.values(CLASSES).flat();
  const gone = known.filter((n) => !names.includes(n));
  if (names.length && gone.length) throw new Error(`classified but gone from ${SOURCE}: ${gone.join(", ")}`);
  return Object.fromEntries(names.map((n) => [n, port(n, fs.readFileSync(path.join(dir, `${n}.yml`), "utf8"))]));
}

/** The composite action AC's workflows use, copied beside the platform's. */
export const actionCopy = (root = ROOT) => ({
  from: path.join(root, DIR, ".github/actions/setup-task/action.yml"),
  to: path.join(root, ".github/actions/config-setup-task/action.yml"),
});

function main(argv) {
  const write = argv.includes("--write");
  const derived = portAll();
  const stale = [];
  const expected = new Set();
  for (const [name, text] of Object.entries(derived)) {
    const file = path.join(ROOT, TARGET, targetName(name));
    expected.add(targetName(name));
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) continue;
    stale.push(targetName(name));
    if (write) fs.writeFileSync(file, text);
  }
  const { from, to } = actionCopy();
  if (fs.existsSync(from) && (!fs.existsSync(to) || fs.readFileSync(to, "utf8") !== fs.readFileSync(from, "utf8"))) {
    stale.push(path.relative(ROOT, to));
    if (write) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  }
  const orphans = fs.readdirSync(path.join(ROOT, TARGET)).filter((f) => f.startsWith(PREFIX) && f !== "config-ci.yml" && !expected.has(f));
  for (const f of orphans) {
    stale.push(`${TARGET}/${f} (no source)`);
    if (write) fs.rmSync(path.join(ROOT, TARGET, f));
  }
  if (!stale.length) {
    console.log(`config workflows: ${expected.size} derived, all current`);
    return 0;
  }
  console.log(`config workflows: ${write ? "wrote" : "out of date"}: ${stale.join(", ")}`);
  return write ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
