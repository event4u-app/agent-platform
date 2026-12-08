/**
 * `agent-nexus ship <session> --repos <T1><SEP><T2>… [--message M] [--no-pr] [--body TEXT] [--yes --expect-set HASH] [--json]`
 * — ship over several repositories the session reaches (road-to-projects-that-know-their-repositories
 * 4.3, J11, J12): one preview of N plans, each bound as ADR-012 decision 7 binds one, and one
 * confirmation naming the set and its order. `SEP` is `path.delimiter`.
 *
 * Every entry must be a toplevel of a checkout the session reaches (`resolveSet`, the check `--repo`
 * uses); anything else, an empty entry or the same checkout twice refuses the whole command before any
 * git runs. The order given is the execution order.
 *
 * `--expect-set` hashes, per repository in order, its toplevel and every value the single confirmation
 * binds (branch, head, remote, ref, push URL, PR repository, content, base, stages, effects), plus
 * `--no-pr`, the exact message and the exact PR body. `--yes` recomputes every plan first and refuses the
 * whole set, nothing run, when the hash differs, any plan has a problem, or any push needs the owner and
 * this command is not the owner's. Right before each repository runs, its path is resolved again (it must
 * still be the approved toplevel and a checkout the session reaches) and its plan recomputed (every bound
 * value, null included, must equal the preview's); otherwise it is refused. Then it runs through `ship()`
 * with its own bound values and the same provenance, so the push gate (D4, D9, D10) applies per
 * repository. A refusal or failure stops the rest ("not attempted"); nothing is
 * rolled back; a rerun repeats nothing outward (each stage is looked up per repository, decision 8).
 * Later PRs link the earlier ones.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { checkoutKey, gitToplevel, NOT_REACHED, notReached, reachedCheckout, repositoriesOf, sessionCheckouts, type Checkout } from "../checkouts.js";
import { gitFacts } from "../git-facts.js";
import { die } from "../profiles.js";
import { sessionReach } from "../repo-scope.js";
import { printable } from "../vendor/harness/index.js";
import type { Target } from "./bridge.js";
import { runPr, type PrRunner } from "./pr-create.js";
import { ship, shipContext, shipPlan, shipPreview, shipProvenance, shipRuns, ShipRefused, type ShipConfirmed, type ShipContext, type ShipOptions, type ShipPlan, type ShipProvenance, type ShipStages } from "./ship.js";

export interface SetRefusal {
  ok: false;
  /** `not-reached`: an entry is no reached checkout; `usage`: an empty entry, a repeated one, or none. */
  code: typeof NOT_REACHED | "usage";
  error: string;
}

export interface SetItem {
  toplevel: string;
  name: string;
  plan: ShipPlan;
}

export type SetOutcome = "shipped" | "nothing" | "refused" | "failed" | "not attempted";

export interface SetItemResult {
  toplevel: string;
  name: string;
  outcome: SetOutcome;
  stages?: ShipStages;
  ran?: ("commit" | "push" | "pr")[];
  url?: string | null;
  commit?: string | null;
  error?: string;
  /** The plan as it stands after a refusal (a hook that rewrote files shows it again). */
  plan?: ShipPlan;
}

export interface SetResult {
  ok: boolean;
  results: SetItemResult[];
  /** Why the whole set was refused before anything ran. */
  error?: string;
  code?: string;
}

/** The checkouts the session reaches and the toplevels `--repos` names, in order. */
export interface SetScope {
  checkouts: readonly Checkout[];
  repos: readonly string[];
  /** The checkouts the session reaches, read again right before each repository runs; `checkouts` when absent. */
  reached?: () => readonly Checkout[];
}

/** A set ships each repository on its own branch: no rename, base or title shared across them. */
export type SetOptions = Omit<ShipOptions, "rename" | "base" | "title">;

export const STALE_SET = "plan-changed";

/** `--repos`' value split on `path.delimiter`, empty entries kept (so they are refused, not dropped). */
export const splitRepos = (v: string, delimiter: string): string[] => v.split(delimiter);

/** Each entry as the reached checkout it names, in order; refused when one is empty, not reached, or named twice. */
export function resolveSet(checkouts: readonly Checkout[], repos: readonly string[]): { ok: true; items: Checkout[] } | SetRefusal {
  if (!repos.length) return { ok: false, code: "usage", error: "--repos names no repository" };
  const items: Checkout[] = [];
  const seen = new Set<string>();
  for (const r of repos) {
    if (!r.trim()) return { ok: false, code: "usage", error: "--repos has an empty entry" };
    const hit = reachedCheckout(r, checkouts);
    if (!hit) return { ok: false, code: NOT_REACHED, error: notReached(r) };
    const k = checkoutKey(hit.toplevel);
    if (seen.has(k)) return { ok: false, code: "usage", error: `--repos names ${hit.toplevel} twice` };
    seen.add(k);
    items.push(hit);
  }
  return { ok: true, items };
}

/** What `ship()` checks for one repository: the values its single confirmation binds. */
export function boundOf(p: ShipPlan): Partial<ShipConfirmed> {
  const v = (x: string | null) => x ?? undefined;
  return { branch: v(p.branch), head: v(p.head), remote: p.remote, ref: v(p.ref), pushUrl: v(p.pushUrl), repo: v(p.repo), content: p.content, base: v(p.base), stages: shipRuns(p.stages), effects: p.effects };
}

/** Every value one repository's confirmation binds, null included, in a fixed order. */
const BOUND = ["branch", "head", "remote", "ref", "pushUrl", "repo", "content", "base", "stages", "effects"] as const;
const BOUND_LABEL: Record<(typeof BOUND)[number], string> = { branch: "the branch", head: "HEAD", remote: "the remote", ref: "the destination", pushUrl: "the push URL", repo: "the PR repository", content: "the changes", base: "the base", stages: "the stages", effects: "what the push carries" };
const boundValues = (p: ShipPlan): (string | null)[] => BOUND.map((k) => (k === "stages" ? shipRuns(p.stages) : p[k]));

/** The set's plans, in order, as the one value its confirmation binds, with the exact message and PR body. */
export function expectSetHash(items: readonly { toplevel: string; plan: ShipPlan }[], opts: SetOptions): string {
  const bound = items.map(({ toplevel, plan }) => [toplevel, ...boundValues(plan)]);
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ v: 2, items: bound, noPr: !!opts.noPr, message: opts.message ?? null, body: opts.body ?? null }))
    .digest("hex")
    .slice(0, 16);
}

/** Every repository's plan, in the order given, and the hash a confirmation binds. Changes nothing; refused before any git runs when the scope is not the session's. */
export function shipSetPlan(scope: SetScope, ctxFor: (toplevel: string) => ShipContext, run: PrRunner, opts: SetOptions = {}): { ok: true; items: SetItem[]; expectSet: string } | SetRefusal {
  const set = resolveSet(scope.checkouts, scope.repos);
  if (!set.ok) return set;
  const items = set.items.map((c) => ({ toplevel: c.toplevel, name: c.name, plan: shipPlan(ctxFor(c.toplevel), run, opts) }));
  return { ok: true, items, expectSet: expectSetHash(items, opts) };
}

const notAttempted = (c: { toplevel: string; name: string }): SetItemResult => ({ toplevel: c.toplevel, name: c.name, outcome: "not attempted" });

/** A refusal raised by a step that ran and did not succeed, as opposed to a check that stopped before it. */
const FAILED = /^(git commit failed|git push failed|gh pr create failed|could not stage|could not rename)/;

/** Compared as stored: the approved toplevel is already canonical, so the path is resolved and never the approved one. */
const sameSpelling = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

/**
 * Why the checkout at `top` is no longer the one confirmed, or null: the path resolves (links and junctions
 * followed) and git names its toplevel as exactly the approved one, and it is still a checkout the session reaches.
 * A step of an earlier repository (its commit hook) can replace a folder with a link to another checkout.
 */
function checkoutMoved(top: string, reached: readonly Checkout[]): string | null {
  let real: string;
  try {
    real = fs.realpathSync.native(top);
  } catch {
    return `${top} is gone`;
  }
  if (!sameSpelling(real, top)) return `${top} now leads to ${real}`;
  const git = gitToplevel(real);
  if (!git || !sameSpelling(git, top)) return `git names ${git ?? "no checkout"} at ${top}`;
  if (!reached.some((c) => sameSpelling(c.toplevel, top))) return `${top} is not a checkout this session reaches any more`;
  return null;
}

/** The body a later PR gets: the one given, then a line per PR this set opened or found before it. */
function linkedBody(body: string | undefined, earlier: readonly string[]): string | undefined {
  if (!earlier.length) return body;
  const links = earlier.map((u) => `Shipped together with: ${u}`).join("\n");
  return body?.trim() ? `${body}\n\n${links}` : links;
}

/** Recompute, check the set's hash, then ship each repository in order; the first refusal or failure stops the rest. */
export function shipSet(
  scope: SetScope,
  ctxFor: (toplevel: string) => ShipContext,
  run: PrRunner,
  opts: SetOptions & { expectSet: string; by: ShipProvenance["by"] | ShipProvenance },
): SetResult {
  const now = shipSetPlan(scope, ctxFor, run, opts);
  if (!now.ok) return { ok: false, results: [], error: now.error, code: now.code };
  const all = now.items.map(notAttempted);
  if (!opts.expectSet || opts.expectSet !== now.expectSet)
    return { ok: false, results: all, code: STALE_SET, error: "the plans changed since the preview — look at Ship again" };
  // What would stop a repository before its first step stops the whole set before any: nothing half-shipped for a known reason.
  for (const it of now.items) {
    const why = it.plan.problem ? `${it.plan.problem.message} — ${it.plan.problem.fix}` : shipRuns(it.plan.stages).startsWith("commit") && !opts.message?.trim() ? "a commit needs a message — pass --message" : null;
    if (why) return { ok: false, results: all, code: "problem", error: `${it.name}: ${why}` };
  }
  // What needs the owner is answered by the owner for the whole set, before any repository runs: never A shipped and B refused for it.
  const who = typeof opts.by === "string" ? opts.by : opts.by.by;
  const owned = now.items.find((it) => it.plan.effects);
  if (owned && who !== "owner")
    return {
      ok: false,
      results: all,
      code: "owner",
      error: `${owned.name}: this push needs the owner, and ${who === "agent" ? "a command from inside an agent's session cannot confirm it" : "whether this command comes from the owner cannot be established here"} — nothing in the set was run; ship it from the Agent Nexus app or your own terminal`,
    };
  const results: SetItemResult[] = [];
  const urls: string[] = [];
  for (const it of now.items) {
    // Right before it runs: the same checkout, and every value its confirmation binds unchanged (null included, which ship() does not check).
    const moved = checkoutMoved(it.toplevel, scope.reached?.() ?? scope.checkouts);
    if (moved) {
      results.push({ toplevel: it.toplevel, name: it.name, outcome: "refused", error: `${it.toplevel} is no longer the checkout confirmed (${moved}) — look at Ship again` });
      break;
    }
    const ctx = ctxFor(it.toplevel);
    const again = shipPlan(ctx, run, opts);
    const was = boundValues(it.plan);
    const changed = boundValues(again).findIndex((v, i) => v !== was[i]);
    if (changed >= 0) {
      results.push({ toplevel: it.toplevel, name: it.name, outcome: "refused", error: `${BOUND_LABEL[BOUND[changed]]} changed since the preview — look at Ship again`, stages: again.stages, plan: again });
      break;
    }
    try {
      const r = ship(ctx, run, { ...opts, body: linkedBody(opts.body, urls), expect: boundOf(it.plan), by: opts.by });
      results.push({ toplevel: it.toplevel, name: it.name, outcome: r.ran.length ? "shipped" : "nothing", stages: r.stages, ran: r.ran, url: r.url, commit: r.commit });
      if (r.url) urls.push(r.url);
    } catch (err) {
      const refused = err instanceof ShipRefused;
      const message = err instanceof Error ? err.message : String(err);
      results.push({
        toplevel: it.toplevel,
        name: it.name,
        outcome: refused && !FAILED.test(message) ? "refused" : "failed",
        error: message,
        ...(refused && err.stages ? { stages: err.stages } : {}),
        ...(refused && err.url ? { url: err.url } : {}),
        ...(refused && err.plan ? { plan: err.plan } : {}),
      });
      break;
    }
  }
  for (const it of now.items.slice(results.length)) results.push(notAttempted(it));
  return { ok: results.every((r) => r.outcome === "shipped" || r.outcome === "nothing"), results };
}

const safe = (s: string) => printable(s, Number.MAX_SAFE_INTEGER);

/** The set preview, in words: a block per repository, then the one confirmation. */
export function shipSetPreview(items: readonly SetItem[], expectSet: string): string[] {
  const out: string[] = [];
  for (const it of items) {
    out.push(safe(`${it.name} (${it.toplevel}):`));
    if (it.plan.problem) out.push(safe(`  Problem: ${it.plan.problem.message}. Fix: ${it.plan.problem.fix}.`));
    for (const l of shipPreview(it.plan)) if (!l.startsWith("Run again with --yes")) out.push(`  ${l}`);
    out.push("");
  }
  out.push(`Run again with --yes --expect-set ${expectSet} to ship ${items.length} ${items.length === 1 ? "repository" : "repositories"} in this order.`);
  return out;
}

/** The outcome per repository, in words. */
export function shipSetLines(r: SetResult): string[] {
  const out: string[] = [];
  if (r.error) out.push(safe(r.error));
  for (const x of r.results) {
    const detail = x.error ?? (x.ran?.length ? `did ${x.ran.join(", ")}` : x.outcome === "nothing" ? "nothing left to do" : "");
    out.push(safe(`${x.name}: ${x.outcome}${detail ? ` — ${detail}` : ""}${x.url ? ` (${x.url})` : ""}`));
    // A refused repository's plan as it stands now (a hook rewrote files): what to look at before shipping again.
    if (x.outcome === "refused" && x.plan) for (const l of shipPreview(x.plan)) if (!l.startsWith("Run again with --yes")) out.push(`  ${l}`);
  }
  return out;
}

/** Flags a set does not take: one checkout (`--repo`), one branch's rename, base or title, or one repository's `--expect-*` values. */
const NOT_WITH_REPOS = ["repo", "rename", "base", "title", "expect-branch", "expect-head", "expect-remote", "expect-ref", "expect-push-url", "expect-repo", "expect-content", "expect-base", "expect-stages", "expect-effects"];

const SET_USAGE = `usage: agent-nexus ship <session> --repos TOPLEVEL${path.delimiter}TOPLEVEL… [--message M] [--no-pr] [--body TEXT] [--yes --expect-set HASH] [--json]`;

/** `ship --repos`: the set preview, or with `--yes --expect-set` the set run. */
export function cmdShipSet(found: Target, flags: Record<string, string | boolean>): void {
  const json = !!flags.json;
  const refuse = (error: string, code: string): void => {
    if (!json) die(error);
    console.log(JSON.stringify({ ok: false, error, code }));
    process.exitCode = 2;
  };
  if (typeof flags.repos !== "string" || !flags.repos) return refuse(`--repos needs the toplevels, separated by "${path.delimiter}" — ${SET_USAGE}`, "usage");
  const clash = NOT_WITH_REPOS.find((k) => flags[k] !== undefined);
  if (clash) return refuse(`--${clash} does not go with --repos — ${SET_USAGE}`, "usage");
  const checkouts = sessionCheckouts({ cwd: found.cwd, reach: sessionReach(found) });
  const scope: SetScope = { checkouts, repos: splitRepos(flags.repos, path.delimiter), reached: () => sessionCheckouts({ cwd: found.cwd, reach: sessionReach(found) }) };
  // Checked before any git runs on an entry; the plans below run git only in the checkouts named.
  const set = resolveSet(checkouts, scope.repos);
  if (!set.ok) return refuse(set.error, set.code);
  const ctxFor = (top: string) => shipContext({ ...found, cwd: top });
  const str = (k: string) => (typeof flags[k] === "string" ? (flags[k] as string) : undefined);
  const opts: SetOptions = { message: str("message"), noPr: !!flags["no-pr"], body: str("body") };
  const expectSet = str("expect-set");
  if (!flags.yes || !expectSet) {
    const p = shipSetPlan(scope, ctxFor, runPr, opts);
    if (!p.ok) return refuse(p.error, p.code);
    if (json) return void console.log(JSON.stringify({ set: true, repositories: repositoriesOf(checkouts, (t) => gitFacts(t)), items: p.items, expectSet: p.expectSet }));
    return void console.log(shipSetPreview(p.items, p.expectSet).join("\n"));
  }
  const r = shipSet(scope, ctxFor, runPr, { ...opts, expectSet, by: shipProvenance() });
  if (json) console.log(JSON.stringify(r));
  else (r.ok ? console.log : console.error)(shipSetLines(r).join("\n"));
  if (!r.ok) process.exitCode = 2;
}
