/**
 * Which profile a start resolves to: dir, map, unmap, mappings, guard, picks, pool.
 */

import {
  configDir,
  die,
  identity,
  listProfiles,
  profileExists,
  requireProfile,
  activeFor,
  isDisabled,
  sharesDefaultLogin,
  readBinaryPath,
  readGuard,
  readJson,
  readStrategy,
  setStrategy,
  setGuard,
} from "../profiles.js";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { ProviderId, PROVIDER_IDS, provider, resolveBinary } from "../providers.js";
import { continuationReach } from "../continuation-reach.js";
import { readProtection } from "../protection.js";
import {
  POOL_PREFIX,
  addPoolMember,
  createPool,
  deletePool,
  findPool,
  isPoolRef,
  poolIdOf,
  readPools,
  removePoolMember,
  renamePool,
  suggestPoolsFromLabels,
} from "../pools.js";
import { START_STRATEGIES, resolveForDir, type StartStrategy } from "../dir-resolve.js";
import { appendPick, readPicks, PICKS_MAX_LINES } from "../picks.js";
import { admissionRefusal } from "../start-admission.js";
import { askLines, canAsk, parseChoice } from "../unbound-ask.js";
import * as readline from "node:readline";
import { GUARD_POLICIES, GUARD_REFUSED_EXIT, GuardPolicy, OVERRIDE_ENV, isGuardPolicy } from "../single-load.js";
import { mappingRows, normalizeRemoteKey, remoteRows, removeMapping, removeRemoteMapping, resolveMapping, setMapping, setPaused, setRemoteMapping, normalizePath } from "../mappings.js";
import { liveSessionPids } from "../api.js";
import { assertValidSessionId, encodeProjectDir, locateCodexSession, locateSession, newestTranscriptMs, readSessionHeader } from "../sessions.js";
import { pinSession, sessionRequest, type SessionRequest } from "../session-pin.js";
import { cachedUsage, checkSingleLoad, launch, logActivity, parseMemberArg, syncClaudeProfile, tildePath } from "./shared.js";

/** Profile names are validated by `profileDir`, which exits on a bad name —
 *  a pool ref or a stale mapping must never kill the shell wrapper's hot path. */
function profileExistsSafe(providerId: ProviderId, name: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(name) && profileExists(providerId, name);
}

/** Claude's account per organization (email + org uuid); null where either is
 *  unknown — an unknown org must not fold two accounts into one. */
function accountKey(providerId: ProviderId, name: string): string | null {
  if (providerId !== "claude") return null;
  const a = readJson(path.join(configDir(providerId, name), ".claude.json"))?.oauthAccount;
  const email = typeof a?.emailAddress === "string" ? a.emailAddress.toLowerCase() : null;
  const org = typeof a?.organizationUuid === "string" && a.organizationUuid ? a.organizationUuid : null;
  return email && org ? `${email}\u0000${org}` : null;
}

/** The profile's login key, when it exists and is known. */
const loginKey = (providerId: ProviderId, n: string) => (profileExistsSafe(providerId, n) ? accountKey(providerId, n) : null);

/**
 * Whether a start leaves `n` out: named in `exclude`, or signed into the same
 * login as a named one — its limits are that login's, so it is out too.
 */
function excludedBy(providerId: ProviderId, exclude: readonly string[]): (n: string) => boolean {
  if (exclude.length === 0) return () => false;
  const keys = new Set(exclude.map((n) => loginKey(providerId, n)).filter((k): k is string => k !== null));
  return (n) => exclude.includes(n) || (keys.size > 0 && keys.has(loginKey(providerId, n) ?? ""));
}

export function resolveDir(
  providerId: ProviderId,
  plain = false,
  cwd = process.cwd(),
  exclude: readonly string[] = [],
): { name: string | null; why: string[]; blocked?: string; note?: string; ask?: string[]; identity?: string | null } {
  // The account each candidate was judged on, so the start can be held to it.
  const seen = new Map<string, string | null>();
  const signedInAs = (n: string) => {
    if (!seen.has(n)) seen.set(n, identity(providerId, n));
    return seen.get(n) ?? null;
  };
  const keyOf = (n: string) => loginKey(providerId, n);
  const excluded = excludedBy(providerId, exclude);
  const picked = resolveForDir({
    providerId,
    mapping: plain ? null : resolveMapping(cwd, providerId),
    names: listProfiles(providerId),
    threshold: (n) => readProtection(providerId, n).thresholdPct,
    active: activeFor(providerId),
    exists: (n) => profileExistsSafe(providerId, n),
    signedIn: (n) => signedInAs(n) !== null,
    // An excluded account is out for THIS start only — the caller just saw it
    // fail (a limit, an outage) and asks for another one. Its limits are the
    // account's, so every profile signed into that same account is out too.
    disabled: (n) => isDisabled(providerId, n) || excluded(n),
    sharesDefaultLogin: (n) => profileExistsSafe(providerId, n) && sharesDefaultLogin(providerId, n),
    account: keyOf,
    pool: (id) => findPool(id),
    usage: (n) => cachedUsage(providerId, n),
    // Only providers that write a live-session signal can report one. A start
    // from inside a session on that profile (its env var inherited) is a child,
    // not a second load, so the profile does not count as busy for it.
    live: (n) => {
      const p = provider(providerId);
      const dir = configDir(providerId, n);
      return p.hasLiveSessionSignal && process.env[p.envVar] !== dir && liveSessionPids(dir).length > 0;
    },
    guard: readGuard(),
    strategy: readStrategy(providerId),
    now: Date.now(),
    displayPath: tildePath,
  });
  const r = picked.name ? { ...picked, identity: signedInAs(picked.name) } : picked;
  // The resolver says "disabled" for any account it may not use; name the
  // caller's exclusion as such so `picks` does not read like a setting changed.
  return exclude.length === 0 ? r : { ...r, why: r.why.map((w) => w.replace(/^Skipped (\S+?\/(\S+)): disabled$/, (m, key, n) => (excluded(n) && !isDisabled(providerId, n) ? `Skipped ${key}: excluded by the caller` : m))) };
}

/** What a start that names a session got: where it lives, and what that overrode. */
export interface SessionPick {
  /** The session id, or null for `--continue` (the newest one in this folder). */
  id: string | null;
  profile: string;
  reason: string;
  /** The folder rule or pick the session overrode, when it differs. */
  overrides?: string;
  /** Set when the holder cannot take the start: the sentence that says why and how to fix it. */
  problem?: string;
}

type StartResolution = ReturnType<typeof resolveDir> & { session?: SessionPick };

/** Does `name` hold the requested session: its transcript's mtime, or null. */
function holdsSession(providerId: ProviderId, name: string, req: SessionRequest): number | null {
  const dir = configDir(providerId, name);
  if (req.kind === "continue") return providerId === "claude" ? newestTranscriptMs(dir, process.cwd()) : null;
  if (providerId === "claude") return locateSession(dir, req.id) ? 1 : null;
  if (providerId === "codex") return locateCodexSession(dir, req.id) ? 1 : null;
  return null;
}

/** Why a holder cannot take the start, with the command that fixes it; null when it can.
 *  `excluded` is the start's own exclusion, by name and by login (see {@link excludedBy}). */
function holderProblem(providerId: ProviderId, name: string, excluded: (n: string) => boolean): { word: string; fix: string | null } | null {
  const flag = providerId === "claude" ? "" : ` --provider ${providerId}`;
  if (isDisabled(providerId, name)) return { word: "disabled", fix: `turn it back on with \`agent-nexus enable${flag} ${name}\`` };
  if (excluded(name)) return { word: "excluded from this start", fix: null };
  if (identity(providerId, name) === null) return { word: "signed out", fix: `sign it in with \`agent-nexus login${flag} ${name}\`` };
  return null;
}

/** Same folder, compared the way the file system does (symlinks resolved; case-blind on Windows). */
function samePath(a: string, b: string): boolean {
  const real = (p: string) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return p.replace(/[\\/]+$/, "");
    }
  };
  const [x, y] = [real(a), real(b)];
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/**
 * The profile whose config dir the caller already put in the provider's env var
 * (`CLAUDE_CONFIG_DIR=… claude`, a managed tmux pane), or null. Only a dir of a
 * profile of ours that can take the start (signed in, not disabled, not
 * excluded by name or login) counts — anything else is routed over, as before.
 * Antigravity's lever is HOME, which is always set, so it is never a choice.
 */
function keptByCaller(providerId: ProviderId, excluded: (n: string) => boolean): string | null {
  const p = provider(providerId);
  const set = process.env[p.envVar];
  if (p.envVar === "HOME" || !set) return null;
  const n = listProfiles(providerId).find((x) => samePath(set, configDir(providerId, x)));
  return n && holderProblem(providerId, n, excluded) === null ? n : null;
}

/**
 * {@link resolveDir} for a start whose command line is known. A session the
 * command line names (`--resume <id>`, `--continue`, `codex resume <id>`) wins
 * over a config dir the caller kept, over a folder rule — even one that would
 * refuse — over balance and over the `ask` strategy, since no other account can
 * open it. A holder that cannot take the start is reported in `session.problem`
 * and the start routes as before. `keepCaller`: a config dir the caller set to
 * one of our usable profiles stays (the shell wrapper's path) when no session
 * says otherwise.
 */
export function resolveStart(
  providerId: ProviderId,
  opts: { plain?: boolean; exclude?: readonly string[]; wrapped?: readonly string[] | null; keepCaller?: boolean } = {},
): StartResolution {
  const exclude = opts.exclude ?? [];
  const excluded = excludedBy(providerId, exclude);
  const kept = opts.keepCaller ? keptByCaller(providerId, excluded) : null;
  const keptLine = kept ? `${provider(providerId).envVar}=${tildePath(configDir(providerId, kept))}, set by the caller (${providerId}/${kept})` : null;
  const r: ReturnType<typeof resolveDir> = kept
    ? { name: kept, identity: identity(providerId, kept), why: [`Kept ${keptLine}`] }
    : resolveDir(providerId, !!opts.plain, process.cwd(), exclude);
  const req = opts.wrapped ? sessionRequest(providerId, opts.wrapped) : null;
  if (!req) return r;
  const pin = pinSession(providerId, req, {
    names: listProfiles(providerId),
    holds: (n) => holdsSession(providerId, n, req),
    problem: (n) => holderProblem(providerId, n, excluded)?.word ?? null,
    preferred: r.name,
  });
  if (!pin) return r;
  const id = req.kind === "id" ? req.id : null;
  if ("unusable" in pin) {
    const fix = holderProblem(providerId, pin.unusable, excluded)?.fix;
    const problem = `${pin.reason}, which is ${pin.problem}${fix ? ` — ${fix}, then start it again` : ""}; starting as usual for now`;
    return { ...r, why: [cap(problem), ...r.why], session: { id, profile: `${providerId}/${pin.unusable}`, reason: pin.reason, problem } };
  }
  const mapping = opts.plain || kept ? null : resolveMapping(process.cwd(), providerId);
  const target = (name: string) => (isPoolRef(name) ? name : `${providerId}/${name}`);
  const overrides =
    kept && kept !== pin.holder
      ? `the caller's ${keptLine}`
      : mapping && (r.blocked || r.name !== pin.holder)
        ? `the folder rule ${tildePath(mapping.path)} → ${target(mapping.name)}`
        : r.name && r.name !== pin.holder
          ? `the pick ${providerId}/${r.name}`
          : undefined;
  const line = `${pin.reason}${overrides ? ` (overrides ${overrides})` : ""}`;
  return {
    name: pin.holder,
    identity: identity(providerId, pin.holder),
    why: [cap(line)],
    session: { id, profile: `${providerId}/${pin.holder}`, reason: pin.reason, ...(overrides ? { overrides } : {}) },
  };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The one stderr line a session-named start gets. */
function sessionLine(s: SessionPick): string {
  return s.problem ?? `${s.reason}${s.overrides ? ` (overrides ${s.overrides})` : ""}`;
}

/**
 * Resolve which profile a shell wrapper should load: directory mapping (nearest
 * ancestor of CWD) > active-for-provider. Empty output → the wrapper falls back
 * to the default config dir.
 *
 * With `--guard`, stdout is unchanged (the wrapper still reads the path from
 * it) and notes go to STDERR. Only a folder rule that cannot be served exits
 * {@link GUARD_REFUSED_EXIT}; a busy account never does — the resolver moves to
 * a free one or shares the best. The distinct exit code lets the wrapper block
 * on that refusal without ever blocking on a missing or older `agent-nexus`.
 *
 * `wrapped` is the start's own command line (everything after `--`): a session
 * it names takes the start to the account holding it (see {@link resolveStart}),
 * in the plain start and in the `--launch` one alike. With `--guard`, a config
 * dir the caller already set to one of our profiles is kept — also for an older
 * snippet that passes no arguments.
 */
export async function cmdDir(
  providerId: ProviderId,
  guarded = false,
  json = false,
  plain = false,
  exclude: readonly string[] = [],
  launchable = false,
  wrapped: readonly string[] | null = null,
): Promise<void> {
  // Only the wrapper's call (`--guard`) keeps a caller-set config dir: the app's own
  // `dir --json` (and the tray's start from it) must not follow the app's environment.
  const resolved = resolveStart(providerId, { plain, exclude, wrapped, keepCaller: guarded });
  const r = guarded && !json && resolved.ask && canAsk({ stdin: !!process.stdin.isTTY, stderr: !!process.stderr.isTTY }) ? await askForAccount(providerId, resolved) : resolved;
  if (json) {
    console.log(
      JSON.stringify(
        {
          profile: r.name ? `${providerId}/${r.name}` : null,
          configDir: r.name ? configDir(providerId, r.name) : null,
          why: r.why,
          ...(r.blocked ? { blocked: r.blocked } : {}),
          ...(r.note ? { note: r.note } : {}),
          ...(r.ask ? { ask: r.ask } : {}),
          ...(resolved.session ? { session: resolved.session } : {}),
        },
        null,
        2,
      ),
    );
    if (r.blocked) process.exit(GUARD_REFUSED_EXIT);
    return;
  }
  // A wrapped start is a real pick — record it for `agent-nexus picks`. A start
  // that names a session is one too, and says where the session took it.
  const session = resolved.session;
  if (guarded || session) appendPick({ provider: providerId, chosen: r.name ? `${providerId}/${r.name}` : null, why: r.why, blocked: r.blocked, note: r.note ?? (session ? sessionLine(session) : undefined) });
  if (session) console.error(`agent-nexus: ${sessionLine(session)}.`);
  // A folder rule that cannot be served refuses — starting on an account
  // outside the rule is the one outcome the rule exists to prevent.
  if (r.blocked) {
    console.error(`agent-nexus: not starting here — ${r.blocked}.`);
    process.exit(GUARD_REFUSED_EXIT);
  }
  const name = r.name;
  if (!name) return;
  // The shell wrapper starts the binary itself right after this, so this is the last stop before a start.
  if (guarded) {
    if (providerId === "claude") syncClaudeProfile(configDir(providerId, name));
    const refused = admissionRefusal(`${providerId}/${name}`, r.identity ?? null, identity(providerId, name));
    if (refused) {
      console.error(`agent-nexus: not starting here — ${refused}.`);
      process.exit(GUARD_REFUSED_EXIT);
    }
  }
  // `--launch`: the wrapper may hand this start to `launch` (src/commands/launch.ts); the prefix says this CLI has it.
  console.log(`${launchable && guarded && (providerId === "claude" || providerId === "codex") ? "launch:" : ""}${configDir(providerId, name)}`);
  if (!guarded) return;
  // The resolver already moved off a busy account where a free one exists, so
  // a wrapped start that lands on a busy account has no better option: it is
  // shared, never refused. One line says so.
  if (r.note) {
    console.error(`agent-nexus: ${r.note}.`);
    return;
  }
  const guard = checkSingleLoad(providerId, name);
  if (guard.verdict === "allow") return;
  const n = guard.inspection.sessions.length;
  console.error(`agent-nexus: ${providerId}/${name} already has ${n} live session${n === 1 ? "" : "s"} — starting another one on it.`);
}

/** Strategy `ask` at a terminal: the person picks; no answer starts nothing. */
async function askForAccount(providerId: ProviderId, r: ReturnType<typeof resolveDir>): Promise<ReturnType<typeof resolveDir>> {
  const choices = r.ask ?? [];
  for (const line of askLines(providerId, choices, r.name)) process.stderr.write(`${line}\n`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  const answer: string = await new Promise((resolve) => {
    rl.question("> ", resolve);
    rl.on("close", () => resolve("\u0000"));
  });
  rl.close();
  const chosen = parseChoice(answer, choices, r.name);
  if (!chosen) return { ...r, name: null, blocked: "no account was chosen" };
  return { ...r, name: chosen, identity: identity(providerId, chosen), why: [...r.why, `Chosen at the prompt: ${providerId}/${chosen}`] };
}

export function cmdMap(providerId: ProviderId, name?: string, dir?: string, flags: Record<string, string | boolean> = {}): void {
  if ("remote" in flags) return mapRemote(providerId, name, flags);
  if (flags.pause || flags.resume) {
    // `map --pause [dir]`: the positional is the folder, there is no profile.
    const target = name ?? process.cwd();
    const on = !!flags.pause;
    if (!setPaused(target, providerId, on)) die(`no mapping for ${target} (${providerId})`);
    console.log(on
      ? `Paused the ${providerId} rule for ${normalizePath(target)} — it stays listed but no longer picks the account. Resume: agent-nexus map --resume ${target}`
      : `Resumed the ${providerId} rule for ${normalizePath(target)}.`);
    return;
  }
  if (name && isPoolRef(name)) {
    const pool = findPool(poolIdOf(name));
    if (!pool) die(`no pool "${poolIdOf(name)}" — create it with: agent-nexus pool create <name>`);
    const key = setMapping(dir ?? process.cwd(), providerId, `${POOL_PREFIX}${pool.id}`);
    console.log(`Mapped ${key} -> pool ${pool.id} (${providerId})`);
    console.log(`\`${provider(providerId).binary}\` here starts on the ${providerId} member of "${pool.name}" with the most fresh headroom. See why: agent-nexus dir --json`);
    return;
  }
  const n = requireProfile(providerId, name, `map [--provider ${providerId}] <profile|pool:<id>> [dir]`);
  const key = setMapping(dir ?? process.cwd(), providerId, n);
  console.log(`Mapped ${key} -> ${providerId}/${n}`);
  console.log(`\`${provider(providerId).binary}\` in this directory (and subdirectories) now uses this profile.`);
}

/** `map <name|pool:<id>> --remote <host/owner[/repo]|url>` — bind every
 *  clone of a remote, wherever it is checked out. */
function mapRemote(providerId: ProviderId, name: string | undefined, flags: Record<string, string | boolean>): void {
  const usage = `map [--provider ${providerId}] <profile|pool:<id>> --remote <host/owner[/repo]>`;
  if (flags.pause || flags.resume) die("a remote binding cannot be paused — remove it with: agent-nexus unmap --remote <host/owner[/repo]>");
  const key = typeof flags.remote === "string" ? normalizeRemoteKey(flags.remote) : null;
  if (!key) die(`usage: agent-nexus ${usage} (e.g. github.com/acme or github.com/acme/widgets)`);
  let target: string;
  if (name && isPoolRef(name)) {
    const pool = findPool(poolIdOf(name));
    if (!pool) die(`no pool "${poolIdOf(name)}" — create it with: agent-nexus pool create <name>`);
    target = `${POOL_PREFIX}${pool.id}`;
  } else {
    target = requireProfile(providerId, name, usage);
  }
  setRemoteMapping(key, providerId, target);
  console.log(`Mapped remote ${key} -> ${isPoolRef(target) ? `pool ${poolIdOf(target)}` : `${providerId}/${target}`} (${providerId})`);
  console.log(`\`${provider(providerId).binary}\` in any clone whose origin is under ${key} uses it, unless a folder rule at or below the repo root says otherwise. See why: agent-nexus dir --json`);
}

export function cmdUnmap(providerId: ProviderId | undefined, dir?: string, remote?: string): void {
  if (remote !== undefined) {
    if (removeRemoteMapping(remote, providerId)) console.log(`Removed remote binding ${normalizeRemoteKey(remote)}${providerId ? ` (${providerId})` : ""}`);
    else die(`no remote binding for ${remote}${providerId ? ` (${providerId})` : ""}`);
    return;
  }
  const target = dir ?? process.cwd();
  if (removeMapping(target, providerId)) console.log(`Removed mapping for ${target}${providerId ? ` (${providerId})` : ""}`);
  else die(`no mapping for ${target}${providerId ? ` (${providerId})` : ""}`);
}

export function cmdMappings(json = false): void {
  const rows = mappingRows();
  const remotes = remoteRows();
  if (json) {
    console.log(JSON.stringify([
      ...rows.map((r) => ({ path: r.path, provider: r.provider, target: r.name, paused: r.paused })),
      ...remotes.map((r) => ({ remote: r.remote, provider: r.provider, target: r.name, paused: false })),
    ]));
    return;
  }
  if (rows.length === 0 && remotes.length === 0) {
    console.log("No directory mappings. Create one with: agent-nexus map <profile> [dir]");
    return;
  }
  const show = (where: string, provider: ProviderId, name: string) => (isPoolRef(name) ? `${where} -> ${name} (${provider})` : `${where} -> ${provider}/${name}`);
  for (const r of rows) {
    const line = show(r.path, r.provider, r.name);
    console.log(r.paused ? `${line}  [paused]` : line);
  }
  for (const r of remotes) console.log(show(`remote ${r.remote}`, r.provider, r.name));
}

/**
 * `agent-nexus guard [block|warn|off]` — read or set the single-load policy.
 * The bare form also reports what is loaded RIGHT NOW, because "what is my
 * policy" and "is anything currently doubled" are the same question in practice.
 */
export function cmdGuard(value?: string, json = false): void {
  if (value !== undefined) {
    if (!isGuardPolicy(value)) {
      die(`unknown guard policy "${value}" (choose: ${GUARD_POLICIES.join(", ")})`);
    }
    setGuard(value);
    logActivity("guard", null, `set ${value}`, "user ran `agent-nexus guard`");
  }
  const policy = readGuard();

  // Every profile of every provider that can report a live session.
  const rows: { provider: ProviderId; name: string; sessions: number }[] = [];
  for (const pid of PROVIDER_IDS) {
    if (!provider(pid).hasLiveSessionSignal) continue;
    for (const n of listProfiles(pid)) {
      const count = liveSessionPids(configDir(pid, n)).length;
      if (count > 0) rows.push({ provider: pid, name: n, sessions: count });
    }
  }

  if (json) {
    console.log(JSON.stringify({ policy, loaded: rows }, null, 2));
    return;
  }

  const explain: Record<GuardPolicy, string> = {
    block: "a second session moves to a free profile, and shares the best one when none is free",
    warn: "a second session is reported, then allowed",
    off: "no check at all",
  };
  console.log(`Single-load guard: ${policy} — ${explain[policy]}.`);

  if (rows.length === 0) {
    console.log("No profile is currently loaded by a live session.");
  } else {
    console.log("");
    for (const r of rows) {
      const doubled = r.sessions > 1;
      const mark = doubled ? "⚠️ " : "  ";
      const detail = doubled ? `loaded ${r.sessions}× — no free profile was left` : "1 live session";
      console.log(`${mark} ${`${r.provider}/${r.name}`.padEnd(24)} ${detail}`);
    }
  }

  const inert = PROVIDER_IDS.filter((pid) => !provider(pid).hasLiveSessionSignal && listProfiles(pid).length > 0);
  if (inert.length > 0) {
    console.log("");
    console.log(`Not covered: ${inert.join(", ")} — these CLIs do not register a running session on disk,`);
    console.log("so agent-nexus has no way to tell a second load from a first.");
  }
  if (policy !== "off") {
    console.log("");
    console.log(`Override once: ${OVERRIDE_ENV}=1 <binary>    ·    Change: agent-nexus guard <${GUARD_POLICIES.join("|")}>`);
  }
}

export function cmdPicks(flags: Record<string, string | boolean>): void {
  const limit = typeof flags.limit === "string" ? Number(flags.limit) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) die("--limit must be a whole number of at least 1");
  const entries = readPicks(limit ?? (flags.json ? undefined : 20));
  if (flags.json) return void console.log(JSON.stringify({ entries, capacity: PICKS_MAX_LINES }, null, 2));
  if (entries.length === 0) return void console.log("No picks recorded yet. A start through the shell wrapper records one.");
  for (const e of entries) {
    const what = e.blocked ? `refused — ${e.blocked}` : (e.chosen ?? `${e.provider} default install`);
    console.log(`${e.at}  ${what}${e.note ? `  (${e.note})` : ""}`);
    for (const w of e.why) console.log(`    ${w}`);
  }
}

function poolMappings(id: string): string[] {
  return [
    ...mappingRows().filter((r) => r.name === `${POOL_PREFIX}${id}`).map((r) => `${r.path} (${r.provider})`),
    ...remoteRows().filter((r) => r.name === `${POOL_PREFIX}${id}`).map((r) => `remote ${r.remote} (${r.provider})`),
  ];
}

export function cmdPool(sub: string | undefined, args: string[], flags: Record<string, string | boolean>): void {
  const usageLine =
    "usage: agent-nexus pool [list] [--json] | pool create <name> | pool rename <id> <name> | pool delete <id> | pool add <id> <provider/name> | pool remove <id> <provider/name> | pool suggest [--confirm] [--json]";
  const json = !!flags.json;
  const out = (v: unknown, text: string) => console.log(json ? JSON.stringify(v, null, 2) : text);
  try {
    switch (sub) {
      case undefined:
      case "list": {
        const pools = readPools().map((p) => ({ ...p, rules: poolMappings(p.id) }));
        if (json) return void console.log(JSON.stringify(pools, null, 2));
        if (pools.length === 0) return void console.log("No pools. Pools are optional — create one with: agent-nexus pool create <name>");
        for (const p of pools) {
          console.log(`${p.id}  "${p.name}"  ${p.members.length ? p.members.join(", ") : "(no members)"}${p.rules.length ? `  · folders: ${p.rules.join(", ")}` : ""}`);
        }
        return;
      }
      case "create": {
        if (!args[0]) die(usageLine);
        const p = createPool(args.join(" "));
        logActivity("pool", p.id, "created", "user ran `agent-nexus pool create`");
        return out(p, `Created pool ${p.id} ("${p.name}"). Add members: agent-nexus pool add ${p.id} <provider/name>`);
      }
      case "rename": {
        if (!args[0] || !args[1]) die(usageLine);
        const p = renamePool(args[0], args.slice(1).join(" "));
        logActivity("pool", p.id, `renamed to "${p.name}"`, "user ran `agent-nexus pool rename`");
        return out(p, `Pool ${p.id} is now called "${p.name}" (its id and folder rules are unchanged).`);
      }
      case "delete": {
        if (!args[0]) die(usageLine);
        const rules = poolMappings(args[0]);
        if (rules.length > 0) die(`pool "${args[0]}" is used by folder rules: ${rules.join(", ")}. Remove them first (agent-nexus unmap <dir>).`);
        deletePool(args[0]);
        logActivity("pool", args[0], "deleted", "user ran `agent-nexus pool delete`");
        return out({ deleted: args[0] }, `Deleted pool ${args[0]}. Its profiles are untouched.`);
      }
      case "add":
      case "remove": {
        if (!args[0]) die(usageLine);
        const m = parseMemberArg(args[1], usageLine);
        if (sub === "add") requireProfile(m.provider, m.name, "pool add");
        const key = `${m.provider}/${m.name}`;
        const p = sub === "add" ? addPoolMember(args[0], key) : removePoolMember(args[0], key);
        logActivity("pool", p.id, `${sub === "add" ? "added" : "removed"} ${key}`, `user ran \`agent-nexus pool ${sub}\``);
        return out(p, `${sub === "add" ? "Added" : "Removed"} ${key} ${sub === "add" ? "to" : "from"} pool ${p.id}.`);
      }
      case "suggest": {
        const proposals = suggestPoolsFromLabels();
        if (!flags.confirm) {
          if (json) return void console.log(JSON.stringify({ preview: true, proposals }, null, 2));
          if (proposals.length === 0) return void console.log("No labelled profiles — nothing to suggest.");
          console.log("Preview — nothing is created until you run `agent-nexus pool suggest --confirm`:");
          for (const p of proposals) console.log(`  ${p.id}  ${p.members.join(", ")}${p.exists ? "  (exists — skipped)" : ""}`);
          return;
        }
        const created: string[] = [];
        for (const prop of proposals) {
          if (prop.exists) continue;
          const pool = createPool(prop.name);
          for (const m of prop.members) addPoolMember(pool.id, m);
          created.push(pool.id);
          logActivity("pool", pool.id, `created from label ${prop.name}`, "user confirmed `agent-nexus pool suggest`");
        }
        return out({ created }, created.length ? `Created pools: ${created.join(", ")}.` : "Nothing to create.");
      }
      default:
        die(usageLine);
    }
  } catch (e) {
    die((e as Error).message);
  }
}

/**
 * `agent-nexus exec [--provider P] [--exclude a,b] [--plain] -- <args…>` — the
 * shellenv wrapper for callers that are not a shell. A tool that spawns
 * `codex exec …` as a subprocess never runs the wrapper function, so it always
 * lands on the default login; `agent-nexus exec --provider codex -- exec …`
 * resolves the account exactly like a wrapped start (folder rule > balanced
 * pick > active), records the pick, and runs the binary with the provider's
 * env var set. Exit code, stdin/stdout/stderr pass straight through.
 *
 * No usable account → the binary runs on its own default login, as the wrapper
 * does, with one line on stderr saying so. A folder rule that cannot be served
 * refuses with {@link GUARD_REFUSED_EXIT}.
 */
export function cmdExec(a: { providerId: ProviderId; exclude: string[]; plain: boolean; args: string[] }): void {
  const r = resolveStart(a.providerId, { plain: a.plain, exclude: a.exclude, wrapped: a.args });
  appendPick({ provider: a.providerId, chosen: r.name ? `${a.providerId}/${r.name}` : null, why: r.why, blocked: r.blocked, note: r.note ?? (r.session ? sessionLine(r.session) : undefined) });
  if (r.session) console.error(`agent-nexus: ${sessionLine(r.session)}.`);
  if (r.blocked) {
    console.error(`agent-nexus: not starting here — ${r.blocked}.`);
    process.exit(GUARD_REFUSED_EXIT);
  }
  const p = provider(a.providerId);
  if (!r.name) {
    console.error(`agent-nexus: no usable ${a.providerId} account${a.exclude.length ? ` besides ${a.exclude.join(", ")}` : ""} — starting on ${p.binary}'s own default login.`);
    const res = spawnSync(resolveBinary(p.binary, readBinaryPath(a.providerId)), a.args, { stdio: "inherit" });
    process.exit(res.status ?? 1);
  }
  if (r.note) console.error(`agent-nexus: ${r.note}.`);
  process.exit(admittedLaunch(a.providerId, { name: r.name, identity: r.identity ?? null }, a.args));
}

const RESUME_USAGE = "usage: agent-nexus resume <session-id> [--provider claude|codex] [-- <args…>]";

/**
 * `agent-nexus resume <session-id> [--provider P] [-- <args…>]` — open a session
 * on the account that holds it, with the provider's own resume (`claude --resume
 * <id>`, `codex resume <id>`). One plain command a tool can store as a session's
 * resume command; it asks nothing and runs in this terminal. An id no profile
 * holds, or one whose account cannot take it (signed out, disabled), refuses and
 * starts nothing — any other account would only say "No conversation found".
 * Claude resumes a session in the folder it belongs to, so a start from
 * elsewhere moves there first. (`run -r <ref>` is the person's own way, with a
 * picker and the host; this one takes a full id only.)
 */
export function cmdResume(a: { providerId: ProviderId | null; id?: string; args: string[] }): void {
  const id = a.id;
  if (!id) die(RESUME_USAGE);
  try {
    assertValidSessionId(id);
  } catch (e) {
    die((e as Error).message);
  }
  if (a.providerId === "antigravity") die("antigravity has no resume by session id — resume works for claude and codex");
  const order: ProviderId[] = a.providerId ? [a.providerId] : ["claude", "codex"];
  for (const pid of order) {
    const req: SessionRequest = { kind: "id", id };
    const pin = pinSession(pid, req, {
      names: listProfiles(pid),
      holds: (n) => holdsSession(pid, n, req),
      problem: (n) => holderProblem(pid, n, () => false)?.word ?? null,
      preferred: activeFor(pid),
    });
    if (!pin) continue;
    if ("unusable" in pin) {
      const fix = holderProblem(pid, pin.unusable, () => false)?.fix;
      die(`${pin.reason}, which is ${pin.problem}${fix ? ` — ${fix}, then run this again` : ""}.`);
    }
    const name = pin.holder;
    if (pid === "claude") moveToSessionFolder(configDir(pid, name), id);
    console.error(`agent-nexus: ${pin.reason}.`);
    const guard = checkSingleLoad(pid, name);
    if (guard.verdict !== "allow") {
      const n = guard.inspection.sessions.length;
      console.error(`agent-nexus: ${pid}/${name} already has ${n} live session${n === 1 ? "" : "s"} — starting another one on it.`);
    }
    // Claude drops added folders on resume (probe 0.2): the session's own recorded reach is passed again.
    const resumeArgs = pid === "claude" ? ["--resume", id, ...continuationReach(pid, name, id, process.cwd(), a.args), ...a.args] : ["resume", id, ...a.args];
    process.exit(admittedLaunch(pid, { name, identity: identity(pid, name) }, resumeArgs));
  }
  die(`no ${a.providerId ?? "claude or codex"} profile holds session ${id} — see what each holds with \`agent-nexus sessions\``);
}

/** Claude finds a session by id only in the project folder it was started in. */
function moveToSessionFolder(dir: string, id: string): void {
  const loc = locateSession(dir, id);
  if (!loc || encodeProjectDir(process.cwd()) === loc.projectDir) return;
  const folder = readSessionHeader(loc.jsonl).cwd;
  if (!folder || encodeProjectDir(folder) !== loc.projectDir) return;
  try {
    if (!fs.statSync(folder).isDirectory()) return;
    process.chdir(folder);
    console.error(`agent-nexus: starting in ${tildePath(folder)}, the folder the session belongs to.`);
  } catch {
    /* the folder is gone: Claude says so itself */
  }
}

/** Start a routed pick, held to the account it was picked on. */
export function admittedLaunch(providerId: ProviderId, pick: { name: string; identity: string | null }, args: string[]): number {
  return launch(provider(providerId), pick.name, args, {}, () => admissionRefusal(`${providerId}/${pick.name}`, pick.identity, identity(providerId, pick.name)));
}

/** `agent-nexus strategy [balance|fill] [--provider P] [--json]` — how a start
 *  with no folder rule picks its account. `balance` (default) spreads starts by
 *  what each account would lose at its reset; `fill` stays on the preferred
 *  account until it reaches its limit. */
export function cmdStrategy(providerId: ProviderId, sub: string | undefined, json = false): void {
  if (sub !== undefined && sub !== "status") {
    if (!(START_STRATEGIES as readonly string[]).includes(sub)) die("usage: agent-nexus strategy [balance|fill|default|ask|status] [--provider P] [--json]");
    const next = sub as StartStrategy;
    if (readStrategy(providerId) !== next) {
      setStrategy(providerId, next);
      logActivity("settings", null, `${providerId} start strategy ${next}`, "user changed it");
    }
  }
  const strategy = readStrategy(providerId);
  if (json) {
    console.log(JSON.stringify({ provider: providerId, strategy }));
    return;
  }
  const explain: Record<StartStrategy, string> = {
    balance: "new starts go to the account that would lose the most at its next reset.",
    fill: "new starts stay on the preferred account until it reaches its limit, then go to the one with the most headroom.",
    default: "new starts always take the preferred account; the balanced pick only steps in when it cannot take work.",
    ask: "a start from a terminal asks which account to use; scripts and the desktop app take the preferred account.",
  };
  console.log(`${providerId}: ${strategy} — ${explain[strategy]}`);
}

/** The account a start without one runs on: the same routing, folder rules and
 *  pick record as a plain start in `cwd`. Dies when the folder refuses starts or
 *  no account of the tool is left. */
export function routedStart(providerId: ProviderId, cwd: string): string {
  const r = resolveDir(providerId, false, cwd);
  appendPick({ provider: providerId, chosen: r.name ? `${providerId}/${r.name}` : null, why: r.why, blocked: r.blocked, note: r.note });
  if (r.blocked) die(`not starting here — ${r.blocked}`);
  if (!r.name) die(`no ${providerId} account to start on`);
  if (r.note) console.error(`agent-nexus: ${r.note}.`);
  return r.name;
}
