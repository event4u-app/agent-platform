/**
 * `agent-nexus needs [--json]` and `agent-nexus needs later <id>` — the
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
  type HistoryEntry,
} from "../attention.js";
import { eventFile, notificationAsks, readEvents, type HookEventRecord } from "../hooks.js";
import { configDir, die, identity, listProfiles, profileDir, ROOT } from "../profiles.js";
import { readPinAt } from "../account-pin.js";
import { readProtection } from "../protection.js";
import { liveSessions } from "../api.js";
import { codexSessionCounts } from "../login-keepalive.js";
import type { UsageSnapshot } from "../usage.js";
import type { ProviderId } from "../providers.js";
import { activeSessionsHere, listCodexSessions, listSessions, openQuestion, readSessionHeader } from "../sessions.js";
import { listOwnerQuestions, openOwnerQuestion } from "../owner-questions.js";
import { openSettingsFile, readOpenSettings } from "../open-in.js";
import { loadMappings } from "../mappings.js";
import { proseQuestion } from "../prose-question.js";
import { authStatusFor, cachedUsage } from "./shared.js";
import { EXPIRING_MS, type AuthStatus } from "../auth-status.js";
import { restoreCommand } from "../lease.js";
import { sessionsWithGit, type SessionGitRow } from "./pr.js";
import { acVerdicts, agentConfig, onceEnvironments, treeKey, treesCanGo, treeStays, type AcRunner, type EnvironmentsReader } from "../worktrees.js";
import { offerCandidate, readTreeDefaults } from "../worktree-default.js";
import { driftCandidates } from "../ide-links.js";
import { environmentCandidates } from "../environment-import.js";
import { loadProjects, relinkCandidates, type Project } from "../projects.js";
import { githubRepo, prCacheFile, prsForHead, readPrCache } from "../pr-facts.js";
import { TmuxHost } from "../host/tmux-host.js";
import { InputLeases } from "../host/lease.js";
import { continueInto } from "./continue.js";
import { readPending } from "../bridge/pending.js";
import { requestKind, type SwitchRequest } from "../link/requests.js";
import { requestStore } from "../link/store.js";
import { hoursText } from "../link/summary.js";
import { decideProposal, ProposalStore, receipt, type Proposal, type ProposalExec } from "../link/proposals.js";
import { selfRunner } from "../link/store.js";
import { ShotStore, waiting, type Shot } from "../link/shots.js";
import { chatComposerOpen } from "../link/shot-request.js";
import { resolveSession } from "./library.js";
import { deliver } from "./send.js";
import { readNotes, remoteNotesCandidate } from "../remote-door.js";

/**
 * An account over its protection threshold, as a limit item — only while a session runs on it.
 * With nothing running there is nothing to move and nothing that can run out (owner, 2026-11-26):
 * the warning would only come back at every new window. The Accounts page still shows the number.
 */
export function accountLimitCandidate(providerId: ProviderId, profile: string, snap: UsageSnapshot | null | undefined, protectPct: number, hasLiveSession: boolean, protectOn = true): Candidate | null {
  // Protection off for the account: no warning for it (Settings › Protection).
  if (!protectOn || !hasLiveSession || !snap) return null;
  const tight = snap.windows.filter((w) => w.utilization !== null && w.utilization >= protectPct).sort((a, b) => b.utilization! - a.utilization!)[0];
  if (!tight) return null;
  return { kind: "limit", subject: `${providerId}/${profile}`, who: profile, what: `${tight.utilization}% of ${tight.label}`, since: snap.capturedAt, version: `${tight.key}:${tight.resetsAt ?? ""}` };
}

/**
 * Whether a session runs on the account now: Claude by a live program whose session lives in this
 * account (a program left over after its session moved on to another account runs nothing here),
 * Codex by its running programs.
 */
function liveOn(): (providerId: ProviderId, profile: string) => boolean {
  let codex: Map<string, number> | null = null;
  return (providerId, profile) => {
    // Doing something now, not merely alive (owner, 2026-12-01).
    if (providerId === "claude") return activeSessionsHere(configDir("claude", profile)).length > 0;
    if (providerId === "codex") return ((codex ??= codexSessionCounts(listProfiles("codex"))).get(profile) ?? 0) > 0;
    return false;
  };
}

/**
 * The history `needs --json` returns, newest first: everything resolved since local
 * midnight — the app's Earlier today — and at least the last 20, as before. Pure.
 */
export function historyForJson(history: readonly HistoryEntry[], now: number): HistoryEntry[] {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const from = history.length - 20;
  return history.filter((h, i) => i >= from || Date.parse(h.doneAt) >= midnight).reverse();
}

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
    const login = `agent-nexus login${r.provider === "claude" ? "" : ` --provider ${r.provider}`} ${r.name}`;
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

/**
 * Everything that could wait for the user right now, unordered. `readOnly`: the
 * MCP read path — expired requests and dead bridges' files are left for the CLI
 * and the app to settle, so a tier-0 read writes nothing there.
 */
export function gatherCandidates(opts: { readOnly?: boolean } = {}): Candidate[] {
  const out: Candidate[] = [];
  const running = liveOn();
  const hosted = hostedKeys();
  for (const profile of listProfiles("claude")) {
    const cfg = configDir("claude", profile);
    const rows = listSessions(cfg, 20);
    // A session that no longer runs asks nothing: nobody is there to answer (owner, 2026-11-26).
    const live = new Set(liveSessions(cfg).map((x) => x.sessionId).filter((id): id is string => !!id));
    const events = readEvents(eventFile(ROOT, "claude", profile));
    // A sign-in after a session's auth failure answers it: that failure no longer waits for anyone.
    const pin = readPinAt(profileDir("claude", profile));
    const signedInSince = pin?.pinnedBy === "sign-in" ? Date.parse(pin.pinnedAt) : NaN;
    const last = new Map<string, HookEventRecord>();
    // A subagent's start and stop say nothing about whether the session itself waits.
    for (const e of events) if (e.sessionId && e.event !== "SubagentStart" && e.event !== "SubagentStop") last.set(e.sessionId, e);
    for (const r of rows) {
      const key = `claude/${profile}/${r.sessionId}`;
      const alive = live.has(r.sessionId) || hosted.has(key);
      const who = r.summary ?? (r.cwd ? path.basename(r.cwd) : r.sessionId.slice(0, 8));
      // A question tool waiting for its answer, or a turn that ended on a question in plain text.
      const q = alive && r.file ? (openQuestion(r.file) ?? proseQuestion(r.file)) : null;
      if (q) {
        // AS cannot answer into a terminal it does not host (D-approve): the verb says where to go.
        out.push({ kind: "question", subject: key, who, what: "asks you", since: new Date(r.mtimeMs).toISOString(), version: q, verb: "Focus terminal" });
        continue;
      }
      const e = last.get(r.sessionId);
      if (!e || Date.parse(e.at) + 2000 < r.mtimeMs) continue; // answered since: the transcript moved on
      if (alive && e.event === "Notification" && notificationAsks(e.notificationType)) {
        const approval = e.notificationType === "permission_prompt";
        out.push({ kind: approval ? "approval" : "question", subject: key, who, what: approval ? "wants your approval" : "waits for you", since: e.at, version: e.at, verb: "Focus terminal" });
      } else if (e.event === "StopFailure" && (e.error === "authentication_failed" || e.error === "oauth_org_not_allowed") && !(Date.parse(e.at) < signedInSince)) {
        // One per account: every session that hit the same signed-out login says the same thing.
        if (!out.some((c) => c.kind === "signin" && c.subject === `claude/${profile}`)) out.push({ kind: "signin", subject: `claude/${profile}`, who: profile, what: "is signed out", since: e.at, version: e.at });
      } else if (alive && e.event === "StopFailure" && e.error === "rate_limit") {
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
      const policy = readProtection(providerId, profile);
      const limit = accountLimitCandidate(providerId, profile, cachedUsage(providerId, profile).snapshot, policy.thresholdPct, running(providerId, profile), policy.enabled);
      if (limit) out.push(limit);
    }
  }
  const gitRows = sessionsWithGit();
  out.push(...ciCandidates(gitRows));
  out.push(...treeCandidates(gitRows));
  out.push(...treeDefaultCandidates());
  out.push(...projectCandidates());
  out.push(...bridgeCandidates(readPending(ROOT, undefined, !opts.readOnly)));
  out.push(...paceCandidates(safeRequests(opts.readOnly)));
  out.push(...proposalCandidates());
  // Remote requests a door was refused (voice roadmap 6.2): one item until `remote notes clear`.
  const refusedRemote = remoteNotesCandidate(readNotes());
  if (refusedRemote) out.push(refusedRemote);
  // Screenshot asks are the person's: never read back over MCP (the read path gathers readOnly).
  if (!opts.readOnly) out.push(...shotCandidates(safeShots(true)));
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

const oneLine = (t: string, max = 200): string => {
  const flat = t.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};

/**
 * Pending MCP proposals (road-to-one-session-behind-every-door 7.5): one item
 * each, named by the caller's own name (chosen by the client), the text as one
 * line of detail. Accepted, declined or expired, it leaves.
 */
export function proposalCandidates(rows: readonly Proposal[] = safeProposals(), now: number = Date.now()): Candidate[] {
  return rows
    .filter((p) => p.state === "pending" && Date.parse(p.expiresAt) > now)
    .map((p): Candidate => ({
      kind: "proposal",
      subject: p.id,
      who: p.client,
      what:
        p.what.kind === "start"
          ? `proposes to start a session in ${path.basename(p.what.cwd)}${p.what.account ? ` on ${p.what.account}` : ""}`
          : `proposes a message to ${p.what.session}`,
      detail: oneLine(p.what.kind === "start" ? p.what.prompt : p.what.text),
      since: p.createdAt,
      version: p.id,
      origin: "mcp",
      client: p.client,
      proposal:
        p.what.kind === "start"
          ? { id: p.id, kind: "start", cwd: p.what.cwd, account: p.what.account, text: p.what.prompt }
          : { id: p.id, kind: "message", session: p.what.session, text: p.what.text },
    }));
}

/**
 * Screenshot asks waiting in a session the person can answer from: one item
 * each, in that session's tile. The store is a file any local process can
 * write, so every rule is applied again here (ShotStore's read) and the session
 * must still be live with its chat open; the label is the session's own title,
 * the caller's self-chosen name only `client`. One ask per session, the
 * oldest: a forger's extra files for the same session never stack up in its tile.
 */
export function shotCandidates(rows: readonly Shot[] = safeShots(), now: number = Date.now(), live: (session: string) => { title: string } | null = shotSessionLive): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const oldestFirst = [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  for (const s of oldestFirst) {
    if (!waiting(s, now) || seen.has(s.session)) continue;
    seen.add(s.session);
    const session = live(s.session);
    if (!session) continue;
    out.push({
      kind: "shot",
      subject: s.id,
      who: session.title,
      what: "asks you for a screenshot",
      detail: s.reason,
      since: s.createdAt,
      version: s.id,
      session: s.session,
      origin: "mcp",
      client: s.client,
      shot: { id: s.id, reason: s.reason },
    });
  }
  return out;
}

/** A session whose chat is open in Agent Nexus now, with its title; null once it ended or the chat closed. */
function shotSessionLive(session: string): { title: string } | null {
  if (!chatComposerOpen(session)) return null;
  const id = session.split("/")[2] ?? session;
  try {
    const found = resolveSession(session);
    const h = found?.files.transcript ? readSessionHeader(found.files.transcript) : null;
    return { title: h?.summary ?? (h?.cwd ? path.basename(h.cwd) : id.slice(0, 8)) };
  } catch {
    return { title: id.slice(0, 8) };
  }
}

/** The valid asks; `prune`: also delete those decided or expired seven days ago (never on an MCP read). */
function safeShots(prune = false): Shot[] {
  try {
    const store = new ShotStore();
    if (prune) store.prune();
    return store.list();
  } catch {
    return [];
  }
}

export type ShotVerdict = "answered" | "dismiss";

/** `needs shot <id> answered|dismiss`: the first decision closes the ask; a later one changes nothing and says why. */
export function decideShot(store: ShotStore, id: string, verdict: ShotVerdict): { id: string; state: Shot["state"]; applied: boolean; reason?: "already-decided" | "expired" } {
  const { shot, applied } = store.decide(id, verdict === "answered" ? "answered" : "dismissed");
  if (applied) return { id: shot.id, state: shot.state, applied: true };
  return { id: shot.id, state: shot.state, applied: false, reason: shot.state === "pending" ? "expired" : "already-decided" };
}

function decideShotFromCli(id: string | undefined, verdict: string | undefined, json: boolean): void {
  if (!id || !/^[0-9a-f]{16}$/.test(id) || (verdict !== "answered" && verdict !== "dismiss")) die("usage: agent-nexus needs shot <id> answered|dismiss [--json]");
  const store = new ShotStore();
  let r: ReturnType<typeof decideShot>;
  try {
    r = decideShot(store, id, verdict);
  } catch (e) {
    die((e as Error).message);
  }
  try {
    store.prune();
  } catch {
    // pruning is housekeeping; the decision is already written
  }
  if (json) return void console.log(JSON.stringify(r));
  if (r.applied) return void console.log(r.state === "answered" ? "The screenshot ask is answered." : "The screenshot ask is dismissed. Nothing was sent.");
  console.log(r.reason === "expired" ? "The screenshot ask had already expired; nothing changed." : `The screenshot ask was already ${r.state}; nothing changed.`);
}

function safeProposals(): Proposal[] {
  try {
    return new ProposalStore().list();
  } catch {
    return [];
  }
}

/** The ordinary start and send paths for an accepted proposal: `host start` as a child of this build, and `send`'s route. */
const proposalExec: ProposalExec = {
  start: async (p) => {
    const [provider, name] = p.account ? p.account.split("/") : ["claude", undefined];
    const r = selfRunner(["host", "start", ...(name ? [name] : []), "--provider", provider, "--cwd", p.cwd, "--prompt", p.prompt, "--json"]);
    if (r.status !== 0) return { ok: false, detail: oneLine(r.stderr || r.stdout || `host start exited ${r.status}`, 400) };
    try {
      const key = (JSON.parse(r.stdout.trim().split("\n").pop() ?? "") as { key?: unknown }).key;
      return { ok: true, detail: "started hosted", ...(typeof key === "string" ? { session: key } : {}) };
    } catch {
      return { ok: true, detail: "started hosted" };
    }
  },
  send: async (p, input) => {
    const r = await deliver(p.session, p.text, { source: "mcp", mode: input.mode === "mcp" ? "mcp" : "remote", wait: true });
    return { ok: r.status === "delivered" || r.status === "applied" || r.status === "queued", detail: r.reason };
  },
};

/** `needs accept|decline <id>`: the person decides a proposal, by its item id or its proposal id. */
async function decideFromCli(kind: "accept" | "decline", id: string | undefined, json: boolean): Promise<void> {
  const store = new ProposalStore();
  const p = store.list().find((x) => x.id === id || itemId("proposal", x.id) === id);
  if (!p) die(`no proposal ${id ?? "(no id)"}; see agent-nexus needs`);
  const done = await decideProposal(store, p.id, kind, "cli", proposalExec);
  if (json) return void console.log(JSON.stringify(receipt(done)));
  if (done.state !== (kind === "accept" ? "accepted" : "declined") || done.decision?.by !== "cli") return void console.log(`Already ${done.state}; nothing changed.`);
  if (kind === "decline") return void console.log(`Declined the proposal from ${p.client}. Nothing was started or sent.`);
  console.log(done.outcome?.ok ? `Accepted: ${done.outcome.detail}${done.outcome.session ? ` (${done.outcome.session})` : ""}.` : `Accepted, but it did not run: ${done.outcome?.detail ?? "unknown"}.`);
  if (done.outcome && !done.outcome.ok) process.exitCode = 1;
}

function safeRequests(readOnly = false): SwitchRequest[] {
  try {
    return readOnly ? requestStore().peekAll() : requestStore().list();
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
 * "N trees can go" (road-to-a-tree-of-its-own-and-one-step-to-ship 4.2): the
 * linked trees of sessions whose PR is merged, clean, with no live session in
 * them, as one item under Needs you › System (no new kind). When agent-config
 * is installed its inventory (offline: no forge call on a poll) has the last
 * word; it is asked only when there is a candidate at all.
 */
export function treeCandidates(rows: readonly SessionGitRow[] = sessionsWithGit(), cache = readPrCache(prCacheFile(ROOT)), ac: AcRunner | null = agentConfig, environments: EnvironmentsReader = onceEnvironments()): Candidate[] {
  const trees = new Map<string, string>();
  for (const r of rows) {
    if (!r.git?.worktree || treeStays(r, rows, cache, environments)) continue;
    trees.set(r.git.toplevel, r.git.repoRoot);
  }
  if (!trees.size) return [];
  const verdicts = new Map<string, ReturnType<typeof acVerdicts>>();
  for (const main of new Set(trees.values())) verdicts.set(main, acVerdicts(main, ac, true));
  const keep = [...trees.entries()].filter(([top, main]) => verdicts.get(main)?.get(treeKey(top))?.removable !== false).map(([top]) => ({ path: top }));
  const c = treesCanGo(keep);
  return c ? [c] : [];
}

/**
 * The one-time offer of "new sessions get a tree of their own" to an
 * installation that already started sessions (ADR-012 3 as amended), under
 * Needs you › System. "Turn on" runs `worktree-default on --all`; "Later" hides
 * it for good (its version never changes). A new installation has the default
 * on already and is never offered it.
 */
export function treeDefaultCandidates(read: () => ReturnType<typeof readTreeDefaults> = () => readTreeDefaults()): Candidate[] {
  try {
    const c = offerCandidate(read());
    return c ? [c] : [];
  } catch {
    return [];
  }
}

/**
 * The stored projects' offers under Needs you › System
 * (road-to-projects-that-know-their-repositories 1.4, 1.5): a moved member found
 * again by its remote, IDE files that link folders the project does not
 * hold, and an environment repository the project lies in (environment-repository 4.1). Each is acted on only at the version shown; "Later" hides it until the
 * set changes. No project stored, no item and no read beyond the absent file.
 */
export function projectCandidates(read: () => Project[] = () => loadProjects()): Candidate[] {
  try {
    const projects = read();
    if (!projects.length) return [];
    return [...relinkCandidates(projects), ...driftCandidates(projects), ...environmentCandidates(projects)];
  } catch {
    return [];
  }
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

const ATTENTION_NOT_SAVED = "attention: the credential check is not working, so nothing was saved";

export function cmdNeeds(sub: string | undefined, arg: string | undefined, flags: Record<string, string | boolean>, verdict?: string): void | Promise<void> {
  // Owner questions never touch the attention store: they are read, printed and forgotten.
  if (sub === "questions") return questionsFromCli(flags.json === true);
  if (sub === "question-open") return questionOpenFromCli(flags);
  if (sub === "accept" || sub === "decline") return decideFromCli(sub, arg, flags.json === true);
  if (sub === "shot") return decideShotFromCli(arg, verdict, flags.json === true);
  const file = attentionFile(ROOT);
  const state = readAttention(file);
  const candidates = gatherCandidates();
  if (sub === "later") {
    const c = candidates.find((x) => itemId(x.kind, x.subject) === arg);
    if (!c) die(`nothing waits under ${arg ?? "(no id)"}; see agent-nexus needs`);
    if (!writeAttention(file, snooze(state, { id: arg!, version: c.version }))) die(ATTENTION_NOT_SAVED);
    console.log(`Later: ${c.who} ${c.what}. It comes back when it changes.`);
    return;
  }
  if (sub === "fix") return fixCi(arg, candidates);
  if (sub === "seen") {
    if (!writeAttention(file, seen(state, new Date().toISOString()))) die(ATTENTION_NOT_SAVED);
    if (flags.json) console.log(JSON.stringify({ ok: true }));
    else console.log("The away summary is cleared.");
    return;
  }
  if (sub !== undefined) die("usage: agent-nexus needs [--json] | needs later <id> | needs fix <id> | needs seen | needs questions [--json] | needs question-open --tree <path> --id <OQ-N> [--nth <n>] [--with vscode|cursor|phpstorm|idea] [--dry-run] [--json] | needs accept|decline <proposal> | needs shot <id> answered|dismiss | needs allow|deny <session> <approval>");
  const now = new Date().toISOString();
  const items = buildQueue(candidates, state);
  const away = digest(state, now, listProfiles("claude").flatMap((p) => readEvents(eventFile(ROOT, "claude", p))), Object.values(readPrCache(prCacheFile(ROOT))).flatMap((r) => r.prs));
  // The digest stays until `needs seen`: a read alone (a hidden window's poll) is not a look.
  const next = { ...afterRead(state, items, new Set(candidates.map((c) => itemId(c.kind, c.subject))), now), awaySince: away?.since ?? null };
  writeAttention(file, next);
  if (flags.json) {
    console.log(JSON.stringify({ items, away, history: historyForJson(next.history, Date.parse(now)) }, null, 2));
    return;
  }
  if (away) console.log(`While you were away: ${away.finishedTurns} finished turns, ${away.stoppedOnError} stopped on an error, ${away.resolved} resolved, ${away.mergedPrs} PRs merged, ${away.ciBreaks} CI breaks.`);
  if (items.length === 0) {
    console.log("Nothing needs you.");
    return;
  }
  for (const i of items) console.log(`${i.id}  ${i.who} ${i.what}  → ${i.verb}${i.detail ? `\n    ${i.detail}` : ""}`);
  console.log("\nHide one until it changes: agent-nexus needs later <id>");
}

/**
 * "Fix" on a failing-CI item of a hosted session: type one request into it —
 * the PR and where its checks are (never the checks' names) — through the input
 * lease, so it is refused while someone else types there. Never into a session
 * AS does not host.
 */
function fixCi(id: string | undefined, candidates: Candidate[]): void {
  const c = candidates.find((x) => x.kind === "ci" && itemId(x.kind, x.subject) === id);
  if (!c) die(`no CI item ${id ?? "(no id)"}; see agent-nexus needs`);
  if (c.verb === "Focus terminal") die(`${c.who} runs in your own terminal; Agent Nexus only types into sessions it hosts. Ask there: ${c.what}${c.detail ? ` (${c.detail})` : ""}.`);
  const [repo, num] = c.subject.split("#");
  // The item names its session (ciCandidates); a fix goes there and nowhere else.
  if (!c.session || !c.ci) die("the session for this PR is gone");
  const text = ciRequest(repo, Number(num), c.ci);
  try {
    // An automated request, never the person's answer: refused while the session waits for them (G2).
    continueInto(new TmuxHost(ROOT), new InputLeases(ROOT), c.session, { id: `cli-${process.pid}`, pid: process.pid, kind: "cli" }, text);
  } catch (err) {
    die(`${(err as Error).message}.`);
  }
  console.log(`Sent to ${c.session}: ${text}`);
}

// ---------- owner questions (step 3.4) ----------

const QUESTION_SESSION_LIMIT = 20;

/**
 * Where to look for an agent-config install: the working folders of the recent
 * sessions Nexus already lists (at most QUESTION_SESSION_LIMIT per account) and
 * the folders of the folder→account rules. Bounded, local, no scan of the disk.
 */
export function knownFolders(): string[] {
  const dirs: string[] = [];
  for (const providerId of ["claude", "codex"] as ProviderId[]) {
    for (const p of listProfiles(providerId)) {
      try {
        const cfg = configDir(providerId, p);
        const rows = providerId === "codex" ? listCodexSessions(cfg, QUESTION_SESSION_LIMIT) : listSessions(cfg, QUESTION_SESSION_LIMIT);
        for (const r of rows) if (r.cwd) dirs.push(r.cwd);
      } catch {
        // One account that cannot be listed leaves the others.
      }
    }
  }
  try {
    dirs.push(...Object.keys(loadMappings()));
  } catch {
    // No rules file: nothing more to look at.
  }
  return dirs;
}

// The folder the CLI runs in is a candidate too, ahead of the sessions' folders.
const questionSources = () => ({ projects: () => loadProjects(), candidateDirs: knownFolders, cwd: () => process.cwd() });

function questionsFromCli(json: boolean): void {
  const report = listOwnerQuestions(questionSources());
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (report.count === 0 && report.repos.every((r) => !r.unreadable.length && !r.error)) {
    console.log("No open owner questions.");
    return;
  }
  const branches = (trees: readonly { branch: string | null }[]) => trees.map((t) => t.branch ?? "detached").join(", ");
  for (const r of report.repos) {
    if (r.error) console.log(`${r.name}: its worktrees could not be listed (${r.error}).`);
    for (const q of r.questions) console.log(`${q.id}  ${q.title}  (${r.name} · ${branches(q.trees)})`);
    for (const u of r.unreadable) console.log(`${r.name} (${u.branch ?? "detached"}): the question list could not be read (${u.reason}).`);
  }
}

const OPEN_ERRORS: Record<string, string> = {
  "bad-args": "usage: agent-nexus needs question-open --tree <path> --id <OQ-N> [--nth <n>] [--with vscode|cursor|phpstorm|idea] [--dry-run] [--json]",
  "unknown-tree": "that folder is not a worktree of a repository whose owner questions Agent Nexus reads",
  gone: "that question is no longer open there",
  "not-installed": "no editor to open it in is installed",
  "launch-failed": "the editor did not start (on Windows a .cmd or .bat launcher such as code.cmd is never run, since that would need a shell; choose an editor with an .exe launcher)",
};

async function questionOpenFromCli(flags: Record<string, string | boolean>): Promise<void> {
  const str = (k: string) => (typeof flags[k] === "string" ? (flags[k] as string) : undefined);
  const r = await openOwnerQuestion(
    {
      tree: str("tree"),
      id: str("id"),
      nth: flags.nth === undefined ? undefined : typeof flags.nth === "string" ? flags.nth : "",
      with: flags.with === undefined ? undefined : String(flags.with),
      dryRun: flags["dry-run"] === true,
    },
    { ...questionSources(), settings: readOpenSettings(openSettingsFile(ROOT)) },
  );
  if (flags.json) console.log(JSON.stringify(r));
  else if (r.ok) console.log(r.program ? `${r.program} ${r.args!.join(" ")}` : `Opened in ${r.target} at line ${r.line}.`);
  else console.error(`error: ${OPEN_ERRORS[r.error]}`);
  if (!r.ok) process.exitCode = 2;
}
