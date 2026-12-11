/**
 * Apply a move with its references (road-to-a-project-tree-that-keeps-its-references 4.2, 4.4):
 * a busy checkout is refused first (R5); the plan is computed again and bound to the preview the
 * person saw (R12: anything changed since is `stale-plan`, AC4) — once more after approved
 * before-checks ran, so what they changed is stale too — applied only where R9's gate is open
 * (./apply-gate.ts), and written as ONE
 * journal entry (./ops.ts `moveWith`, R7) that `files undo` reverses item by item. Git's index is
 * never touched (R6). Afterwards a built-in check (R10, runs no project code) reads every written
 * script again and resolves each applied import specifier; approved project checks run only on
 * request (./checks.ts).
 * Contract: docs/contracts/files.md "Move apply".
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { FileSettings } from "./apply-gate.js";
import { type CheckOutcome, type CheckResult, compareChecks, type Runner, runChecks } from "./checks.js";
import { movePlan } from "./move-plan.js";
import type { MoveEdit } from "./move-plan-types.js";
import { busy, type FileWrite, moveWith, type OpsDeps } from "./ops.js";
import { FileRefused, isInside, isSecretName, resolveIn } from "./paths.js";
import type { Ref, RefKind } from "./refs-types.js";
import { parseJsonc, pathsMatches, probes, specifiersOf, TS_SOURCE } from "./refs-ts.js";

export interface MoveApplyOptions {
  /** The root `to` is below; the first root when absent. */
  toRoot?: string;
  /** The preview's `binding.token` (or `binding.hash`): required. */
  binding: string;
  /** Edit ids to apply besides the preselected (`exact`) ones. */
  select?: readonly number[];
  /** Preselected edit ids to leave. */
  unselect?: readonly number[];
  settings: FileSettings;
  /** Roots the person works in (the `--root`s and `--to-root`); an edit elsewhere (`--members`) is not applied. */
  editableRoots: readonly string[];
  anyway?: boolean;
  limit?: number;
  deadlineMs?: number;
  /** Run the approved checks of the edited roots before and after (./checks.ts; never an unapproved command). */
  checks?: { file: string; runner?: Runner; timeoutMs?: number };
}

export interface CheckFailure {
  root: string;
  path: string;
  line: number;
  specifier: string;
  reason: string;
}

export interface MoveApplyResult {
  ok: true;
  entry: string;
  moved: { root: string; path: string; toRoot: string; to: string };
  applied: number[];
  notApplied: { id: number; root: string; path: string; reason: string }[];
  unresolved: Ref[];
  builtinCheck: { ok: boolean; failures: CheckFailure[] };
  checks?: { root: string; command: string; outcome: CheckOutcome; before: CheckResult | null; after: CheckResult }[];
  /** The move is applied (see `entry`); a check after it failed with this error. */
  checksError?: string;
}

const SPECIFIER_KINDS = new Set<string>(["ts-import", "ts-reexport", "ts-require", "ts-dynamic-import", "ts-mock"] satisfies RefKind[]);
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

/** The edits to apply: the preselected ones, plus `select`, minus `unselect`. Unknown, locked or text-less ids are `bad-select`. Pure. */
export function chooseEdits(edits: readonly MoveEdit[], select: readonly number[] = [], unselect: readonly number[] = []): MoveEdit[] {
  const byId = new Map(edits.map((e) => [e.id, e]));
  for (const id of [...select, ...unselect]) if (!byId.has(id)) throw new FileRefused("bad-select", `no edit ${id} in this plan`);
  for (const id of select) {
    const e = byId.get(id)!;
    if (e.locked) throw new FileRefused("bad-select", `edit ${id} (${e.path}:${e.line}) is stored data: shown, never edited`);
    if (e.after === null) throw new FileRefused("bad-select", `edit ${id} (${e.path}:${e.line}) has no new text${e.reason ? `: ${e.reason}` : ""}`);
  }
  const on = new Set(select);
  const off = new Set(unselect);
  return edits.filter((e) => (e.selected || on.has(e.id)) && !off.has(e.id) && !e.locked && e.after !== null);
}

/** `text` with `edits` applied bottom-up, every line ending (CRLF, CR, LF) and a BOM kept. Each `before` must stand exactly where the plan says. */
export function applyToText(text: string, edits: readonly MoveEdit[], name: string): string {
  const parts = text.split(/(\r\n|\r|\n)/);
  const stale = (e: MoveEdit, why: string) => new FileRefused("stale-plan", `the plan is stale: ${name}:${e.line} ${why}; preview again`);
  const sorted = [...edits].sort((a, b) => b.line - a.line || b.column - a.column);
  let lastLine = -1;
  let lastStart = Infinity;
  for (const e of sorted) {
    const i = (e.line - 1) * 2;
    if (e.line < 1 || i >= parts.length) throw stale(e, "is past the end of the file");
    const l = parts[i];
    const start = e.column - 1;
    if (e.line !== lastLine) lastStart = Infinity;
    if (e.insert) {
      if (start !== l.length) throw stale(e, "does not end where it did");
      parts[i] = l + e.after!;
    } else {
      if (l.slice(start, start + e.before.length) !== e.before) throw stale(e, `no longer holds ${JSON.stringify(e.before)} at column ${e.column}`);
      if (start + e.before.length > lastStart) throw stale(e, "has overlapping edits");
      parts[i] = l.slice(0, start) + e.after! + l.slice(start + e.before.length);
    }
    lastLine = e.line;
    lastStart = start;
  }
  return parts.join("");
}

// ---- resolving a specifier the way TypeScript does (relative, `paths`, `baseUrl`), reading no project code ----

interface Cfg {
  baseUrl: string | null;
  paths: { pattern: string; subs: string[] }[] | null;
  pathsBase: string | null;
}

const isFileIn = (roots: readonly string[], p: string) => {
  if (!roots.some((r) => isInside(r, p))) return false;
  try {
    return fs.lstatSync(p).isFile();
  } catch {
    return false;
  }
};

/** Set when a config the resolver would read was skipped (it lies outside every root by its real path). */
export interface ResolveTrace {
  skipped: boolean;
}

/** `abs` by its real path inside a root: a config read through a linked folder that leaves the checkout is not. */
const confined = (roots: readonly string[], abs: string): boolean => {
  try {
    const real = fs.realpathSync.native(abs);
    return roots.some((r) => isInside(r, real));
  } catch {
    return false;
  }
};

function loadCfg(roots: readonly string[], abs: string, trace: ResolveTrace, depth = 0): Cfg | null {
  if (depth > 8 || isSecretName(path.basename(abs))) return null;
  if (!confined(roots, abs)) {
    trace.skipped = true;
    return null;
  }
  let j: { extends?: unknown; compilerOptions?: { baseUrl?: unknown; paths?: unknown } } | null;
  try {
    j = parseJsonc(fs.readFileSync(abs, "utf8")) as typeof j;
  } catch {
    return null;
  }
  const dir = path.dirname(abs);
  let base: Cfg | null = null;
  for (const ext of (Array.isArray(j?.extends) ? j!.extends : [j?.extends]).filter((x): x is string => typeof x === "string" && x.startsWith("."))) {
    const p = path.resolve(dir, ext);
    const at = isFileIn(roots, p) ? p : isFileIn(roots, `${p}.json`) ? `${p}.json` : null;
    if (at) base = loadCfg(roots, at, trace, depth + 1) ?? base;
  }
  const co = j?.compilerOptions ?? {};
  const baseUrl = typeof co.baseUrl === "string" ? path.resolve(dir, co.baseUrl) : (base?.baseUrl ?? null);
  let paths = base?.paths ?? null;
  let pathsDir = base?.pathsBase ?? null;
  if (co.paths && typeof co.paths === "object") {
    paths = Object.entries(co.paths as Record<string, unknown>).map(([pattern, subs]) => ({ pattern, subs: (Array.isArray(subs) ? subs : []).filter((s): s is string => typeof s === "string") }));
    pathsDir = dir;
  }
  return { baseUrl, paths, pathsBase: baseUrl ?? pathsDir };
}

/** The file `spec` reaches from `importer`, or null. Every config read is confined by real path; one that is not sets `trace.skipped`. */
export function resolveSpecifier(roots: readonly string[], importer: string, spec: string, trace: ResolveTrace = { skipped: false }): string | null {
  const fromTs = TS_SOURCE.test(importer);
  const pick = (b: string) => probes(b, path.join, fromTs).find((p) => isFileIn(roots, p)) ?? null;
  if (spec === "." || spec === ".." || spec.startsWith("./") || spec.startsWith("../")) return pick(path.resolve(path.dirname(importer), spec));
  if (spec.startsWith("/") || /^[a-z]+:/i.test(spec)) return null;
  const root = [...roots].sort((a, b) => b.length - a.length).find((r) => isInside(r, importer));
  if (!root) return null;
  let cfg: Cfg | null = null;
  for (let d = path.dirname(importer); isInside(root, d); d = path.dirname(d)) {
    const hit = ["tsconfig.json", "jsconfig.json"].map((n) => path.join(d, n)).find((p) => isFileIn(roots, p));
    if (hit) {
      cfg = loadCfg(roots, hit, trace);
      break;
    }
    if (d === root) break;
  }
  if (!cfg) return null;
  if (cfg.paths && cfg.pathsBase) {
    const hits = pathsMatches(cfg.paths, spec);
    if (hits.length) {
      for (const s of hits[0].p.subs) {
        const r = pick(path.resolve(cfg.pathsBase, s.replace("*", hits[0].star)));
        if (r) return r;
      }
      return null;
    }
  }
  return cfg.baseUrl ? pick(path.resolve(cfg.baseUrl, spec)) : null;
}

/** R10's built-in check: each specifier is found on its line and resolves to the file expected. Failures are listed, never thrown. */
export function checkSpecifiers(roots: readonly string[], items: readonly { root: string; path: string; line: number; specifier: string; expect: string }[]): { ok: boolean; failures: CheckFailure[] } {
  const failures: CheckFailure[] = [];
  const texts = new Map<string, string | null>();
  for (const it of items) {
    const abs = path.join(it.root, ...it.path.split("/"));
    if (!texts.has(abs)) {
      try {
        texts.set(abs, fs.readFileSync(abs, "utf8"));
      } catch {
        texts.set(abs, null);
      }
    }
    const fail = (reason: string) => failures.push({ root: it.root, path: it.path, line: it.line, specifier: it.specifier, reason });
    const text = texts.get(abs);
    if (text === null || text === undefined) {
      fail("the file could not be read again");
      continue;
    }
    const starts = [0];
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      if (ch === 13 && text.charCodeAt(i + 1) === 10) continue;
      if (ch === 10 || ch === 13) starts.push(i + 1);
    }
    const lineOf = (at: number) => {
      let k = starts.length - 1;
      while (k > 0 && starts[k] > at) k--;
      return k + 1;
    };
    if (!specifiersOf(text).some((s) => s.spec === it.specifier && lineOf(s.at) === it.line)) {
      fail("the specifier was not found on its line after the write");
      continue;
    }
    const trace = { skipped: false };
    const hit = resolveSpecifier(roots, abs, it.specifier, trace);
    if (trace.skipped) fail("not checked: it resolves through a tsconfig outside the checkout (a linked folder), which is not read");
    else if (hit === null) fail("it resolves to no file");
    else if (hit !== it.expect) fail(`it resolves to ${path.relative(it.root, hit).split(path.sep).join("/")}, not to the file it named before the move`);
  }
  return { ok: failures.length === 0, failures };
}

/** A file's new bytes: `edits` applied to its text (./applyToText). A file that is not UTF-8 text throughout is never rewritten. */
export function rewriteFile(buf: Buffer, edits: readonly MoveEdit[], name: string): Buffer {
  const text = buf.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(buf)) throw new FileRefused("conflict", `${name} is not UTF-8 text; it is not rewritten (edit it by hand)`, { path: name });
  return Buffer.from(applyToText(text, edits, name), "utf8");
}

type Expected = { root: string; path: string; line: number; specifier: string; expect: string };

/**
 * What each applied specifier must reach afterwards: the file its old text reached, where that file is after the
 * move. An applied import whose old resolution cannot be reproduced is listed in `unchecked`, never dropped.
 */
export function expectedSpecifiers(roots: readonly string[], apply: readonly MoveEdit[], fromAbs: string, toRoot: string, toAbs: string): { items: Expected[]; unchecked: CheckFailure[] } {
  const items: Expected[] = [];
  const unchecked: CheckFailure[] = [];
  for (const e of apply) {
    if (!SPECIFIER_KINDS.has(e.kind) || e.insert) continue;
    const moved = e.newPath !== undefined;
    const at = { root: moved ? toRoot : e.root, path: moved ? e.newPath! : e.path, line: e.line, specifier: e.after! };
    const trace = { skipped: false };
    const hit = resolveSpecifier(roots, path.join(e.root, ...e.path.split("/")), e.before, trace);
    if (!hit || trace.skipped) {
      unchecked.push({ ...at, reason: `could not check: the old specifier ${e.before} ${trace.skipped ? "resolves through a tsconfig outside the checkout, which is not read" : "resolves to no file the check can find"}` });
      continue;
    }
    items.push({ ...at, expect: hit === fromAbs ? toAbs : hit });
  }
  return { items, unchecked };
}

/** Apply the move of one file with the chosen edits of its plan. See the module comment. */
export function moveApply(deps: OpsDeps, roots: readonly string[], from: string, to: string, opts: MoveApplyOptions): MoveApplyResult {
  if (typeof opts.binding !== "string" || !opts.binding) throw new FileRefused("bad-binding", "apply needs the preview's --binding");
  // R5 first: a checkout a live session works in is refused before anything runs, a check included.
  if (!roots[0]) throw new FileRefused("bad-root", "a move needs a root");
  busy(deps, [...new Set([roots[0], opts.toRoot ?? roots[0], ...opts.editableRoots])], !!opts.anyway);
  const planNow = () => {
    const plan = movePlan(roots, from, to, { toRoot: opts.toRoot, binding: opts.binding, settings: opts.settings, limit: opts.limit, deadlineMs: opts.deadlineMs });
    if (!plan.gate.apply) throw new FileRefused("gate", plan.gate.reason);
    const chosen = chooseEdits(plan.groups.flatMap((g) => g.edits), opts.select, opts.unselect);
    const editable = new Set([plan.from.root, ...opts.editableRoots]);
    return { plan, chosen, apply: chosen.filter((e) => editable.has(e.root)), editable };
  };
  // The binding is checked before the checks run (a stale or closed plan runs no project code) and again after
  // them: whatever a before-check changed — a commit, a manifest, a touched file — is `stale-plan`.
  const first = planNow();
  const checkRoots = [...new Set([first.plan.from.root, first.plan.to.root, ...first.apply.map((e) => e.root)])];
  const before = opts.checks ? runChecks(opts.checks.file, checkRoots, { phase: "before", runner: opts.checks.runner, timeoutMs: opts.checks.timeoutMs }) : null;
  const { plan, chosen, apply, editable } = opts.checks ? planNow() : first;
  const fromRoot = plan.from.root;
  const toRoot = plan.to.root;
  const notApplied = chosen.filter((e) => !editable.has(e.root)).map((e) => ({ id: e.id, root: e.root, path: e.path, reason: "attach to edit" }));

  const absOf = (root: string, rel: string) => path.join(root, ...rel.split("/"));
  const fromAbs = absOf(fromRoot, plan.from.path);
  const toAbs = absOf(toRoot, plan.to.path);
  const shaOf = (root: string, rel: string) => plan.binding.files.find((f) => f.root === root && f.path === rel)?.sha256;

  // Per file: the bytes still the ones the preview hashed, then the edits applied.
  const byFile = new Map<string, MoveEdit[]>();
  for (const e of apply) byFile.set(`${e.root}\0${e.path}`, [...(byFile.get(`${e.root}\0${e.path}`) ?? []), e]);
  const writes: FileWrite[] = [];
  for (const edits of byFile.values()) {
    const { root, path: rel } = edits[0];
    const r = resolveIn(root, rel, { mustExist: true });
    const buf = fs.readFileSync(r.abs);
    if (sha(buf) !== shaOf(root, rel)) throw new FileRefused("stale-plan", `the plan is stale: ${root}/${rel} changed; preview again`, { changed: [{ root, path: rel, what: "content" }] });
    writes.push({ root, path: rel, content: rewriteFile(buf, edits, rel), expect: `f:${sha(buf)}` });
  }

  const allRoots = [...new Set([...roots, toRoot])];
  const expected = expectedSpecifiers(allRoots, apply, fromAbs, toRoot, toAbs);

  const fromSha = shaOf(fromRoot, plan.from.path);
  const r = moveWith(deps, { fromRoot, from: plan.from.path, toRoot, to: plan.to.path, writes, ...(fromSha ? { expect: `f:${fromSha}` } : {}) }, { anyway: opts.anyway });

  // The move is applied from here on: nothing below turns it into a refusal or hides its entry.
  const out: MoveApplyResult = {
    ok: true,
    entry: r.entry,
    moved: { root: fromRoot, path: plan.from.path, toRoot, to: plan.to.path },
    applied: apply.map((e) => e.id),
    notApplied,
    unresolved: plan.unresolved,
    builtinCheck: { ok: false, failures: [...expected.unchecked] },
  };
  const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
  try {
    const c = checkSpecifiers(allRoots, expected.items);
    out.builtinCheck = { ok: c.ok && expected.unchecked.length === 0, failures: [...expected.unchecked, ...c.failures] };
  } catch (e) {
    out.checksError = `the built-in check failed: ${said(e)}`;
  }
  if (opts.checks && before) {
    try {
      const after = runChecks(opts.checks.file, checkRoots, { phase: "after", runner: opts.checks.runner, timeoutMs: opts.checks.timeoutMs });
      const key = (x: { root: string; command: string }) => `${x.root}\0${x.command}`;
      const was = new Map(before.map((x) => [key(x), x]));
      const now = new Map(after.map((x) => [key(x), x]));
      out.checks = compareChecks(before, after).map((c) => ({ ...c, before: was.get(key(c)) ?? null, after: now.get(key(c))! }));
    } catch (e) {
      out.checksError = [out.checksError, `the checks after the move could not run: ${said(e)}`].filter(Boolean).join("; ");
    }
  }
  return out;
}
