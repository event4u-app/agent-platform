/**
 * Session inventory and lifecycle hooks: sessions (list, preview, rm, restore),
 * hooks, compact, alerts, and the internal __hook-event entry point.
 */

import * as fs from "node:fs";
import { spawnSync } from "node:child_process";
import { activeFor, configDir, die, listProfiles, readLinkAutoConnect, readPaceSuggest, requireProfile, readBinaryPath, ROOT } from "../profiles.js";
import { acLinkWired, chatHint, chatHookInstalled, setChatHook } from "../chat-hint.js";
import { requestStore } from "../link/store.js";
import { ProviderId, provider, resolveBinary } from "../providers.js";
import { armForSession, armsFile, readArms } from "../rebind-arm.js";
import { liveSessionPids } from "../api.js";
import {
  SessionRow,
  assertValidSessionId,
  codexSessionCommand,
  deleteSession,
  listSessions,
  listCodexSessions,
  locateSession,
  locateCodexSession,
  markLive,
  openQuestion,
  restoreSession,
  sharedHistory,
  sweepTrash,
  trashedSessionExists,
} from "../sessions.js";
import { turnInFlight } from "../telemetry.js";
import { readPreview, type SessionPreview } from "../session-preview.js";
import {
  installHooks,
  uninstallHooks,
  hooksInstalled,
  readSettings,
  appendEvent,
  eventFile,
  profileFromConfigDir,
  readEvents,
  waitingSessions,
  hookNotice,
  resumeFields,
  HookEventRecord,
} from "../hooks.js";
import { readTelemetryConfig, writeTelemetryConfig } from "../notify.js";
import { appendNotification } from "../notifications.js";
import { readTmuxRegistry, sendKeysArgs, tmuxSessionName } from "../tmux.js";
import { cacheForRow, contextForRow, desktopScan, formatContext } from "./shared.js";
import { compactCacheLine, formatCache } from "../cache-words.js";

/** Relative age like "3m" / "2h" / "5d" for the sessions table. */
function ageOf(mtimeMs: number): string {
  const s = Math.max(0, Math.round((Date.now() - mtimeMs) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

/**
 * `agent-switch hooks install|uninstall|status [profile]` — manage the
 * lifecycle push hooks in Claude profiles' settings.json. Additive,
 * marker-keyed, idempotent, share-aware (settings.json may be a shared,
 * fork-prone link — after an edit the user should run `share sync`). Claude
 * only (the hook contract is Claude Code's).
 */
/** `agent-switch hooks chat on|off|status [profile]` — the opt-in prompt hook
 *  that tells the conversation about an open switch request (chat-hint.ts). */
function cmdChatHook(action: string | undefined, name?: string): void {
  const a = action ?? "status";
  if (!["on", "off", "status"].includes(a)) die("usage: agent-switch hooks chat on|off|status [profile]");
  const profiles = name ? [requireProfile("claude", name, "hooks")] : listProfiles("claude");
  if (profiles.length === 0) die("no claude profiles");
  let changed = false;
  for (const p of profiles) {
    const cfg = configDir("claude", p);
    if (a === "status") {
      console.log(`claude/${p}: chat hint ${chatHookInstalled(readSettings(cfg)) ? "on" : "off"}`);
      continue;
    }
    const res = setChatHook(cfg, a === "on");
    console.log(`claude/${p}: chat hint ${a} ${res.changed ? "done" : "(no change)"}`);
    changed ||= res.changed;
  }
  if (changed) console.log("\nsettings.json changed. If you use `share on`, run `agent-switch share sync` so the edit propagates and the link is restored.");
}

/** Claude Code's `UserPromptSubmit` hook: one line of context when an open
 *  switch request names this session. Prints nothing and exits 0 on any error. */
export function cmdChatHint(): void {
  try {
    const o = JSON.parse(fs.readFileSync(0, "utf8"));
    const cfg = process.env.CLAUDE_CONFIG_DIR;
    if (!cfg || typeof o?.session_id !== "string") return;
    const who = profileFromConfigDir(cfg, ROOT);
    if (!who || who.provider !== "claude") return;
    const cwd = typeof o.cwd === "string" ? o.cwd : null;
    const line = chatHint({
      session: `claude/${who.profile}/${o.session_id}`,
      requests: requestStore().list(),
      linkConnected: readLinkAutoConnect() && acLinkWired(cfg, cwd),
      paceOn: readPaceSuggest(),
      now: Date.now(),
    });
    if (line) process.stdout.write(line + "\n");
  } catch {
    // never block a prompt
  }
}

export function cmdHooks(sub?: string, name?: string, extra?: string): void {
  if (sub === "chat") return cmdChatHook(name, extra);
  const action = sub ?? "status";
  if (!["install", "uninstall", "status"].includes(action)) {
    die("usage: agent-switch hooks install|uninstall|status [profile]  ·  agent-switch hooks chat on|off|status [profile]");
  }
  const profiles = name ? [requireProfile("claude", name, "hooks")] : listProfiles("claude");
  if (profiles.length === 0) die("no claude profiles");

  let sharedWarn = false;
  for (const p of profiles) {
    const cfg = configDir("claude", p);
    if (action === "status") {
      console.log(`claude/${p}: ${hooksInstalled(readSettings(cfg)) ? "installed" : "not installed"}`);
      continue;
    }
    const res = action === "install" ? installHooks(cfg) : uninstallHooks(cfg);
    console.log(`claude/${p}: ${action} ${res.changed ? "done" : "(no change)"}`);
    if (res.changed) sharedWarn = true;
  }
  if (sharedWarn) {
    console.log(
      "\nsettings.json changed. If you use `share on`, run `agent-switch share sync` so the edit propagates and the link is restored.",
    );
  }
}


/** Idle-guard window per provider (council #10): a Claude turn runs 15–60s, a
 *  Codex turn can be sub-second. In-flight = last transcript entry non-finalized
 *  AND younger than this. */
const IDLE_GUARD_MS: Record<string, number> = { claude: 15_000, codex: 5_000 };

/**
 * `agent-switch compact <profile> [--clear] [--dry-run] [--force] [--provider P]`
 * — type `/compact` (or `/clear`, gated) into the profile's agent-switch-MANAGED
 * tmux pane. MANAGED panes only (registry check); never a user's own terminal.
 * Refuses while a turn is in flight (idle guard) unless --force. Own-session.
 */
export function cmdCompact(providerId: ProviderId, name?: string, flags: Record<string, string | boolean> = {}): void {
  if (providerId !== "claude" && providerId !== "codex") die(`compact supports claude and codex (not ${providerId})`);
  const profile = requireProfile(providerId, name, "compact");
  const clear = !!flags.clear;
  const dryRun = !!flags["dry-run"];
  const force = !!flags.force;
  const literal = clear ? "/clear" : "/compact";

  // 1. resolve the managed pane (profile-keyed; a profile has one managed name).
  const sess = tmuxSessionName(providerId, profile);
  const registry = readTmuxRegistry();
  if (!registry[sess]) {
    die(
      `no agent-switch-managed tmux pane for ${providerId}/${profile}.\n` +
        `We only ever type into panes we own. Start one with:  agent-switch run ${profile} --tmux\n` +
        `Or run this yourself in the session's terminal:  ${literal}`,
    );
  }

  // 2. /clear is destructive — gate behind --force (no interactive confirm in a one-shot CLI).
  if (clear && !force) {
    die("/clear discards the whole conversation. Re-run with --force if you really mean it (or use /compact to summarize instead).");
  }

  // 3. idle guard — never type into a running turn.
  const cfg = configDir(providerId, profile);
  const rows = providerId === "codex" ? listCodexSessions(cfg, 10) : listSessions(cfg, 10);
  if (providerId === "claude") markLive(cfg, rows);
  const target = rows.find((r) => r.live && r.file) ?? rows.find((r) => r.file);
  if (target?.file && !force && turnInFlight(target.file, Date.now(), IDLE_GUARD_MS[providerId] ?? 15_000)) {
    die(`a turn looks in-flight in ${providerId}/${profile} (last entry is unfinished + recent). Wait for it, or pass --force.`);
  }

  // 4. a cold /compact re-reads the whole history uncached — say so, never refuse.
  if (!clear && target) {
    const line = compactCacheLine(cacheForRow(providerId, target, readEvents(eventFile(ROOT, providerId, profile))), Date.now());
    if (line) console.log(line);
  }

  // 5. act (or dry-run).
  const argv = sendKeysArgs(sess, literal);
  if (dryRun) {
    console.log(`[dry-run] tmux ${argv.map((a) => (a.includes(" ") ? `'${a}'` : a)).join(" ")}`);
    return;
  }
  const res = spawnSync("tmux", argv, { stdio: "ignore" });
  if (res.status === 0) console.log(`Sent ${literal} to the managed pane "${sess}".`);
  else die(`tmux send-keys failed (is the pane still open?). Run ${literal} yourself in the session.`);
}

/**
 * `agent-switch alerts on|off|status [--threshold a,b]` — toggle whether the
 * daemon records context/usage crossings into the shared notification log
 * (off by default) and set the per-session context thresholds. Own-session
 * only. (Named `alerts` to avoid the `notify` command, which records a raw
 * notification event into the log.)
 */
export function cmdAlerts(sub?: string, flags: Record<string, string | boolean> = {}): void {
  const action = sub ?? "status";
  const cfg = readTelemetryConfig(ROOT);
  if (typeof flags.threshold === "string") {
    const parsed = flags.threshold.split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0 && n <= 100);
    if (parsed.length === 0) die("--threshold must be a comma-separated list of 1–100 numbers, e.g. --threshold 80,95");
    cfg.contextThresholds = parsed.sort((a, b) => a - b);
    writeTelemetryConfig(ROOT, cfg, [["contextThresholds"]]);
  }
  if (action === "on" || action === "off") {
    cfg.notify = action === "on";
    writeTelemetryConfig(ROOT, cfg, [["notify"]]);
  } else if (action !== "status") {
    die("usage: agent-switch alerts on|off|status [--threshold 80,95]");
  }
  if (flags.json) { console.log(JSON.stringify({ notify: cfg.notify, contextThresholds: cfg.contextThresholds }, null, 2)); return; }
  console.log(`notifications: ${cfg.notify ? "on" : "off"}  ·  context thresholds: ${cfg.contextThresholds.join(", ")}%`);
  if (!cfg.notify && action === "status") {
    console.log("(enable with `agent-switch alerts on`; the daemon records one coalesced notification per cycle when a live session crosses a threshold)");
  }
}

/**
 * Internal: the command Claude runs for each installed hook. Reads the hook's
 * stdin JSON and its own CLAUDE_CONFIG_DIR env, maps the dir back to a profile
 * (works even under a shared settings.json), and appends one event to the ring.
 * Silent + best-effort — a hook must never disrupt the session it fires in.
 */
export function cmdHookEvent(): void {
  try {
    const raw = fs.readFileSync(0, "utf8"); // stdin
    const o = JSON.parse(raw);
    const cfg = process.env.CLAUDE_CONFIG_DIR;
    if (!cfg) return;
    const who = profileFromConfigDir(cfg, ROOT);
    if (!who) return;
    const rec: HookEventRecord = {
      event: typeof o.hook_event_name === "string" ? o.hook_event_name : "unknown",
      source: typeof o.source === "string" ? o.source : undefined,
      sessionId: typeof o.session_id === "string" ? o.session_id : undefined,
      error: typeof o.error === "string" ? o.error : undefined,
      notificationType: typeof o.notification_type === "string" ? o.notification_type : undefined,
      resume: resumeFields(o),
      at: new Date().toISOString(),
    };
    appendEvent(eventFile(ROOT, who.provider, who.profile), rec);
    // Session awareness: surface "Claude needs you / finished / stopped" as a
    // notification the GUI routes to the pet. dedupe=false — each turn is a
    // distinct moment, so a solo session's repeated turns are never collapsed.
    // Best-effort; a hook must never throw.
    const notice = hookNotice(rec, who);
    if (notice) appendNotification(notice, undefined, undefined, false);
  } catch {
    // never throw from a hook
  }
}

export function cmdSessions(
  providerId: ProviderId,
  providerExplicit: boolean,
  name?: string,
  flags: Record<string, string | boolean> = {},
): void {
  if (providerExplicit && providerId !== "claude" && providerId !== "codex") {
    die(`sessions supports claude and codex for now (${providerId} parity is gated on its Phase-0 spike — see scripts/spikes/)`);
  }
  const recentFlag = flags.recent;
  const limit = typeof recentFlag === "string" ? Number(recentFlag) : 10;
  if (!Number.isFinite(limit) || limit < 1) die("--recent must be a positive number");

  const profiles = name ? [requireProfile(providerId, name, "sessions")] : listProfiles(providerId);
  if (profiles.length === 0) die(`no ${providerId} profiles`);

  const all: (SessionRow & { profile: string; surface?: string })[] = [];
  const eventsOf = new Map<string, HookEventRecord[]>();
  // Claude Desktop's own sessions, filed by account (see desktop-sessions.ts).
  const desktop = providerId === "claude" ? desktopScan().rows : [];
  for (const p of profiles) {
    const cfg = configDir(providerId, p);
    // Codex stores date-partitioned rollout files (no encoded-cwd dir); its live
    // detection is not available via the Claude pid-file mechanism, so codex rows
    // stay recent-only (no live marking).
    const rows: (SessionRow & { surface?: string })[] = providerId === "codex" ? listCodexSessions(cfg, limit) : listSessions(cfg, limit);
    if (providerId === "claude") markLive(cfg, rows); // POSIX: pid→cwd→dir match; win32: recent-only
    if (providerId === "claude") {
      const mtime = new Map(rows.map((r) => [r.sessionId, r.mtimeMs]));
      const events = readEvents(eventFile(ROOT, providerId, p));
      eventsOf.set(p, events);
      const waiting = waitingSessions(events, (id) => mtime.get(id) ?? null);
      // Hooks report a prompt; an open question also shows in the transcript itself.
      for (const r of rows) {
        const why = (r.file ? openQuestion(r.file) : null) ?? waiting.get(r.sessionId) ?? null;
        if (why) Object.assign(r, { waiting: true, waitingFor: why });
      }
    }
    const own = new Set(rows.map((r) => r.sessionId));
    for (const d of desktop) if (d.profile === p && !own.has(d.sessionId)) {
      const q = d.file ? openQuestion(d.file) : null;
      rows.push(q ? { ...d, waiting: true, waitingFor: q } : d);
    }
    rows.sort((a, b) => b.mtimeMs - a.mtimeMs);
    all.push(...rows.slice(0, limit).map((r) => ({ ...r, profile: p })));
  }

  // D3: a switch armed for the end of this session's turn.
  const arms = providerId === "claude" ? readArms(armsFile(ROOT)) : {};
  const armedFor = (r: { profile: string; sessionId: string }) => {
    const a = armForSession(arms, r.profile, r.sessionId);
    return a ? { target: a.target, createdAt: a.createdAt, expiresAt: a.expiresAt } : null;
  };
  const cacheOf = (r: SessionRow & { profile: string }) => cacheForRow(providerId, r, eventsOf.get(r.profile) ?? []);
  if (flags.json) {
    console.log(
      JSON.stringify(
        all.map((r) => {
          const c = contextForRow(providerId, r);
          return {
            provider: providerId,
            ...r,
            armed: armedFor(r),
            context: c
              ? { pct: c.pct, contextTokens: c.contextTokens, windowTokens: c.windowTokens, model: c.model, confidence: c.confidence }
              : null,
            cache: cacheOf(r),
          };
        }),
        null,
        2,
      ),
    );
    return;
  }
  const providerFlag = providerId === "claude" ? "" : ` --provider ${providerId}`;
  let any = false;
  for (const p of profiles) {
    const rows = all.filter((r) => r.profile === p);
    if (rows.length === 0) continue;
    any = true;
    console.log(`${providerId}/${p}:`);
    for (const r of rows) {
      const mark = r.live ? "*" : " ";
      const where = r.cwd ?? r.projectDir;
      const summary = r.summary ? `  ${r.summary}` : "";
      const ctx = formatContext(contextForRow(providerId, r));
      const ctxCol = ctx ? `  ${ctx}` : "";
      const cache = formatCache(cacheOf(r));
      const cacheCol = cache ? `  ${cache}` : "";
      console.log(`${mark} ${r.sessionId}  ${where}  ${ageOf(r.mtimeMs)}${ctxCol}${cacheCol}${r.live ? (r.hostStatus ? `  [live: ${r.hostStatus}]` : "  [live]") : ""}${armedFor(r) ? `  [switches to ${armedFor(r)!.target} when this turn ends]` : ""}${summary}`);
    }
  }
  if (!any) {
    console.log(`No sessions found. Sessions appear after a \`${provider(providerId).binary}\` run on a profile.`);
  } else {
    console.log(`\nTake one over with: agent-switch takeover <session-id> --to <profile>${providerFlag}`);
  }
}

/**
 * `agent-switch sessions preview <id> [--provider claude|codex] [--from <profile>]`
 * — the first few conversation turns of ONE session, for the GUI's collapsible
 * preview. Uses the sanctioned bounded reader (src/session-preview.ts, ADR-002):
 * a capped head read, fenced, degraded to an EMPTY preview on any failure or
 * unknown id (never an error — the GUI degrades to "no preview"). Codex is
 * deferred (opaque/often-compressed rollout) → always an empty preview. JSON.
 */
export function cmdSessionsPreview(
  providerId: ProviderId,
  providerExplicit: boolean,
  sessionId?: string,
  flags: Record<string, string | boolean> = {},
): void {
  if (providerExplicit && providerId !== "claude" && providerId !== "codex") {
    die(`sessions preview supports claude and codex (not ${providerId})`);
  }
  if (!sessionId) {
    die("usage: agent-switch sessions preview <session-id> [--provider claude|codex] [--from <profile>]");
  }
  try {
    assertValidSessionId(sessionId);
  } catch (e) {
    die((e as Error).message);
  }

  const empty: SessionPreview = { messages: [], truncated: false };
  const emit = (preview: SessionPreview, profile: string | null, alsoIn: string[] = []) =>
    console.log(JSON.stringify({ provider: providerId, profile, sessionId, ...(alsoIn.length > 0 ? { alsoIn } : {}), ...preview }, null, 2));

  if (providerId === "codex") {
    emit(empty, null); // deferred: opaque, often .zst-compressed rollout blob (ADR-002)
    return;
  }

  // Without --from the active profile is asked first: an id two profiles share
  // is the active one's, and the other holders are named, never read.
  const active = activeFor("claude");
  const candidates = typeof flags.from === "string"
    ? [requireProfile("claude", flags.from, "sessions preview --from")]
    : listProfiles("claude").sort((a, b) => Number(b === active) - Number(a === active));
  const hits = candidates
    .map((p) => ({ profile: p, loc: locateSession(configDir("claude", p), sessionId) }))
    .filter((h) => h.loc !== null);
  if (hits.length === 0) {
    emit(empty, null); // unknown id → empty preview, never an error
    return;
  }
  const { profile, loc } = hits[0] as { profile: string; loc: NonNullable<ReturnType<typeof locateSession>> };
  const alsoIn = hits.slice(1).map((h) => h.profile);
  if (alsoIn.length > 0) {
    console.error(`session ${sessionId} is also in claude profile ${alsoIn.join(", ")}; showing ${profile}. Pick another with --from <profile>.`);
  }
  emit(readPreview("claude", loc.jsonl) ?? empty, profile, alsoIn);
}

/**
 * `agent-switch sessions rm <id> [--provider claude|codex] [--from <profile>]
 * [--purge] [--yes] [--ack <id>] [--json]` — delete ONE session. Claude: a
 * recoverable trash-move (undo via `sessions restore`), `--purge` for true
 * deletion. Codex: the native `codex archive` (trash) / `codex delete` (purge),
 * because Codex owns its store format (.zst / indexes). Guards: strict id
 * validation, no-`--force`-over-live (Claude pids re-checked HERE; Codex mtime
 * freshness), multi-profile ambiguity refusal, shared-history acknowledgment.
 * `--yes` is mandatory (the GUI passes it after its own confirmation).
 */
export function cmdSessionsRm(
  providerId: ProviderId,
  providerExplicit: boolean,
  sessionId?: string,
  flags: Record<string, string | boolean> = {},
): void {
  if (providerExplicit && providerId !== "claude" && providerId !== "codex") {
    die(`sessions rm supports claude and codex (not ${providerId})`);
  }
  if (!sessionId) {
    die("usage: agent-switch sessions rm <session-id> [--provider claude|codex] [--from <profile>] [--purge] [--yes] [--json]");
  }
  try {
    assertValidSessionId(sessionId);
  } catch (e) {
    die((e as Error).message);
  }
  const purge = !!flags.purge;
  const json = !!flags.json;
  if (!flags.yes) die("refusing to delete without --yes (the GUI passes it after its own confirmation)");

  if (providerId === "codex") return sessionsRmCodex(sessionId, flags, purge, json);

  const candidates = typeof flags.from === "string"
    ? [requireProfile("claude", flags.from, "sessions rm --from")]
    : listProfiles("claude");
  const hits = candidates
    .map((p) => ({ profile: p, loc: locateSession(configDir("claude", p), sessionId) }))
    .filter((h) => h.loc !== null);
  if (hits.length === 0) die(`session ${sessionId} not found in any claude profile (see: agent-switch sessions)`);
  if (hits.length > 1) {
    die(`session ${sessionId} exists in MULTIPLE profiles (${hits.map((h) => h.profile).join(", ")}) — pick one with --from`);
  }
  const { profile, loc } = hits[0] as { profile: string; loc: NonNullable<ReturnType<typeof locateSession>> };
  const cfg = configDir("claude", profile);

  // Live-guard, re-checked at exec time. --force does NOT override delete.
  const livePids = liveSessionPids(cfg);
  if (livePids.length > 0) {
    die(`profile "${profile}" has live Claude sessions (PIDs ${livePids.join(", ")}). Stop the session first — --force does not override delete.`);
  }

  // Shared-history: deleting removes the transcript for EVERY profile sharing the tree.
  const sharers = listProfiles("claude").filter(
    (p) => p !== profile && sharedHistory(cfg, configDir("claude", p)),
  );
  if (sharers.length > 0 && flags.ack !== sessionId) {
    die(`profiles [${sharers.join(", ")}] share this history tree — deleting removes the session for all of them. Re-run with --ack ${sessionId} to confirm.`);
  }

  const res = deleteSession(loc, { purge });
  sweepTrash(cfg);
  if (json) {
    console.log(JSON.stringify({ provider: "claude", profile, sessionId, ...res }, null, 2));
    return;
  }
  if (res.mode === "trash") {
    console.log(`Trashed claude session ${sessionId} from "${profile}". Restore: agent-switch sessions restore ${res.trashId} --from ${profile}`);
  } else {
    console.log(`Purged claude session ${sessionId} from "${profile}" (irreversible).`);
    if (res.residue.length) console.log(`  could not remove: ${res.residue.join(", ")}`);
  }
}

/** Codex delete path — native `codex archive`/`delete` in the profile's
 *  CODEX_HOME (codex exits 0 even on not-found, so success is read from output). */
function sessionsRmCodex(sessionId: string, flags: Record<string, string | boolean>, purge: boolean, json: boolean): void {
  const candidates = typeof flags.from === "string"
    ? [requireProfile("codex", flags.from, "sessions rm --from")]
    : listProfiles("codex");
  const hits = candidates
    .map((p) => ({ profile: p, loc: locateCodexSession(configDir("codex", p), sessionId) }))
    .filter((h) => h.loc !== null);
  if (hits.length === 0) die(`session ${sessionId} not found in any codex profile`);
  if (hits.length > 1) {
    die(`session ${sessionId} exists in MULTIPLE codex profiles (${hits.map((h) => h.profile).join(", ")}) — pick one with --from`);
  }
  const { profile, loc } = hits[0] as { profile: string; loc: NonNullable<ReturnType<typeof locateCodexSession>> };
  const cfg = configDir("codex", profile);

  // Codex has no live-pid signal → mtime-freshness proxy; typed --ack overrides.
  const ageMs = Date.now() - fs.statSync(loc.rollout).mtimeMs;
  if (ageMs < 60_000 && flags.ack !== sessionId) {
    die(`codex session ${sessionId} was written ${Math.round(ageMs / 1000)}s ago and may be live (codex has no liveness signal). Re-run with --ack ${sessionId} if it is idle.`);
  }

  const action = purge ? "delete" : "archive";
  const p = provider("codex");
  const env: NodeJS.ProcessEnv = { ...process.env, [p.envVar]: cfg };
  const r = spawnSync(resolveBinary(p.binary, readBinaryPath(p.id)), codexSessionCommand(action, sessionId), { env, encoding: "utf8" });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  if (/no .*session.*found/i.test(out)) die(`codex could not find session ${sessionId} in "${profile}": ${out}`);
  if (r.status && r.status !== 0) die(`codex ${action} failed: ${out || `exit ${r.status}`}`);
  if (json) {
    console.log(JSON.stringify({ provider: "codex", profile, sessionId, mode: purge ? "purge" : "trash", action }, null, 2));
    return;
  }
  console.log(
    purge
      ? `Deleted codex session ${sessionId} from "${profile}" via \`codex delete\` (irreversible).`
      : `Archived codex session ${sessionId} from "${profile}" via \`codex archive\`. Restore: agent-switch sessions restore ${sessionId} --provider codex --from ${profile}`,
  );
}

/**
 * `agent-switch sessions restore <handle> [--provider codex] [--from <profile>]`
 * — undo a delete. Claude: `<handle>` is the trash-id; the owning profile is
 * scanned (or `--from`). Codex: `<handle>` is the session id; runs native
 * `codex unarchive` and needs `--from` for the CODEX_HOME.
 */
export function cmdSessionsRestore(
  providerId: ProviderId,
  providerExplicit: boolean,
  handle?: string,
  flags: Record<string, string | boolean> = {},
): void {
  if (providerExplicit && providerId !== "claude" && providerId !== "codex") {
    die(`sessions restore supports claude and codex (not ${providerId})`);
  }
  if (!handle) die("usage: agent-switch sessions restore <trash-id|session-id> [--provider codex] [--from <profile>]");

  if (providerId === "codex") {
    try {
      assertValidSessionId(handle);
    } catch (e) {
      die((e as Error).message);
    }
    if (typeof flags.from !== "string") die("codex restore needs --from <profile> (the session's home)");
    const profile = requireProfile("codex", flags.from, "sessions restore --from");
    const p = provider("codex");
    const env: NodeJS.ProcessEnv = { ...process.env, [p.envVar]: configDir("codex", profile) };
    const r = spawnSync(resolveBinary(p.binary, readBinaryPath(p.id)), codexSessionCommand("unarchive", handle), { env, encoding: "utf8" });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
    if (/no .*session.*found/i.test(out)) die(`codex could not find an archived session ${handle} in "${profile}": ${out}`);
    console.log(`Unarchived codex session ${handle} in "${profile}".`);
    return;
  }

  const candidates = typeof flags.from === "string"
    ? [requireProfile("claude", flags.from, "sessions restore --from")]
    : listProfiles("claude");
  const owner = candidates.find((p) => trashedSessionExists(configDir("claude", p), handle));
  if (!owner) {
    die(`no trashed session "${handle}" found${typeof flags.from === "string" ? ` in ${flags.from}` : ""} (use the trash-id printed when you deleted it)`);
  }
  const r = restoreSession(configDir("claude", owner), handle);
  console.log(`Restored claude session to ${r.restored} in "${owner}".`);
}
