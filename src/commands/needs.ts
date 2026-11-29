/**
 * `agent-switch needs [--json]` and `agent-switch needs later <id>` — the
 * attention queue (src/attention.ts) from local state: hook events and
 * transcripts for approvals and questions, cached usage for limits, sign-in
 * state per account. Failing CI joins with the git/PR facts (Phase 3), tool
 * updates with the Tools page. Local reads only, no network.
 */

import * as path from "node:path";

import {
  afterRead,
  attentionFile,
  buildQueue,
  digest,
  itemId,
  readAttention,
  seen,
  snooze,
  writeAttention,
  type Candidate,
} from "../attention.js";
import { eventFile, notificationAsks, readEvents, type HookEventRecord } from "../hooks.js";
import { configDir, die, identity, listProfiles, ROOT } from "../profiles.js";
import { readProtection } from "../protection.js";
import type { ProviderId } from "../providers.js";
import { listSessions, openQuestion } from "../sessions.js";
import { authStatusFor, cachedUsage } from "./shared.js";
import { EXPIRING_MS, type AuthStatus } from "../auth-status.js";
import { restoreCommand } from "../lease.js";
import { sessionsWithGit } from "./pr.js";
import { githubRepo, prCacheFile, prsForHead, readPrCache } from "../pr-facts.js";
import { TmuxHost } from "../host/tmux-host.js";
import { InputLeases } from "../host/lease.js";
import { typeIntoHosted } from "./continue.js";
import { readPending } from "../bridge/pending.js";
import { requestKind, type SwitchRequest } from "../link/requests.js";
import { requestStore } from "../link/store.js";
import { hoursText } from "../link/summary.js";

// "never-signed-in" is left to the identity check below, which already says "is not signed in".
const ENDING_WHAT: Record<"refresh-window-ended" | "cleared-by-provider", string> = {
  "refresh-window-ended": "login ended — its refresh window is over",
  "cleared-by-provider": "was signed out by the provider",
};

/**
 * One Needs-you item per login that is ending or ended, from auth-status rows
 * (road-to-a-profile-that-stays-its-own-account 4.3/4.4): `expiring` days
 * ahead, each typed ending, and a standing item for a profile on the default
 * install's login. Each names the action that fixes it. Claude and Codex only,
 * as the rest of the queue.
 */
export function authCandidates(rows: readonly AuthStatus[]): Candidate[] {
  const out: Candidate[] = [];
  for (const r of rows) {
    if (r.provider !== "claude" && r.provider !== "codex") continue;
    const subject = `${r.provider}/${r.name}`;
    const base = { kind: "signin" as const, subject, who: r.name };
    const login = `agent-switch login${r.provider === "claude" ? "" : ` --provider ${r.provider}`} ${r.name}`;
    if (r.ending === "lent" && r.lentTo) {
      out.push({ ...base, ending: "lent", what: `is lent to ${r.lentTo}`, detail: restoreCommand(r.lentTo), since: new Date(0).toISOString(), version: `lent:${r.lentTo}`, verb: "End lease" });
    } else if (r.ending === "shares-default-login") {
      out.push({ ...base, ending: r.ending, what: "shares the default install's login — give it its own login", detail: login, since: new Date(0).toISOString(), version: "shared", verb: "Sign in" });
    } else if (r.ending === "refresh-window-ended" || r.ending === "cleared-by-provider") {
      out.push({ ...base, ending: r.ending, what: ENDING_WHAT[r.ending], detail: login, since: r.expiresAt ?? new Date(0).toISOString(), version: `${r.ending}:${r.expiresAt ?? ""}`, verb: "Sign in" });
    } else if (r.state === "expiring" && r.expiresAt) {
      const since = new Date(Date.parse(r.expiresAt) - EXPIRING_MS).toISOString();
      out.push({ ...base, ending: "expiring", what: `login ends ${r.expiresAt.slice(0, 10)}`, detail: login, since, version: `expiring:${r.expiresAt}`, verb: "Sign in" });
    }
  }
  return out;
}

/** Everything that could wait for the user right now, unordered. */
export function gatherCandidates(): Candidate[] {
  const out: Candidate[] = [];
  for (const profile of listProfiles("claude")) {
    const cfg = configDir("claude", profile);
    const rows = listSessions(cfg, 20);
    const events = readEvents(eventFile(ROOT, "claude", profile));
    const last = new Map<string, HookEventRecord>();
    // A subagent's start and stop say nothing about whether the session itself waits.
    for (const e of events) if (e.sessionId && e.event !== "SubagentStart" && e.event !== "SubagentStop") last.set(e.sessionId, e);
    for (const r of rows) {
      const key = `claude/${profile}/${r.sessionId}`;
      const who = r.summary ?? (r.cwd ? path.basename(r.cwd) : r.sessionId.slice(0, 8));
      const q = r.file ? openQuestion(r.file) : null;
      if (q) {
        // AS cannot answer into a terminal it does not host (D-approve): the verb says where to go.
        out.push({ kind: "question", subject: key, who, what: "asks you", since: new Date(r.mtimeMs).toISOString(), version: q, verb: "Focus terminal" });
        continue;
      }
      const e = last.get(r.sessionId);
      if (!e || Date.parse(e.at) + 2000 < r.mtimeMs) continue; // answered since: the transcript moved on
      if (e.event === "Notification" && notificationAsks(e.notificationType)) {
        const approval = e.notificationType === "permission_prompt";
        out.push({ kind: approval ? "approval" : "question", subject: key, who, what: approval ? "wants your approval" : "waits for you", since: e.at, version: e.at, verb: "Focus terminal" });
      } else if (e.event === "StopFailure" && (e.error === "authentication_failed" || e.error === "oauth_org_not_allowed")) {
        out.push({ kind: "signin", subject: `claude/${profile}`, who: profile, what: "is signed out", since: e.at, version: e.at });
      } else if (e.event === "StopFailure" && e.error === "rate_limit") {
        out.push({ kind: "limit", subject: key, who, what: `stopped at the usage limit of ${profile}`, since: e.at, version: e.at });
      }
    }
  }
  // The login state's own items (expiring, typed endings) — after a session's
  // "is signed out", which says more, and before the bare "is not signed in".
  const signins = new Set(out.filter((c) => c.kind === "signin").map((c) => c.subject));
  const authRows = (["claude", "codex"] as ProviderId[]).flatMap((p) => listProfiles(p).map((n) => authStatusFor(p, n)));
  out.push(...authCandidates(authRows).filter((c) => !signins.has(c.subject)));
  for (const providerId of ["claude", "codex"] as ProviderId[]) {
    for (const profile of listProfiles(providerId)) {
      if (identity(providerId, profile) === null) {
        if (!out.some((c) => c.kind === "signin" && c.subject === `${providerId}/${profile}`)) {
          out.push({ kind: "signin", subject: `${providerId}/${profile}`, who: profile, what: "is not signed in", since: new Date(0).toISOString(), version: "none" });
        }
        continue;
      }
      const snap = cachedUsage(providerId, profile).snapshot;
      const protect = readProtection(providerId, profile).thresholdPct;
      const tight = snap?.windows.filter((w) => w.utilization !== null && w.utilization >= protect).sort((a, b) => b.utilization! - a.utilization!)[0];
      if (tight) {
        out.push({ kind: "limit", subject: `${providerId}/${profile}`, who: profile, what: `${tight.utilization}% of ${tight.label}`, since: snap!.capturedAt, version: `${tight.key}:${tight.resetsAt ?? ""}` });
      }
    }
  }
  out.push(...ciCandidates());
  out.push(...bridgeCandidates());
  out.push(...paceCandidates());
  return out;
}

/** Open pace suggestions (road-to-limits-that-last-the-whole-run 4.2): one per
 *  account, behind sign-ins — not urgent. Versioned by the request, so "Later"
 *  holds until a new one is raised. */
export function paceCandidates(rows: readonly SwitchRequest[] = safeRequests(), now: number = Date.now()): Candidate[] {
  const out: Candidate[] = [];
  for (const r of rows) {
    if (requestKind(r) !== "pace" || r.state !== "open" || Date.parse(r.expiresAt) <= now) continue;
    if (out.some((c) => c.subject === r.account)) continue;
    const to = r.candidates[0];
    const resetMs = r.reason.resetsAt ? Date.parse(r.reason.resetsAt) - now : NaN;
    out.push({
      kind: "pace",
      subject: r.account,
      who: r.account.split("/")[1] ?? r.account,
      what: `runs out in about ${hoursText(r.reason.etaFull ?? 0)}${Number.isFinite(resetMs) && resetMs > 0 ? `, resets in ${hoursText(resetMs / 3_600_000)}` : ""}`,
      ...(to ? { detail: `${to.target.split("/")[1] ?? to.target} would let ${to.spareAtReset ?? 0}% expire unused at its reset` } : {}),
      since: r.raisedAt,
      version: r.id,
    });
  }
  return out;
}

function safeRequests(): SwitchRequest[] {
  try {
    return requestStore().list();
  } catch {
    return [];
  }
}

/** Approvals and questions waiting in a chat the app runs (spec §13.5): one decision, wherever it is made. */
export function bridgeCandidates(files = readPending(ROOT)): Candidate[] {
  return files.flatMap((f) =>
    f.items.map((i): Candidate => {
      const question = i.tool === "AskUserQuestion";
      return {
        kind: question ? "question" : "approval",
        subject: f.key,
        who: i.summary ? `${i.tool} · ${i.summary}` : i.tool,
        what: question ? "asks you in the chat" : "wants your approval in the chat",
        since: i.since,
        version: i.id,
        verb: "Open chat",
      };
    }),
  );
}

/**
 * Failing CI and merge conflicts on the PRs of recent sessions, from the PR
 * cache (`pr status` and the background refresh fill it). For a hosted session
 * AS can send the fix request itself ("Fix"); elsewhere the verb says where to go.
 */
export function ciCandidates(rows = sessionsWithGit(), cache = readPrCache(prCacheFile(ROOT)), hosted: ReadonlySet<string> = hostedKeys()): Candidate[] {
  // One item per PR. Several sessions can share a PR (same branch, same head): the item
  // is about a hosted one where there is one, so "Fix" can act, and it names that session.
  const byPr = new Map<string, { r: (typeof rows)[number]; pr: ReturnType<typeof prsForHead>[number] }>();
  for (const r of rows) {
    const repo = githubRepo(r.git?.remote ?? null);
    if (!repo) continue;
    for (const pr of prsForHead(cache, repo, r.git?.headSha ?? null)) {
      if (pr.lifecycle !== "OPEN" && pr.lifecycle !== "DRAFT") continue;
      const subject = `${repo}#${pr.number}`;
      const had = byPr.get(subject);
      if (!had || (!hosted.has(had.r.key) && hosted.has(r.key))) byPr.set(subject, { r, pr });
    }
  }
  const out: Candidate[] = [];
  for (const [subject, { r, pr }] of byPr) {
    const who = r.row.summary ?? `#${pr.number}`;
    const verb = hosted.has(r.key) ? undefined : "Focus terminal";
    const base = { kind: "ci" as const, subject, who, since: pr.updatedAt, session: r.key, ...(verb ? { verb } : {}) };
    if (pr.ci === "FAILURE") {
      out.push({ ...base, what: `CI failing on #${pr.number}`, detail: pr.failingChecks.join(", ") || undefined, version: `${pr.headSha}:ci`, ci: { state: "failing", checks: [...pr.failingChecks] } });
    } else if (pr.mergeable === "CONFLICTING") {
      out.push({ ...base, what: `#${pr.number} has a merge conflict`, version: `${pr.headSha}:conflict`, ci: { state: "conflict", checks: [] } });
    }
  }
  return out;
}

/**
 * The request a PR's session is sent: fixed text and the PR's reference, nothing
 * else. The failing checks' names are text anyone who can push a workflow
 * controls, so they never reach the agent; it reads them on the checks page. Pure.
 */
export function ciRequest(repo: string, num: number, ci: { state: "failing" | "conflict" }): string {
  const pr = `https://github.com/${repo}/pull/${num}`;
  if (ci.state === "conflict") return `PR #${num} has a merge conflict with its base branch (${pr}). Bring the branch up to date with its base and resolve the conflict.`;
  return `CI is failing on PR #${num} (${pr}/checks). Find the cause and fix it.`;
}

function hostedKeys(): Set<string> {
  return TmuxHost.available() ? new Set(new TmuxHost(ROOT).list().filter((s) => s.alive).map((s) => s.key)) : new Set();
}

export function cmdNeeds(sub: string | undefined, arg: string | undefined, flags: Record<string, string | boolean>): void {
  const file = attentionFile(ROOT);
  const state = readAttention(file);
  const candidates = gatherCandidates();
  if (sub === "later") {
    const c = candidates.find((x) => itemId(x.kind, x.subject) === arg);
    if (!c) die(`nothing waits under ${arg ?? "(no id)"}; see agent-switch needs`);
    writeAttention(file, snooze(state, { id: arg!, version: c.version }));
    console.log(`Later: ${c.who} ${c.what}. It comes back when it changes.`);
    return;
  }
  if (sub === "fix") return fixCi(arg, candidates);
  if (sub === "seen") {
    writeAttention(file, seen(state, new Date().toISOString()));
    if (flags.json) console.log(JSON.stringify({ ok: true }));
    else console.log("The away summary is cleared.");
    return;
  }
  if (sub !== undefined) die("usage: agent-switch needs [--json] | needs later <id> | needs fix <id> | needs seen | needs allow|deny <session> <approval>");
  const now = new Date().toISOString();
  const items = buildQueue(candidates, state);
  const away = digest(state, now, listProfiles("claude").flatMap((p) => readEvents(eventFile(ROOT, "claude", p))), Object.values(readPrCache(prCacheFile(ROOT))).flatMap((r) => r.prs));
  // The digest stays until `needs seen`: a read alone (a hidden window's poll) is not a look.
  const next = { ...afterRead(state, items, new Set(candidates.map((c) => itemId(c.kind, c.subject))), now), awaySince: away?.since ?? null };
  writeAttention(file, next);
  if (flags.json) {
    console.log(JSON.stringify({ items, away, history: next.history.slice(-20).reverse() }, null, 2));
    return;
  }
  if (away) console.log(`While you were away: ${away.finishedTurns} finished turns, ${away.stoppedOnError} stopped on an error, ${away.resolved} resolved, ${away.mergedPrs} PRs merged, ${away.ciBreaks} CI breaks.`);
  if (items.length === 0) {
    console.log("Nothing needs you.");
    return;
  }
  for (const i of items) console.log(`${i.id}  ${i.who} ${i.what}  → ${i.verb}${i.detail ? `\n    ${i.detail}` : ""}`);
  console.log("\nHide one until it changes: agent-switch needs later <id>");
}

/**
 * "Fix" on a failing-CI item of a hosted session: type one request into it —
 * the PR and where its checks are (never the checks' names) — through the input
 * lease, so it is refused while someone else types there. Never into a session
 * AS does not host.
 */
function fixCi(id: string | undefined, candidates: Candidate[]): void {
  const c = candidates.find((x) => x.kind === "ci" && itemId(x.kind, x.subject) === id);
  if (!c) die(`no CI item ${id ?? "(no id)"}; see agent-switch needs`);
  if (c.verb === "Focus terminal") die(`${c.who} runs in your own terminal; Agent Switch only types into sessions it hosts. Ask there: ${c.what}${c.detail ? ` (${c.detail})` : ""}.`);
  const [repo, num] = c.subject.split("#");
  // The item names its session (ciCandidates); a fix goes there and nowhere else.
  if (!c.session || !c.ci) die("the session for this PR is gone");
  const text = ciRequest(repo, Number(num), c.ci);
  try {
    typeIntoHosted(new TmuxHost(ROOT), new InputLeases(ROOT), c.session, { id: `cli-${process.pid}`, pid: process.pid, kind: "cli" }, text);
  } catch (err) {
    die(`${(err as Error).message}.`);
  }
  console.log(`Sent to ${c.session}: ${text}`);
}
