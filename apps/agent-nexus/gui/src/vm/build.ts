/**
 * Pure builders: CLI `--json` rows (via ipc.ts types) → view-model entities.
 * No Tauri imports, so every mapping is unit-testable. Where the CLI reports
 * nothing (plan, a failed readout, surface capabilities) the field stays
 * null/empty — the screens render the design's honest unknown state.
 */

import type {
  AcStatus,
  ActivityEntry,
  AppInfo,
  AuthStatusRow,
  DoctorReport,
  GuardStatus,
  MappingRow,
  PoolListRow,
  ProtectionRow,
  ToolingEntry,
} from "../ipc.js";
import type { DesktopInstanceRow, LauncherRow } from "../ipc.js";
import type { AppNotification } from "../notifications.js";
import { capsFromStatus } from "../provider-capabilities.js";
import type { ProfileRow, ProvidersStatus, SessionRow, UsageSnapshot } from "../transforms.js";
import { t, tp, type TKey } from "../i18n/index.js";
import { localizeNotification } from "../redesign/engines/notice-text.js";
import { countdown } from "../ui/format.js";
import { TOOL_LABEL, bindingWindow, isStale, maxUtilization, rankAccounts, toneFor, toolStatus } from "./rules.js";
import type {
  Account,
  AccountState,
  ActivityEvent,
  ActivityKind,
  AgentConfigVm,
  Attention,
  AuthHealth,
  Binding,
  Check,
  GuardVm,
  IdentityColor,
  Launcher,
  Notice,
  Pool,
  Protection,
  Provider,
  Readiness,
  Session,
  SessionState,
  Surface,
  ToolEntry,
} from "./types.js";
import { IDENTITY_COLORS } from "./types.js";

/** Default near-limit threshold when the CLI reports none (the design's 98 %). */
export const DEFAULT_THRESHOLD = 98;
/** A live session written to within this window counts as working. */
export const WORKING_FRESH_MS = 60_000;

export function accountId(provider: string, name: string): string {
  return `${provider}:${name}`;
}

/** No backend stores an account colour yet: derive a stable one from the id so
 *  the same account keeps its colour across launches. */
export function colorFor(id: string): IdentityColor {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return IDENTITY_COLORS[h % IDENTITY_COLORS.length];
}

function parseTime(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/** `claude/work` (the CLI's member key) → `claude:work`; null when it is not one. */
export function accountIdFromMember(key: string | null | undefined): string | null {
  const m = key ? /^(claude|codex|antigravity)\/(.+)$/.exec(key) : null;
  return m ? accountId(m[1], m[2]) : null;
}

/** signed-out when the provider's store says sign-in is needed; else limited at
 *  100 %, near-limit inside the warn band, ready otherwise. An unknown auth state
 *  never demotes an account. */
export function accountState(
  usage: UsageSnapshot | null | undefined,
  threshold: number,
  auth: Pick<AuthHealth, "state"> | null = null,
): AccountState {
  if (auth?.state === "sign-in-needed") return "signed-out";
  const max = usage ? maxUtilization(usage.windows) : null;
  if (max != null && max >= 100) return "limited";
  const tone = toneFor(max, threshold);
  return tone === "warn" || tone === "alert" ? "near-limit" : "ready";
}

/** What the per-account readouts beyond `list` contribute; each may be missing. */
export interface AccountExtras {
  protection?: Protection | null;
  auth?: AuthHealth | null;
  /** Ids of the pools listing this account. */
  pools?: string[];
}

export function accountFromProfile(row: ProfileRow, usage: UsageSnapshot | null | undefined, extras: AccountExtras = {}): Account {
  const id = accountId(row.provider, row.name);
  const protection = extras.protection ?? null;
  const auth = extras.auth ?? null;
  const threshold = protection?.thresholdPct ?? DEFAULT_THRESHOLD;
  return {
    id,
    tool: row.provider,
    name: row.name,
    identity: row.identity,
    plan: null,
    label: row.label,
    color: IDENTITY_COLORS.find((c) => c === row.color) ?? colorFor(id),
    isDefault: row.active,
    disabled: row.disabled === true,
    state: accountState(usage, threshold, auth),
    windows: usage ? usage.windows.map((w) => ({ ...w })) : [],
    checkedAt: parseTime(usage?.capturedAt),
    resetCredits: usage?.resetCredits ?? null,
    routines: usage?.routines ?? null,
    threshold,
    protection,
    auth,
    surfaces: [],
    liveSessions: row.liveSessions,
    pools: extras.pools ?? [],
    ...(row.agentConfigRoot !== undefined ? { agentConfigRoot: row.agentConfigRoot } : {}),
    ...(row.runsAs ? { runsAs: row.runsAs } : {}),
  };
}

/** Accounts with a newer stored readout take it: windows, state and age move,
 *  everything else stays. A readout no newer than the account's is ignored, so
 *  a slow read never rolls the bars back. Pure. */
export function withStoredUsage(accounts: Account[], stored: ReadonlyMap<string, UsageSnapshot>): Account[] {
  let changed = false;
  const next = accounts.map((a) => {
    const snap = stored.get(`${a.tool}/${a.name}`);
    const at = snap ? parseTime(snap.capturedAt) : null;
    if (!snap || at === null || (a.checkedAt !== null && at <= a.checkedAt)) return a;
    changed = true;
    return {
      ...a,
      state: accountState(snap, a.threshold, a.auth),
      windows: snap.windows.map((w) => ({ ...w })),
      checkedAt: at,
      resetCredits: snap.resetCredits ?? null,
      routines: snap.routines ?? null,
    };
  });
  // Nothing newer: the same list, so the tray does not redraw every minute.
  return changed ? next : accounts;
}

export function protectionFromRow(r: ProtectionRow): Protection {
  return { enabled: r.enabled, thresholdPct: r.thresholdPct, hostWaits: r.hostWaits ?? null };
}

/** `auth-status` → AuthHealth. The CLI reads the store, never refreshes it, so
 *  method / autoRefresh stay unknown; `checkedAt` is when the store was read. */
export function authFromStatus(r: AuthStatusRow, checkedAt: number): AuthHealth {
  return {
    // A lent login is not over (the lease ends it); until the window shows leases
    // (3.6) it reads as unknown, which never demotes, with the restore line as reason.
    state: r.state === "lent" ? "unknown" : r.state,
    expiresAt: parseTime(r.expiresAt),
    lastRefreshAt: parseTime(r.lastRefreshAt),
    checkedAt,
    method: null,
    autoRefresh: null,
    keptFreshBy: r.keptFreshBy || null,
    reason: r.detail || undefined,
    ...(r.lentTo ? { lentTo: r.lentTo } : {}),
  };
}

/** `pool list --json` → Pools; members become account ids, unparseable keys drop. */
export function poolsFromRows(rows: PoolListRow[]): Pool[] {
  return rows.map((p) => ({
    id: p.id,
    label: p.name,
    accountIds: p.members.map(accountIdFromMember).filter((x): x is string => x != null),
    rules: p.rules ?? [],
  }));
}

/** Pool ids per account id, for Account.pools. */
export function poolMembership(pools: Pool[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const p of pools) for (const a of p.accountIds) out.set(a, [...(out.get(a) ?? []), p.id]);
  return out;
}

/** Directory mappings → folder bindings. A paused mapping is a switched-off
 *  binding; the CLI counts no hits. `pool:<id>` targets a pool; anything else is a profile. */
export function bindingsFromMappings(rows: MappingRow[]): Binding[] {
  return rows.map((r) => ({
    id: `${r.provider}:${r.path}`,
    match: { kind: "folder", value: r.path },
    tool: r.provider,
    target: r.target.startsWith("pool:")
      ? { kind: "pool", pool: r.target.slice("pool:".length) }
      : { kind: "account", accountId: accountId(r.provider, r.target) },
    enabled: !r.paused,
    hits: null,
  }));
}

const ACTIVITY_KIND: Record<ActivityEntry["kind"], ActivityKind> = {
  switch: "switch",
  rebind: "rebind",
  login: "login",
  redeem: "reset",
  autostart: "autostart",
  guard: "guard",
  update: "update",
  protection: "protection",
  pool: "pool",
  remove: "remove",
  launcher: "launcher",
  settings: "settings",
};

/** The CLI's activity log (oldest first) → events, newest first. Entries with an
 *  unreadable time are dropped rather than dated 0. */
export function activityFromEntries(entries: ActivityEntry[]): ActivityEvent[] {
  const out: ActivityEvent[] = [];
  entries.forEach((e, i) => {
    const at = parseTime(e.at);
    if (at == null) return;
    const acct = accountIdFromMember(e.target);
    out.push({
      id: `${e.at}#${i}`,
      at,
      kind: ACTIVITY_KIND[e.kind] ?? "update",
      text: e.target ? `${e.target}: ${e.action}` : e.action,
      detail: e.reason || undefined,
      ...(acct ? { accountId: acct } : {}),
      ok: e.ok,
    });
  });
  return out.sort((a, b) => b.at - a.at);
}

const CHECK_STATE: Record<DoctorReport["checks"][number]["status"], Check["state"]> = {
  ok: "ok",
  warn: "warn",
  error: "fail",
  info: "info",
};

export function checksFromDoctor(r: DoctorReport): Check[] {
  return r.checks.map((c) => ({ id: c.id, title: c.title, detail: c.detail, state: CHECK_STATE[c.status] ?? "warn", fix: c.fix }));
}

/** The CLI's doctor vocabulary → the design's. */
export function readinessFromDoctor(r: DoctorReport["readiness"]): Readiness {
  return r === "blocked" ? "needs-action" : r === "attention" ? "degraded" : "ready";
}

export function guardFromStatus(g: GuardStatus | null): GuardVm {
  if (!g) return { policy: null, loaded: [] };
  return { policy: g.policy, loaded: g.loaded.map((l) => ({ accountId: accountId(l.provider, l.name), sessions: l.sessions })) };
}

function basename(path: string): string {
  const parts = path.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || path;
}

/** The window's own rule for an engine that sends no `runtime`: live and written within a minute reads working. */
function legacyState(row: SessionRow, now: number): Session["state"] {
  const fresh = now - row.mtimeMs;
  return !row.live ? (row.recentlyActive ? "recent" : "done") : row.waiting ? "needs-you" : fresh >= 0 && fresh <= WORKING_FRESH_MS ? "working" : "idle";
}

export function sessionFromRow(row: SessionRow, now: number): Session {
  // Never the encoded projectDir: its `-` stands for every non-alphanumeric, so
  // it is not a path and cannot be decoded into one.
  const cwd = row.cwd ?? null;
  const rt = row.live ? row.runtime : undefined;
  const state = rt ? rt.state : legacyState(row, now);
  const summary = row.summary ?? null;
  return {
    id: `${row.provider}:${row.sessionId}`,
    tool: row.provider,
    accountId: accountId(row.provider, row.profile),
    project: cwd ? basename(cwd) : t("vm.build.unknownFolder"),
    cwd,
    branch: row.git?.branch ?? null,
    title: summary ?? t("vm.build.sessionTitle", { id: row.sessionId.slice(0, 8) }),
    state,
    startedAt: row.birthtimeMs ?? row.mtimeMs,
    lastActiveAt: row.mtimeMs,
    contextPct: row.context?.pct ?? null,
    model: row.context?.model ?? null,
    cache: row.cache ?? null,
    summary,
    why: [],
    protectionNote: null,
    surface: row.surface === "desktop-app" ? "desktop-app" : null,
    waitingFor: row.waiting ? (row.waitingFor ?? null) : null,
    liveSource: row.liveSource ?? null,
    stateSource: rt ? rt.source : row.live ? (row.waiting ? "hook" : "transcript") : null,
    quietSince: rt?.unconfirmed ? rt.observedAt : null,
    armedSwitch: row.armed ? { target: accountId(row.provider, row.armed.target), expiresAt: Date.parse(row.armed.expiresAt) } : null,
  };
}

/** `roleKey` is translated when the entry is built; `role` is the literal for brand names. */
const TOOL_META: Record<ToolingEntry["id"], { name: string; role: string; roleKey?: TKey }> = {
  "agent-config": { name: "agent-config", role: "", roleKey: "vm.tool.agentConfigRole" },
  rtk: { name: "rtk", role: "", roleKey: "vm.tool.rtkRole" },
  claude: { name: "Claude Code", role: "Claude CLI" },
  codex: { name: "Codex CLI", role: "Codex CLI" },
  agy: { name: "Antigravity CLI", role: "agy" },
};

export function toolFromEntry(e: ToolingEntry, latest: string | null = null): ToolEntry {
  const meta = TOOL_META[e.id];
  return {
    id: e.id,
    name: meta.name,
    role: meta.roleKey ? t(meta.roleKey) : meta.role,
    present: e.present,
    version: e.version,
    latest,
    healthy: e.healthy,
    hint: e.hint || undefined,
    path: e.path,
    command: `agent-nexus tooling ${e.present ? "upgrade" : "install"} ${e.id}`,
  };
}

export function agentConfigFromStatus(s: AcStatus | null, latest: string | null, checkedAt: number | null): AgentConfigVm {
  if (!s) return { status: "unknown", port: null, pid: null, version: null, latest, checkedAt };
  switch (s.status) {
    case "live":
      return { status: "live", port: s.port, pid: s.pid, version: s.version, latest, checkedAt };
    case "wedged":
      return { status: "wedged", port: s.port, pid: s.pid, version: null, latest, checkedAt };
    case "notRunning":
      return { status: "not-running", port: null, pid: null, version: null, latest, checkedAt };
    case "notInstalled":
      return { status: "not-installed", port: null, pid: null, version: null, latest, checkedAt };
  }
}

const NOTICE_TONE: Record<AppNotification["kind"], Notice["tone"]> = {
  success: "ok",
  error: "alert",
  warning: "warn",
  info: "info",
};

/** `lastRead` is the shared read-marker the legacy bell also uses. */
export function noticeFromNotification(n: AppNotification, lastRead: number): Notice {
  const { title, message } = localizeNotification(n);
  return { id: n.id, title, detail: message, at: n.ts, unread: n.ts > lastRead, tone: NOTICE_TONE[n.kind] };
}

/** Whether the stored login matters at all. A disabled account is never used,
 *  and auth-status reads the provider CLI's login, so with that CLI switched
 *  off it is never used either — neither may show "sign-in needed". An
 *  unreadable provider status hides nothing. */
export function loginInUse(row: Pick<ProfileRow, "provider" | "disabled">, ps: ProvidersStatus | null): boolean {
  return row.disabled !== true && ps?.[row.provider as keyof ProvidersStatus]?.cli !== false;
}

export const BIN_NAME: Record<keyof ProvidersStatus, string> = { claude: "claude", codex: "codex", antigravity: "agy" };

export function providersFromStatus(ps: ProvidersStatus): Provider[] {
  return (Object.keys(ps) as (keyof ProvidersStatus)[]).map((id) => ({
    id,
    installed: ps[id].installed,
    binaryPath: ps[id].binaryPath ?? null,
    binName: BIN_NAME[id],
    cli: ps[id].cli,
    gui: ps[id].ui,
    capabilities: capsFromStatus(id, ps[id].capabilities),
  }));
}

/** Registered launchable apps. What each app supports is not reported by any
 *  backend, so capability/protection stay null. */
export function surfacesFromApps(apps: AppInfo[]): Surface[] {
  return apps.map((a) => ({
    id: a.id,
    tool: a.provider,
    name: a.displayName,
    kind: "desktop",
    detected: a.installed,
    copiesSettings: a.copiesSettings === true,
    identitySeen: null,
    checkedAt: null,
  }));
}

export function launchersFromRows(rows: readonly LauncherRow[]): Launcher[] {
  return rows.map((r) => ({ appId: r.app, accountId: accountId(r.provider, r.profile), exists: r.exists }));
}

/** The attention queue from what the backend reports today: fresh near-limit /
 *  limited readouts and available tool updates. Stale usage raises nothing —
 *  an old number must not page the user. */
/** What counts as running for the limit protection and the switch dialog: a
 *  turn in progress or a prompt waiting on the user — never an idle or ended
 *  session, however recently it ran (owner, 2026-12-01). */
/** States that spend an account: a turn running (a pause may be queued behind it).
 *  A session waiting for the person spends nothing until they act (owner, 2026-12-01). */
export const ACTIVE_SESSION_STATES: ReadonlySet<SessionState> = new Set<SessionState>(["working", "pause-requested"]);
/** States with no turn running, under which a workflow or agents may still work. */
export const QUIET_SESSION_STATES: ReadonlySet<SessionState> = new Set<SessionState>(["idle", "needs-you", "waiting"]);

/** Whether a session counts as running: its own turn or prompt, or — a turn that
 *  ended while they go on — a workflow or agent it started that still works. */
export function sessionIsActive(r: SessionRow, now: number): boolean {
  const state = sessionFromRow(r, now).state;
  if (ACTIVE_SESSION_STATES.has(state)) return true;
  if (!r.live || !QUIET_SESSION_STATES.has(state)) return false;
  const rec = (x: unknown) => (x ?? {}) as Record<string, unknown>;
  return (r.workflows ?? []).some((w) => rec(w).status === "running") || (r.children ?? []).some((c) => rec(c).state === "running" || rec(c).state === "working");
}

/** Active sessions per account id, from the session rows. */
export function activeByAccount(rows: readonly SessionRow[], now: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    if (!sessionIsActive(r, now)) continue;
    const id = `${r.provider}:${r.profile}`;
    out.set(id, (out.get(id) ?? 0) + 1);
  }
  return out;
}

/** `active`: active sessions per account (Claude's session list); absent, or for
 *  a tool the list does not cover, the account's live count stands in. */
export function deriveAttention(accounts: Account[], tools: ToolEntry[], toolsCheckedAt: number | null, now: number, active?: ReadonlyMap<string, number>): Attention[] {
  const out: Attention[] = [];
  for (const a of accounts) {
    if (a.disabled) continue;
    if (a.state === "signed-out" && a.auth?.checkedAt != null) {
      out.push({
        id: `signin:${a.id}`,
        kind: "signed-out",
        title: t("vm.attention.signInTitle", { tool: TOOL_LABEL[a.tool], name: a.name }),
        detail: a.auth.reason ?? t("vm.attention.signInDetail"),
        accountId: a.id,
        primary: t("vm.attention.signIn"),
        at: a.auth.checkedAt,
      });
      continue;
    }
    if ((a.state !== "near-limit" && a.state !== "limited") || isStale(a.checkedAt, now)) continue;
    // Protection off for the account: no warning for it (Settings › Protection).
    if (a.protection?.enabled === false) continue;
    // "Decide" only when there is something to decide: a running session to
    // move, and another account of the same tool that can take it. Otherwise
    // the row's own Near-limit badge says it all.
    const elsewhere = rankAccounts(accounts, a.tool, now).some((r) => r.account.id !== a.id && r.rank != null);
    const running = active && a.tool === "claude" ? (active.get(a.id) ?? 0) : a.liveSessions;
    if (running === 0 || !elsewhere) continue;
    const w = bindingWindow(a.windows);
    if (!w || w.utilization == null || a.checkedAt == null) continue;
    const resets = countdown(w.resetsAt, now);
    out.push({
      id: `limit:${a.id}`,
      kind: "near-limit",
      title: t("vm.attention.limitTitle", { name: a.name, pct: String(w.utilization), window: w.label }),
      detail: resets ? t("vm.attention.resetsIn", { time: resets }) : t("vm.attention.noReset"),
      accountId: a.id,
      primary: t("vm.attention.decide"),
      at: a.checkedAt,
    });
  }
  const updates = tools.filter((t) => toolStatus(t) === "update");
  if (updates.length && toolsCheckedAt != null) {
    const [first, ...rest] = updates;
    out.push({
      id: "update:tools",
      kind: "update",
      title: t("vm.attention.updateTitle", { name: first.name, version: String(first.latest) }),
      detail: [
        t("vm.attention.youHave", { version: String(first.version) }),
        ...(rest.length ? [tp("vm.attention.othersUpdate", rest.length, { names: rest.map((x) => x.name).join(", ") })] : []),
        t("vm.attention.sessionsUntouched"),
      ].join(" "),
      primary: t("vm.attention.seeUpdates"),
      at: toolsCheckedAt,
    });
  }
  return out.sort((x, y) => y.at - x.at);
}

const READINESS_RANK: Record<Readiness, number> = { starting: 0, ready: 1, degraded: 2, "needs-action": 3 };

/** starting until the first load lands; needs-action when the CLI itself did
 *  not answer; degraded when some readout failed. `doctor` (when it answered)
 *  can only make it worse, never better. */
export function deriveReadiness(
  loaded: boolean,
  cliAnswered: boolean,
  partialFailure: boolean,
  doctor: DoctorReport["readiness"] | null = null,
): Readiness {
  if (!loaded) return "starting";
  if (!cliAnswered) return "needs-action";
  const own: Readiness = partialFailure ? "degraded" : "ready";
  if (doctor == null) return own;
  const fromDoctor = readinessFromDoctor(doctor);
  return READINESS_RANK[fromDoctor] > READINESS_RANK[own] ? fromDoctor : own;
}

/** accountId → the other accounts its own Claude Desktop window ran sessions
 *  on (`desktop --json`). Sessions there count against those accounts. */
export function desktopForeign(instances: readonly DesktopInstanceRow[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const i of instances) {
    if (!i.profile || !i.mismatch) continue;
    const others = i.accounts.filter((a) => a.profile !== i.profile).map((a) => a.profile ?? t("vm.build.noProfileAccount"));
    if (others.length) out.set(accountId("claude", i.profile), others);
  }
  return out;
}
