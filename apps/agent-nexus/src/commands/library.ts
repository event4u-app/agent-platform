/**
 * `agent-nexus sessions pin|unpin|name|tag|untag|archive|unarchive|search|keep|vault`
 * (`vault clear` and `vault retention`: road-to-stores-that-leave-with-their-owner 2.1)
 * and the daemon's library round (road-to-agent-switch-v3-central Phase 4).
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { configDir, die, listProfiles, ROOT } from "../profiles.js";
import { locateCodexSession, locateSession } from "../sessions.js";
import { Store, storeFile } from "../store/store.js";
import { StoreUnavailable } from "../store/driver.js";
import {
  cleanupPeriodDays,
  conversationEntry,
  kept,
  keepAuto,
  keepConversation,
  keepCopied,
  keepOptedOut,
  keptState,
  libraryAll,
  libraryEntry,
  searchSessions,
  updateConversation,
  updateLibrary,
  vaultBytes,
  vaultClear,
  vaultCopy,
  vaultPrune,
  vaultRetention,
  vaultScope,
  vaultDir,
  vaultEntry,
  vaultRestore,
  vaultSettle,
  VaultBusy,
  VaultNothingToRestore,
  type ConversationKeys,
  type LibraryEntry,
  type SessionFiles,
} from "../library.js";
import { githubRepo, prCacheFile, prsForHead, readPrCache } from "../pr-facts.js";
import { sessionsWithGit, type SessionGitRow } from "./pr.js";
import { eventFile, lastHookCwd, readEvents } from "../hooks.js";
import { gitFacts } from "../git-facts.js";
import { briefPathFor, linkedHandoffFolder } from "../handoff.js";
import { identity } from "../profiles.js";
import { codexSessionMeta, readSessionHeader } from "../sessions.js";
import { codexResumeCommand, preflight, shellLine, type How, type Preflight, type Target } from "../resume.js";
import { cachedUsage } from "./shared.js";
import { removeDeps } from "./worktrees.js";
import { acVerdicts, agentConfig, archivedTree, onceEnvironments, removeTree, type AcRunner, type ArchivedTree, type EnvironmentsReader } from "../worktrees.js";
import { readClearedEdges } from "../conversation-edges.js";
import { conversationIndex, conversationOf, type Conversation } from "../vendor/agent-core/index.js";

/**
 * Which conversation a key is a part of, over the recorded clears of its account (read once per
 * account). Library entries are the conversation's, at its root (window roadmap D5).
 */
export function conversationLookup(): (key: string) => Conversation {
  const byAccount = new Map<string, (key: string) => Conversation>();
  return (key) => {
    const [provider, account] = key.split("/");
    const at = `${provider}/${account}`;
    let index = byAccount.get(at);
    if (!index) {
      const known = (provider === "claude" || provider === "codex") && !!account && account !== "." && account !== "..";
      index = conversationIndex(known ? readClearedEdges(provider, [account]) : []);
      byAccount.set(at, index);
    }
    return index(key);
  };
}

/** The conversation a resolved session is a part of; a session without one is its own. */
const convOf = (s: { key: string; conversation?: Conversation }): ConversationKeys => s.conversation ?? { root: s.key, parts: [s.key] };

/** library.json: the auto-keep switch and the vault's retention rule. */
const SETTINGS = () => path.join(ROOT, "library.json");
function readSettings(): Record<string, unknown> {
  try {
    const v = JSON.parse(fs.readFileSync(SETTINGS(), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
function writeSettings(change: Record<string, unknown>): void {
  fs.writeFileSync(SETTINGS(), JSON.stringify({ ...readSettings(), ...change }) + "\n", { mode: 0o600 });
}

/** Auto-keep sessions with an open PR (spec §10.3): on unless the user turned it off. */
export function autoKeepOn(): boolean {
  return readSettings().autoKeepOpenPr !== false;
}

const MB = 1024 * 1024;
const VAULT_CLEAR_USAGE = "usage: agent-nexus sessions vault clear <account> [--provider claude|codex] | --all  [--yes] [--json]";

/** `sessions vault clear …`: without --yes it only names what would go. */
function cmdVaultClear(store: Store, account: string | undefined, flags: Record<string, string | boolean>): void {
  if (flags.all ? account : !account) die(VAULT_CLEAR_USAGE);
  const provider = typeof flags.provider === "string" ? flags.provider : "claude";
  if (!flags.all && provider !== "claude" && provider !== "codex") die("--provider is claude or codex");
  const scope = flags.all ? ("all" as const) : { provider, account: account! };
  let rows;
  try {
    rows = vaultScope(store, scope);
  } catch (err: any) {
    die(err.message);
  }
  const where = scope === "all" ? "the vault" : `the vault of ${provider}/${account}`;
  if (!flags.yes) {
    const bytes = rows.reduce((n, r) => n + r.bytes, 0);
    if (flags.json) return void console.log(JSON.stringify({ wouldRemove: rows.map((r) => r.key), removed: [], released: [], bytes }));
    if (!rows.length) return void console.log(`No copies in ${where}.`);
    for (const r of rows) console.log(`would remove ${r.key} (${r.bytes} bytes)`);
    return void console.log(`\nRun again with --yes to remove ${rows.length === 1 ? "this copy" : `these ${rows.length} copies`}. The sessions' own transcripts stay; a pinned one is unpinned, and an open PR does not keep it again until you pin it.`);
  }
  let r: ReturnType<typeof vaultClear>;
  try {
    r = vaultClear(store, ROOT, scope, conversationLookup());
  } catch (err: any) {
    return die(`nothing removed: ${err.message}`);
  }
  if (flags.json) return void console.log(JSON.stringify({ wouldRemove: [], ...r }));
  console.log(`Removed ${r.removed.length} vault ${r.removed.length === 1 ? "copy" : "copies"} from ${where} (${r.bytes} bytes); the sessions' own transcripts stay.`);
  if (r.released.length) console.log(`Unpinned: ${r.released.join(", ")}.`);
  if (r.left?.length) console.log(`Not removed whole, still there: ${r.left.join(", ")}.`);
}

/** `sessions vault retention [--days N|off] [--max-mb N|off] [--json]`: show or set the rule. */
function cmdVaultRetention(flags: Record<string, string | boolean>): void {
  const num = (flag: "days" | "max-mb", v: string | boolean): number | null => {
    if (v === "off") return null;
    const n = typeof v === "string" ? Number(v) : NaN;
    if (!Number.isFinite(n) || n <= 0) die(`--${flag} is a ${flag === "days" ? "number of days" : "size in MB"} or off`);
    return n;
  };
  const change: Record<string, unknown> = {};
  if (flags.days !== undefined) change.vaultMaxAgeDays = num("days", flags.days);
  if (flags["max-mb"] !== undefined) {
    const mb = num("max-mb", flags["max-mb"]);
    change.vaultMaxBytes = mb === null ? null : Math.round(mb * MB);
  }
  if (Object.keys(change).length) writeSettings(change);
  const rule = vaultRetention(readSettings());
  if (flags.json) return void console.log(JSON.stringify(rule));
  console.log(`Vault retention: copies of sessions no longer kept go after ${rule.maxAgeDays === null ? "no age limit" : `${rule.maxAgeDays} days`}; size cap ${rule.maxBytes === null ? "off" : `${Math.round(rule.maxBytes / MB)} MB`} (oldest unkept copies first). A kept session's copy stays until you clear it.`);
}

async function openStore(): Promise<Store> {
  try {
    return await Store.open(storeFile(ROOT));
  } catch (err) {
    if (err instanceof StoreUnavailable) die(`the library needs the event store: ${err.message}`);
    throw err;
  }
}

/**
 * A session id (or full key) → its key and files, searching every Claude, then
 * Codex account. Any part of a conversation names its tip, the session that runs
 * now (road-to-a-window-that-keeps-its-conversation 1.1, D1); a tip not on disk
 * yet falls back to the newest part that is. `part: true` keeps the part asked for.
 */
export function resolveSession(idOrKey: string, opts: { part?: boolean } = {}): { key: string; files: SessionFiles; account: string; conversation?: Conversation } | null {
  const found = resolvePart(idOrKey);
  if (opts.part) return found;
  if (!found) return goneTip(idOrKey);
  const [provider, account] = found.key.split("/");
  const conversation = conversationOf(found.key, readClearedEdges(provider, [account]));
  for (const key of [...conversation.parts].reverse()) {
    if (key === found.key) break;
    const tip = resolvePart(key);
    if (tip) return { ...tip, conversation };
  }
  return { ...found, conversation };
}

/** A full key whose own transcript is gone still names its conversation (2.3): the newest part on disk. */
function goneTip(idOrKey: string): { key: string; files: SessionFiles; account: string; conversation: Conversation } | null {
  const [provider, account, id] = idOrKey.split("/");
  if ((provider !== "claude" && provider !== "codex") || !account || !id || !/^[A-Za-z0-9-]{4,64}$/.test(id) || account === "." || account === "..") return null;
  const conversation = conversationOf(idOrKey, readClearedEdges(provider, [account]));
  if (conversation.parts.length < 2) return null;
  for (const key of [...conversation.parts].reverse()) {
    const part = key === idOrKey ? null : resolvePart(key);
    if (part) return { ...part, conversation };
  }
  return null;
}

function resolvePart(idOrKey: string): { key: string; files: SessionFiles; account: string } | null {
  const parts = idOrKey.split("/");
  const id = parts[parts.length - 1];
  if (!/^[A-Za-z0-9-]{4,64}$/.test(id)) return null;
  const want = parts.length === 3 ? parts[0] : null;
  if (!want || want === "claude") {
    for (const account of want ? [parts[1]] : listProfiles("claude")) {
      const cfg = configDir("claude", account);
      const loc = locateSession(cfg, id);
      if (loc) return { key: `claude/${account}/${id}`, account, files: filesFor(cfg, loc.projectDir, id) };
    }
  }
  if (!want || want === "codex") {
    // A Codex session is one rollout file; there is no session folder or file history.
    for (const account of want ? [parts[1]] : listProfiles("codex")) {
      const cfg = configDir("codex", account);
      const loc = locateCodexSession(cfg, id);
      if (loc) return { key: `codex/${account}/${id}`, account, files: { transcript: loc.rollout, sessionDir: path.join(cfg, ".none", id), fileHistory: path.join(cfg, ".none", `${id}-history`) } };
    }
  }
  // A transcript Claude already deleted is still known to the vault, with the paths it came from.
  if (parts.length === 3) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(vaultDir(ROOT, idOrKey), "manifest.json"), "utf8"));
      const cfg = configDir(parts[0] === "codex" ? "codex" : "claude", parts[1]);
      const inside = (p: unknown) => typeof p === "string" && path.resolve(p).startsWith(cfg + path.sep);
      if (inside(m.source?.transcript) && inside(m.source?.sessionDir) && inside(m.source?.fileHistory)) return { key: idOrKey, account: parts[1], files: m.source };
    } catch {
      // not in the vault either
    }
  }
  return null;
}

function filesFor(cfg: string, projectDir: string, id: string): SessionFiles {
  return {
    transcript: path.join(cfg, "projects", projectDir, `${id}.jsonl`),
    sessionDir: path.join(cfg, "projects", projectDir, id),
    fileHistory: path.join(cfg, "file-history", id),
  };
}

export async function cmdLibrary(action: string, arg: string | undefined, value: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  const store = await openStore();
  try {
    if (action === "search") {
      const rows = sessionsWithGit(50);
      const look = conversationLookup();
      const lib = new Map(rows.flatMap((r) => {
        const e = conversationEntry(store, look(r.key));
        return e ? [[r.key, e] as const] : [];
      }));
      const cache = readPrCache(prCacheFile(ROOT));
      const searchable = rows.map((r) => ({
        key: r.key,
        summary: r.row.summary,
        cwd: r.git?.cwd ?? r.row.cwd,
        branch: r.git?.branch ?? null,
        prs: prsForRow(r, cache).map((p) => p.number),
      }));
      const hits = searchSessions(searchable, lib, [arg, value].filter(Boolean).join(" "));
      if (flags.json) console.log(JSON.stringify(hits.map((h) => ({ ...h, library: lib.get(h.key) ?? null })), null, 2));
      else for (const h of hits) console.log(`${h.key}  ${lib.get(h.key)?.name ?? h.summary ?? ""}  ${h.branch ?? ""}`);
      return;
    }
    if (action === "library") {
      const l = libraryList(store);
      if (flags.json) console.log(JSON.stringify(l, null, 2));
      else for (const e of l.entries) console.log(`${describe(e)}  ${e.kept.state === "kept" ? "kept" : e.kept.state === "at-risk" ? `${e.kept.daysLeft}d left` : "lost"}`);
      return;
    }
    if (action === "keep") {
      // `sessions keep auto on|off`: the Library's "Auto-keep sessions with an open PR".
      if (arg !== "auto" || (value !== "on" && value !== "off")) die("usage: agent-nexus sessions keep auto on|off");
      writeSettings({ autoKeepOpenPr: value === "on" });
      console.log(`Auto-keep sessions with an open PR: ${value}.`);
      return;
    }
    if (action === "vault" && arg === "clear") return cmdVaultClear(store, value, flags);
    if (action === "vault" && arg === "retention") return cmdVaultRetention(flags);
    if (!arg) die(`usage: agent-nexus sessions ${action} <session>${["name", "tag", "untag"].includes(action) ? " <value>" : ""}`);
    // A copy stopped while it was published is settled before a restore looks for the session (5.5n): its manifest, which
    // names where the session lived, may still be under the staging name.
    const restoring = action === "vault" && value === "restore";
    if (restoring && arg.split("/").length === 3) vaultSettle(store, ROOT, arg);
    const s = resolveSession(arg);
    if (!s) die(`no Claude session ${arg}`);
    // Name, pin, tags, archive and keep are the conversation's, at its root (window roadmap 1.3, D5).
    const conv = convOf(s);
    if (action === "vault") {
      if (value === "restore") {
        vaultSettle(store, ROOT, s.key);
        // Every part whose transcript is gone and that the vault holds comes back. Whether a part's transcript is there, and
        // where it goes, is decided by the restore under the account's lock (5.5o), never from a look taken before it.
        const back: string[] = [];
        const where = (k: string) => () => resolveSession(k, { part: true })?.files ?? null;
        for (const k of conv.parts) {
          if (!vaultEntry(store, k)) continue;
          try {
            vaultRestore(store, k, where(k));
            back.push(k);
          } catch (e) {
            if (!(e instanceof VaultNothingToRestore)) throw e;
          }
        }
        if (!back.length) vaultRestore(store, s.key, where(s.key)); // says why nothing came back
        console.log(`Restored ${back.join(", ")} from the vault.`);
        return;
      }
      const copied = vaultParts(store, conv, { force: true });
      if (!copied.keys.length) die(`${s.key} has no transcript to copy`);
      // A copy the person asked for is kept: pinned (under the account's lock, 5.5o), so the retention rule never prunes it;
      // only while every part it copied is still in the vault, so a clear that came between is not reported as kept.
      const pinned = keepCopied(store, ROOT, conv, copied.keys);
      if (!pinned) die(`${s.key} was copied, but its vault copy was cleared meanwhile; nothing is pinned`);
      console.log(`Copied ${copied.keys.join(", ")} into the vault (${copied.bytes} bytes, verified); pinned, so it stays until you unpin it or clear the vault.`);
      return;
    }
    const change: Parameters<typeof updateLibrary>[2] =
      action === "pin" ? { pinned: true } :
      action === "unpin" ? { pinned: false } :
      action === "archive" ? { archived: true } :
      action === "unarchive" ? { archived: false } :
      action === "name" ? { name: value ?? "" } :
      action === "tag" ? { addTag: value ?? die("usage: agent-nexus sessions tag <session> <tag>") } :
      action === "untag" ? { removeTag: value ?? die("usage: agent-nexus sessions untag <session> <tag>") } :
      die(`unknown library action ${action}`);
    // Pin and unpin decide what retention and a clear do, so they are written under the account's lock (5.5o).
    const e = action === "pin" || action === "unpin" ? keepConversation(store, ROOT, conv, () => change)! : updateConversation(store, conv, change);
    // A new pin is copied right away, every part of it; later turns are copied by the background round.
    if (action === "pin") vaultParts(store, conv, { force: false });
    // Archiving offers the session's own tree through 4.2's item, or says why it stays (4.5).
    // `watched`: 4.2's item reads only Needs you's own scan, so a tree past it is named, not reported offered.
    const tree = action === "archive" ? archivedTree(s.key, sessionsWithGit(50), readPrCache(prCacheFile(ROOT)), agentConfig, { watched: new Set(sessionsWithGit().map((r) => r.key)) }) : null;
    if (flags.json) console.log(JSON.stringify(tree ? { ...e, tree } : e));
    else {
      console.log(describe(e));
      if (tree) console.log(archiveTreeLine(tree));
    }
  } finally {
    store.close();
  }
}

/** The line `sessions archive` prints about the session's own tree. Pure. */
export function archiveTreeLine(t: ArchivedTree): string {
  return t.offered
    ? `Its tree ${t.path} can go now: offered under Needs you › System (nothing is removed until you confirm there).`
    : `Its tree ${t.path} stays: ${t.reason}.`;
}

/**
 * Copy the parts of a conversation into the vault (F9): with `force` every part on disk, else the
 * parts not copied yet or changed since. A part being written right now is left to the next round.
 */
function vaultParts(store: Store, conv: ConversationKeys, opts: { force: boolean }): { keys: string[]; bytes: number } {
  const out = { keys: [] as string[], bytes: 0 };
  for (const k of conv.parts) {
    const p = resolveSession(k, { part: true });
    if (!p || !fs.existsSync(p.files.transcript)) continue;
    const v = vaultEntry(store, k);
    if (!opts.force && v && fs.statSync(p.files.transcript).mtimeMs <= v.sourceMtime) continue;
    try {
      // A round's copy is made only while the conversation is still kept once the account is locked: a clear that
      // released it meanwhile is not undone (environment-repository 5.5k).
      out.bytes += vaultCopy(store, ROOT, k, p.files, opts.force ? {} : { onlyIf: () => kept(conversationEntry(store, conv)) }).bytes;
      out.keys.push(k);
    } catch (err) {
      if (opts.force) throw err;
    }
  }
  return out;
}

function describe(e: LibraryEntry): string {
  const flags = [e.pinned && "pinned", e.autoKept && "auto-kept", e.archived && "archived"].filter(Boolean).join(", ");
  return `${e.key}${e.name ? ` "${e.name}"` : ""}${flags ? `  (${flags})` : ""}${e.tags.length ? `  #${e.tags.join(" #")}` : ""}`;
}

function prsForRow(r: SessionGitRow, cache = readPrCache(prCacheFile(ROOT))) {
  const repo = githubRepo(r.git?.remote ?? null);
  return repo ? prsForHead(cache, repo, r.git?.headSha ?? null) : [];
}

const DAY = 86_400_000;

/** Stand-ins for the round's sessions, PR cache and agent-config (tests). */
export interface RoundDeps {
  rows?: readonly SessionGitRow[];
  cache?: ReturnType<typeof readPrCache>;
  ac?: AcRunner | null;
  /** The session keys Needs you watches (its own scan); tests pass rows alone and every key counts as watched. */
  watched?: ReadonlySet<string>;
  /** Agent Environment's environments (tree roadmap 4.6); read at most once per round otherwise. */
  environments?: EnvironmentsReader;
}
/** The trees of the sessions a round archived (4.5): offered through 4.2's item, or named with why they stay. */
export interface RoundTrees {
  offered: { key: string; path: string }[];
  named: { key: string; path: string; reason: string }[];
}

/**
 * The background round: auto-keep open-PR sessions (not one whose copy the
 * person cleared, until they keep it again; release them when the
 * PR closes), archive sessions whose PR merged more than 24 h ago (once — an
 * unarchive by the user sticks), and copy every kept session whose transcript
 * changed since its vault copy, then prune by the vault's retention rule.
 * The own tree of every session it archived is offered through 4.2's item or
 * named with why it stays (4.5); nothing is removed here.
 * Returns what it did, for the log. `deps` stand in for the sessions, the PR
 * cache and agent-config in tests.
 */
export async function libraryRound(nowMs = Date.now(), deps: RoundDeps = {}): Promise<{ autoKept: number; released: number; archived: number; copied: number; pruned: number; trees: RoundTrees }> {
  const out = { autoKept: 0, released: 0, archived: 0, copied: 0, pruned: 0, trees: { offered: [], named: [] } as RoundTrees };
  let store: Store;
  try {
    store = await Store.open(storeFile(ROOT));
  } catch {
    return out;
  }
  try {
    const cache = deps.cache ?? readPrCache(prCacheFile(ROOT));
    const rows = deps.rows ?? sessionsWithGit(20);
    const auto = autoKeepOn();
    const look = conversationLookup();
    const archivedNow: string[] = [];
    for (const r of rows) {
      const prs = prsForRow(r, cache);
      // Keep and archive are the conversation's (D5): one entry, at its root, whichever part the row is.
      const conv = look(r.key);
      const e = conversationEntry(store, conv);
      const open = prs.some((p) => p.lifecycle === "OPEN" || p.lifecycle === "DRAFT");
      // Asked again and written under the account's lock (5.5o): a clear between this read and the write is not undone.
      if (auto && open && !e?.autoKept && !keepOptedOut(store, conv.root) && roundKeep(store, conv, true)) out.autoKept++;
      if (e?.autoKept && !open && prs.length && roundKeep(store, conv, false)) out.released++;
      const merged = prs.find((p) => p.lifecycle === "MERGED");
      if (merged && nowMs - Date.parse(merged.updatedAt) > DAY && !autoArchived(store, conv.root) && !autoArchived(store, r.key)) {
        updateConversation(store, conv, { archived: true });
        store.db.run("INSERT OR IGNORE INTO library_auto_archived (key, at) VALUES (?, ?)", conv.root, new Date(nowMs).toISOString());
        out.archived++;
        archivedNow.push(r.key);
      }
    }
    // One tree once and one inventory per repository, however many archived sessions share them.
    const seen = new Set<string>();
    const verdicts = new Map<string, ReturnType<typeof acVerdicts>>();
    const environments = deps.environments ?? onceEnvironments();
    const watched = deps.watched ?? (deps.rows ? undefined : archivedNow.length ? new Set(sessionsWithGit().map((r) => r.key)) : undefined);
    for (const key of archivedNow) {
      const top = rows.find((r) => r.key === key)?.git?.toplevel;
      if (!top || seen.has(top)) continue;
      seen.add(top);
      const t = archivedTree(key, rows, cache, deps.ac === undefined ? agentConfig : deps.ac, { watched, verdicts, environments });
      if (!t) continue;
      if (t.offered) out.trees.offered.push({ key, path: t.path });
      else out.trees.named.push({ key, path: t.path, reason: t.reason ?? "" });
    }
    // Every part of a kept conversation whose transcript changed since its copy (F9).
    const roots = new Set<string>();
    for (const e of libraryAll(store)) {
      const conv = look(e.key);
      if (roots.has(conv.root) || !kept(conversationEntry(store, conv))) continue;
      roots.add(conv.root);
      out.copied += vaultParts(store, conv, { force: false }).keys.length;
    }
    out.pruned = vaultPrune(store, ROOT, vaultRetention(readSettings()), nowMs, look).removed.length;
  } finally {
    store.close();
  }
  return out;
}

/** The round's auto-keep or release; an account another process holds is decided next round. */
function roundKeep(store: Store, conv: ConversationKeys, on: boolean): boolean {
  try {
    return keepAuto(store, ROOT, conv, on, { lockWaitMs: 2_000 }) !== null;
  } catch (e) {
    if (e instanceof VaultBusy) return false;
    throw e;
  }
}

function autoArchived(store: Store, key: string): boolean {
  return !!store.db.get("SELECT 1 AS x FROM library_auto_archived WHERE key = ?", key);
}

/** A session's summary and folder from its own file: the transcript, else the vault's copy
 *  (`vaultPath`); a Codex rollout names only its folder. Nothing readable: both null. */
export function headerFacts(key: string, transcript: string | null, vaultPath: string | null): { summary: string | null; cwd: string | null } {
  const file = transcript && fs.existsSync(transcript) ? transcript : vaultPath ? path.join(vaultPath, "transcript.jsonl") : null;
  if (!file) return { summary: null, cwd: null };
  if (key.startsWith("codex/")) return { summary: null, cwd: codexSessionMeta(file)?.cwd ?? null };
  return readSessionHeader(file);
}

/** The Library page: every library entry with its session facts where the
 *  session is still on disk, plus the vault total and the auto-keep switch.
 *  An entry outside the 50 newest of its account reads them from its own file. */
export function libraryList(store: Store, nowMs = Date.now()) {
  const recent = new Map(sessionsWithGit(50).map((r) => [r.key, r]));
  const cache = readPrCache(prCacheFile(ROOT));
  const look = conversationLookup();
  // One entry per conversation, under its root; the facts are the session that runs now (its tip).
  const seen = new Set<string>();
  const convEntries = libraryAll(store).flatMap((stored) => {
    const conv = look(stored.key);
    if (seen.has(conv.root)) return [];
    seen.add(conv.root);
    return [conversationEntry(store, conv)!];
  });
  const entries = convEntries.map((e) => {
    const s = resolveSession(e.key);
    const at = s?.key ?? e.key;
    const r = recent.get(at);
    const pr = r ? prsForRow(r, cache)[0] : undefined;
    const f = libraryFacts(store, at, s?.files ?? null, nowMs);
    const mtime = s && fs.existsSync(s.files.transcript) ? fs.statSync(s.files.transcript).mtimeMs : null;
    const own = r ? null : headerFacts(at, s?.files.transcript ?? null, vaultEntry(store, at)?.path ?? null);
    const ownCwd = own?.cwd && fs.existsSync(own.cwd) ? own.cwd : null;
    return {
      ...e,
      summary: r ? (r.row.summary ?? null) : (own?.summary ?? null),
      cwd: r ? (r.git?.cwd ?? r.row.cwd ?? null) : (own?.cwd ?? null),
      branch: r ? (r.git?.branch ?? null) : ownCwd ? (gitFacts(ownCwd)?.branch ?? null) : null,
      pr: pr ? { number: pr.number, lifecycle: pr.lifecycle } : null,
      lastMs: mtime ?? Date.parse(e.updatedAt),
      kept: f.kept,
      canResume: f.canResume,
    };
  });
  return { autoKeep: autoKeepOn(), vaultBytes: vaultBytes(store), entries };
}

/** The Library page's facts per session: entry (the conversation's, `conv`, when it is one of several parts), kept state, deadline. */
export function libraryFacts(store: Store, key: string, files: SessionFiles | null, nowMs = Date.now(), conv?: ConversationKeys) {
  const e = conv ? conversationEntry(store, conv) : libraryEntry(store, key);
  const v = vaultEntry(store, key);
  const exists = !!files && fs.existsSync(files.transcript);
  const cfg = files ? path.resolve(files.fileHistory, "..", "..") : null;
  const state = keptState({ vaultBytes: v?.bytes ?? null, transcriptExists: exists, mtimeMs: exists ? fs.statSync(files!.transcript).mtimeMs : null, periodDays: cfg ? cleanupPeriodDays(cfg) : 30, nowMs });
  return { library: e, kept: state, vault: v ? { bytes: v.bytes, copiedAt: v.copiedAt } : null, canResume: exists };
}

export { vaultBytes };

/** A linked worktree of a session whose PR is merged, with the live sessions that still work in it. */
export interface MergedWorktree {
  path: string;
  dirty: boolean;
  keys: string[];
  /** Live sessions in this worktree, merged or not: removing it would pull the folder from under them. */
  live: string[];
}

/**
 * Remove the linked worktrees of sessions whose PR is merged, skipping any
 * worktree with changes or with a live session in it. Asks first unless --yes.
 */
export function mergedWorktrees(): MergedWorktree[] {
  const cache = readPrCache(prCacheFile(ROOT));
  const rows = sessionsWithGit(50);
  const out = new Map<string, MergedWorktree>();
  for (const r of rows) {
    if (!r.git?.worktree) continue;
    if (!prsForRow(r, cache).some((p) => p.lifecycle === "MERGED")) continue;
    const top = r.git.toplevel;
    const cur = out.get(top) ?? { path: top, dirty: r.git.dirty, keys: [], live: rows.filter((o) => o.row.live && o.git?.toplevel === top).map((o) => o.key) };
    cur.keys.push(r.key);
    out.set(top, cur);
  }
  return [...out.values()];
}

/** The merged worktrees the named sessions work in; every one when none is named. Pure. */
export function worktreesFor<W extends { keys: string[] }>(list: readonly W[], sessions: readonly string[]): W[] {
  return sessions.length ? list.filter((w) => w.keys.some((k) => sessions.includes(k))) : [...list];
}

export interface CleanupResult {
  removed: string[];
  skipped: { path: string; reason: string }[];
  /** Without --yes: what would be removed. */
  wouldRemove: string[];
  /** The removed trees whose branch Nexus made, with the main checkout it lives in: what the app may offer to delete next (second pass 3.4). */
  branches: { path: string; branch: string; main: string; head: string }[];
}

/** A removal that took the tree: its branch and main checkout, and whether Nexus made that branch. */
export interface RemovedTree {
  branch: string | null;
  main?: string;
  nexusBranch?: boolean;
  /** The tree's head: the tip the app passes to `worktrees delete-branch --tip`. */
  head?: string;
}

/** Removes (with `yes`) the worktrees that can go and says why the others stay. `remove` returns git's refusal, or null / what it removed. */
export function cleanupWorktrees(list: readonly MergedWorktree[], yes: boolean, remove: (path: string) => string | null | RemovedTree = removeLinkedWorktree): CleanupResult {
  const res: CleanupResult = { removed: [], skipped: [], wouldRemove: [], branches: [] };
  for (const w of list) {
    const why = w.live.length ? `a live session works in it (${w.live.join(", ")})` : w.dirty ? "it has changes" : null;
    if (why) res.skipped.push({ path: w.path, reason: why });
    else if (!yes) res.wouldRemove.push(w.path);
    else {
      const out = remove(w.path);
      if (typeof out === "string") res.skipped.push({ path: w.path, reason: `git kept it: ${out}` });
      else {
        res.removed.push(w.path);
        if (out?.nexusBranch && out.branch && out.main && out.head) res.branches.push({ path: w.path, branch: out.branch, main: out.main, head: out.head });
      }
    }
  }
  return res;
}

/** Through the one removal (src/worktrees.ts, ADR-012 9): agent-config's apply when installed, else git without --force; the branch stays. */
function removeLinkedWorktree(dir: string): string | RemovedTree {
  const r = removeTree(dir, { yes: true }, removeDeps());
  return r.removed ? { branch: r.branch, main: r.main, nexusBranch: r.nexusBranch, head: r.head } : (r.refused ?? "not removed");
}

export function cmdCleanup(sessions: readonly string[], flags: Record<string, string | boolean>): void {
  const list = worktreesFor(mergedWorktrees(), sessions);
  const res = cleanupWorktrees(list, !!flags.yes);
  if (flags.json) return void console.log(JSON.stringify(res));
  if (list.length === 0) return void console.log(sessions.length ? "None of these sessions works in the worktree of a merged PR." : "No worktree of a merged session to clean up.");
  for (const s of res.skipped) console.log(`skip ${s.path}: ${s.reason}`);
  for (const p of res.wouldRemove) console.log(`would remove ${p} (merged; ${list.find((w) => w.path === p)!.keys.join(", ")})`);
  for (const p of res.removed) console.log(`removed ${p}`);
  if (res.wouldRemove.length) console.log("\nRun again with --yes to remove them.");
}

/** A Codex session resumes as it is, with `codex resume <id>` on its own account
 *  in the folder it ran in; the preflight's other ways are Claude's. */
function resumeCodex(key: string, transcript: string, how: How, flags: Record<string, string | boolean>): void {
  const [, account, id] = key.split("/");
  if (how !== "continue") die(`a Codex session resumes as it is (--how continue); to move it to another account: agent-nexus takeover ${id} --provider codex --to <profile>`);
  if (!fs.existsSync(transcript)) die(`no Codex session ${key} with a rollout`);
  const cwd = codexSessionMeta(transcript)?.cwd ?? null;
  const folder = cwd && fs.existsSync(cwd) ? cwd : null;
  const command = codexResumeCommand(account, id, folder);
  if (flags.json) return void console.log(JSON.stringify({ key, cwd: folder, commands: [command], commandLines: [shellLine(command)] }, null, 2));
  console.log(folder ? `✓ resumes in ${folder}` : `! its folder ${cwd ?? "(not recorded)"} is gone; it resumes where this runs`);
  console.log(`\n  ${shellLine(command)}`);
  if (!flags.yes) return void console.log("\nRun it with --yes.");
  const r = spawnSync(process.execPath, [process.argv[1], ...command.slice(1)], { stdio: "inherit" });
  if (r.status !== 0) die(`stopped: ${shellLine(command)} exited ${r.status}`);
}

/** The resume preflight of a Claude session (src/resume.ts): where it last worked, its git state, the account's readiness. */
export function claudePreflight(s: { key: string; files: SessionFiles; account: string }, how: How, toAccount?: string): Preflight {
  const id = s.key.split("/")[2]!;
  const cfg = configDir("claude", s.account);
  const header = readSessionHeader(s.files.transcript);
  const events = readEvents(eventFile(ROOT, "claude", s.account));
  const cwd = lastHookCwd(events, id) ?? header.cwd ?? null;
  const git = cwd ? gitFacts(cwd) : null;
  const acct = how === "account" ? (toAccount ?? s.account) : s.account;
  const usage = cachedUsage("claude", acct).snapshot;
  const tight = usage?.windows.reduce<number | null>((m, w) => (w.utilization === null ? m : Math.max(m ?? 0, w.utilization)), null) ?? null;
  return preflight({
    sessionId: id,
    account: s.account,
    cwd,
    branch: git?.branch ?? null,
    headSha: git?.headSha ?? null,
    worktree: git?.worktree ?? false,
    how,
    ...(toAccount !== undefined ? { toAccount } : {}),
    briefPath: briefPathFor(cfg, id),
    account_ready: { signedIn: identity("claude", acct) !== null, tightestPct: tight },
  });
}

const EXPECT_TARGETS: readonly Target[] = ["same_cwd", "worktree", "new_worktree"];

/**
 * `agent-nexus sessions resume <session> [--how continue|fork|account|brief]
 * [--to <account>] [--json] [--yes]` — the preflight, the suggestion and the
 * exact commands (spec §8.4). Without --yes it only shows them.
 */
export function cmdResume(arg: string | undefined, flags: Record<string, string | boolean>): void {
  if (!arg) die("usage: agent-nexus sessions resume <session> [--how continue|fork|account|brief] [--to <account>] [--yes [--expect-target same_cwd|worktree|new_worktree]]");
  const how = (typeof flags.how === "string" ? flags.how : "continue") as How;
  if (!["continue", "fork", "account", "brief"].includes(how)) die("--how is one of continue, fork, account, brief");
  const s = resolveSession(arg);
  if (s?.key.startsWith("codex/")) return resumeCodex(s.key, s.files.transcript, how, flags);
  if (!s || !fs.existsSync(s.files.transcript)) die(`no Claude session ${arg} with a transcript${s ? "; restore it from the vault first: agent-nexus sessions vault " + s.key + " restore" : ""}`);
  const toAccount = typeof flags.to === "string" ? flags.to : undefined;
  if (how === "account" && !toAccount) die("--how account needs --to <account>");
  const expect = flags["expect-target"];
  if (expect !== undefined && (typeof expect !== "string" || !EXPECT_TARGETS.includes(expect as Target))) die("--expect-target is one of same_cwd, worktree, new_worktree");
  const p = claudePreflight(s, how, toAccount);
  // The preflight writes nothing; a brief it plans behind a link is skipped here and refused by `handoff extract`.
  const linked = how === "brief" ? linkedHandoffFolder(configDir("claude", s.account)) : null;
  if (linked) console.error(`Skipped the handoff brief: ${linked} is a link, so \`handoff extract\` will not write one there.`);
  // Running the plan would stop at its extract step: refuse before any step starts.
  if (linked && flags.yes) die(`${linked} is a link, so the handoff brief cannot be written there. Nothing was run.`);
  // The window confirmed a plan it showed: with --yes, a plan that differs now (the checkout got dirty, the branch went) is not run.
  if (flags.yes && expect !== undefined && p.target !== expect) die(`the plan changed since you saw it: you saw ${expect}, it is now ${p.target}. Nothing was run; open Resume again.`);
  if (flags.json) {
    console.log(JSON.stringify({ key: s.key, ...p, commandLines: p.commands.map(shellLine) }, null, 2));
    return;
  }
  for (const c of p.checks) console.log(`${c.ok ? "✓" : "!"} ${c.text}`);
  console.log(`\n${p.suggestion}\n`);
  for (const c of p.commands) console.log(`  ${shellLine(c)}`);
  if (!flags.yes) return void console.log("\nRun them with --yes.");
  for (const c of p.commands) {
    const r = spawnSync(c[0] === "agent-nexus" ? process.execPath : c[0], c[0] === "agent-nexus" ? [process.argv[1], ...c.slice(1)] : c.slice(1), { stdio: "inherit" });
    if (r.status !== 0) die(`stopped: ${shellLine(c)} exited ${r.status}`);
  }
}
