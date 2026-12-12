/**
 * Share user-level settings across profiles via links.
 *
 * Two link kinds, because Claude Code's settings writer writes atomically
 * (write-temp + rename), which breaks a symlinked FILE but not a symlinked
 * DIRECTORY (issue #40857, verified in tests/integration.test.ts):
 *
 *   - Directories (`skills/`, `commands/`, `agents/`) — genuinely shared. A
 *     write inside the linked dir lands in the source. Linked as a symlink on
 *     POSIX, a junction on win32 (junctions need no elevation).
 *   - Files (`settings.json`, `keybindings.json`, `CLAUDE.md`) — linked, but
 *     an in-profile `/config` write forks the file (the rename replaces the
 *     link with a regular file). `agent-nexus share sync` detects a forked link
 *     from the manifest, pushes the profile's edit back into the source, and
 *     re-links (last-sync-wins across profiles). On win32, file symlinks need
 *     Developer Mode/admin, so file links degrade with a message there.
 *
 *   - Prompt history (`history.jsonl`, what ↑ and Ctrl+R search) — always
 *     linked: it holds no account state, and Claude Code only ever APPENDS to
 *     it (under a lock), so the link never forks. A profile's own file is
 *     merged into the shared one (chronological, de-duplicated) and kept as a
 *     `history.jsonl.pre-share*` backup instead of blocking the link.
 *
 * Account-/instance-scoped items (`.claude.json`, `.credentials.json`,
 * `plugins/`, `sessions/`, `ide/`, `statsig/`) are deliberately never shared,
 * nor is anything kept beside the config dir (usage history, the statusline
 * usage cache and its install marker).
 * Conversations (`projects/`, `plans/`) are a POSIX-only opt-in (`--history`).
 * (`plans/` defaults to `<CLAUDE_CONFIG_DIR>/plans/` in Claude Code, so plan-mode
 * files are otherwise isolated per profile — verified against claude-code 2.1.215.)
 *
 * A manifest (.agent-switch-shared.json) records what agent-switch created, so
 * unshare/sync only ever touch agent-switch-managed links, never user data.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { isAccountScopedKey } from "./claude-settings.js";
import { keepUnknown, readStored } from "./keep-unknown.js";
import { confineDir, recoverAsides, renameConfined, writeConfined, type Recovered } from "./plain-dir.js";

type ItemKind = "file" | "dir" | "log";

interface ShareItem {
  name: string;
  kind: ItemKind;
}

const BASE_ITEMS: ShareItem[] = [
  { name: "settings.json", kind: "file" },
  { name: "keybindings.json", kind: "file" },
  { name: "CLAUDE.md", kind: "file" },
  { name: "skills", kind: "dir" },
  { name: "commands", kind: "dir" },
  { name: "agents", kind: "dir" },
];

/** Append-only logs shared by every `share on`, but never part of a config
 *  export (`SHARED_ITEMS` is that export's allowlist). */
const LOG_ITEMS: ShareItem[] = [{ name: "history.jsonl", kind: "log" }];

/** Conversations + plan-mode files; opt-in — shares `claude --resume`
 *  and the plan store across accounts. `plans/` is a `dir`, so writes inside it
 *  reach the source (no atomic-rename fork), exactly like `projects/`. */
const HISTORY_ITEMS: ShareItem[] = [
  { name: "projects", kind: "dir" },
  { name: "plans", kind: "dir" },
];

/** Names exported for messaging/tests. */
export const SHARED_ITEMS = BASE_ITEMS.map((i) => i.name);
export const PROMPT_HISTORY = LOG_ITEMS[0].name;
export const HISTORY_ITEM_NAMES = [...HISTORY_ITEMS, ...LOG_ITEMS].map((i) => i.name);

const ITEM_KIND = new Map<string, ItemKind>(
  [...BASE_ITEMS, ...LOG_ITEMS, ...HISTORY_ITEMS].map((i) => [i.name, i.kind]),
);

const MANIFEST = ".agent-switch-shared.json";

/** The profile's config folder, checked to be a real folder: what this file writes into it stays there. */
const profileDir = (dir: string) => confineDir(dir, [], (d) => `${d} is a link; shared settings are written only inside it`);

const isLink = (p: string): boolean => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

/** The links the manifest names: plain names in the profile's folder only. A manifest that is itself a link is not read. */
function readManifest(dir: string): string[] {
  try {
    const file = path.join(dir, MANIFEST);
    if (isLink(file)) return [];
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    let data: any;
    try {
      data = JSON.parse(fs.readFileSync(fd, "utf8"));
    } finally {
      fs.closeSync(fd);
    }
    return Array.isArray(data?.links) ? data.links.filter((n: unknown) => typeof n === "string" && n !== "" && n === path.basename(n) && n !== "." && n !== "..") : [];
  } catch {
    return [];
  }
}

function writeManifest(dir: string, links: string[]): void {
  const stored = (isLink(path.join(dir, MANIFEST)) ? undefined : readStored(path.join(dir, MANIFEST))) as any;
  const seen = { links: readManifest(dir), tool: stored?.tool };
  writeConfined(profileDir(dir), MANIFEST, JSON.stringify(keepUnknown(stored, seen, { links, tool: "agent-switch" }), null, 2) + "\n");
}

/**
 * Create a link of the right kind for the platform. Directories use a junction
 * on win32 (no elevation); files use a native symlink everywhere. Throws on
 * failure so the caller can degrade (win32 file symlink without Dev Mode).
 */
function link(src: string, dst: string, kind: ItemKind): void {
  if (kind === "dir") {
    fs.symlinkSync(src, dst, process.platform === "win32" ? "junction" : "dir");
  } else {
    fs.symlinkSync(src, dst, process.platform === "win32" ? "file" : undefined);
  }
}

const stampOf = (l: string): number | null => {
  try {
    const t = JSON.parse(l)?.timestamp;
    return typeof t === "number" && Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
};

/**
 * Merge the lines of `extra` into the prompt history at `src`: de-duplicated by
 * exact line, ordered by timestamp (Claude Code reads the file newest-last, so
 * ↑ walks back in time). Unparseable lines keep their place after their
 * predecessor. Written via temp + rename; re-read when the source grew while we
 * merged, so a concurrent append is not lost. Returns the lines added.
 */
export function mergePromptHistory(src: string, extra: string): number {
  // Neither history is read through a link: its lines would land in the shared history.
  const linesOf = (f: string) => {
    if (isLink(f)) throw new Error(`the prompt history ${f} is a link; it is not merged`);
    return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter((l) => l.trim() !== "") : [];
  };
  const incoming = linesOf(extra);
  for (let attempt = 0; ; attempt++) {
    const before = fs.existsSync(src) ? fs.statSync(src).size : -1;
    const own = linesOf(src);
    const seen = new Set(own);
    const added = incoming.filter((l) => !seen.has(l) && (seen.add(l), true));
    if (added.length === 0) return 0;
    let last = 0;
    const keyed = [...own, ...added].map((l, i) => {
      last = stampOf(l) ?? last;
      return { l, i, t: last };
    });
    keyed.sort((a, b) => a.t - b.t || a.i - b.i);
    // A fresh temp name in the history's own (checked) folder: never written through a link planted there.
    const box = confineDir(path.dirname(src), [], (d) => `${d} is a link; the prompt history is not merged through it`);
    let grew = false;
    try {
      writeConfined(box, path.basename(src), keyed.map((k) => k.l).join("\n") + "\n", {
        rename: (tmp, file) => {
          const after = fs.existsSync(src) ? fs.statSync(src).size : -1;
          if (after !== before && attempt < 3) {
            grew = true;
            throw new Error("the prompt history grew while it was merged");
          }
          fs.renameSync(tmp, file);
        },
      });
    } catch (err) {
      if (grew) continue;
      throw err;
    }
    return added.length;
  }
}

/**
 * Puts back what a rename stopped between its two steps left aside in the profile folder (an adopted log on
 * its way to its backup name), as actions; one whose name was taken meanwhile is kept and named.
 */
function recoverProfile(targetDir: string): string[] {
  let r: Recovered;
  try {
    r = recoverAsides(profileDir(targetDir));
  } catch {
    return []; // a link at the folder: the steps below refuse it
  }
  return [
    ...r.restored.map((n) => `restored ${n} (a stopped rename had left it aside)`),
    ...r.kept.map((n) => `kept ${n}: a stopped rename left it aside and its name is taken again`),
    ...r.failed.map((n) => `could not put back ${n}: a stopped rename left it aside`),
  ];
}

/** Merge a profile's own prompt history into the shared one, keep the original
 *  as a backup next to it, and leave the slot free for the link. */
function adoptLog(src: string, dst: string, name: string): string {
  const n = mergePromptHistory(src, dst);
  let backup = `${dst}.pre-share`;
  if (fs.existsSync(backup)) backup = `${backup}-${Date.now()}`;
  renameConfined(profileDir(path.dirname(dst)), path.basename(dst), path.basename(backup));
  return `merged ${n} prompt(s) from ${name} (original kept as ${path.basename(backup)})`;
}

/** True when the existing symlink already points at src (junction paths on
 *  win32 may carry a trailing separator / `\\?\` prefix, so compare loosely). */
function pointsAt(dst: string, src: string): boolean {
  try {
    const target = fs.readlinkSync(dst).replace(/[\\/]+$/, "");
    return path.resolve(target) === path.resolve(src);
  } catch {
    return false;
  }
}

// Keys that must never propagate across profiles via a shared settings.json:
// MCP server definitions (which can carry OAuth/device tokens), login and auth
// settings, and credential-shaped names. One list with claude-settings.ts, so
// sharing and the settings sync withhold the same keys.
/** Reason string when a settings.json carries account-scoped keys that must not
 *  be shared, else null. Malformed JSON is not blocked — the guard targets the
 *  known sensitive keys, not file validity. Exported for the share guard test. */
export function settingsSharingRisk(settingsPath: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const hit = Object.keys(parsed as Record<string, unknown>).find((k) => isAccountScopedKey(k));
  return hit ? `contains "${hit}" — MCP, login and credential settings are account-scoped and never shared` : null;
}

/** Link items from sourceDir into targetDir. Returns human-readable actions. */
export function applySharing(sourceDir: string, targetDir: string, withHistory: boolean): string[] {
  const actions: string[] = [];
  const items = withHistory ? [...BASE_ITEMS, ...LOG_ITEMS, ...HISTORY_ITEMS] : [...BASE_ITEMS, ...LOG_ITEMS];
  const managed = new Set(readManifest(targetDir));
  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  actions.push(...recoverProfile(targetDir));

  for (const item of items) {
    const src = path.join(sourceDir, item.name);
    const dst = path.join(targetDir, item.name);

    let st: fs.Stats | null = null;
    try {
      st = fs.lstatSync(dst);
    } catch {
      /* absent */
    }

    // The shared prompt history starts empty when the source never had one.
    if (item.kind === "log" && !fs.existsSync(src) && process.platform !== "win32") {
      fs.writeFileSync(src, "", { mode: 0o600 });
    }
    if (!fs.existsSync(src)) continue;

    if (st?.isSymbolicLink()) {
      if (pointsAt(dst, src)) {
        managed.add(item.name);
        continue; // already correct
      }
      if (!managed.has(item.name)) {
        actions.push(`skipped ${item.name}: foreign symlink present`);
        continue;
      }
      fs.unlinkSync(dst); // ours, retarget
    } else if (st) {
      // A regular file/dir sits where a link would go.
      if (item.kind === "log" && st.isFile() && process.platform !== "win32") {
        actions.push(adoptLog(src, dst, item.name));
      } else if (item.kind === "file" && managed.has(item.name)) {
        // We linked it before; it's now a regular file → an in-profile write
        // forked it. Don't clobber — `share sync` reconciles it.
        actions.push(`forked ${item.name}: run 'agent-nexus share sync' to re-link`);
        continue;
      } else {
        actions.push(`skipped ${item.name}: profile has its own copy (remove it to share)`);
        continue;
      }
    }

    if (item.name === "settings.json") {
      const risk = settingsSharingRisk(src);
      if (risk) {
        actions.push(`skipped ${item.name}: ${risk}`);
        continue;
      }
    }

    try {
      link(src, dst, item.kind);
      managed.add(item.name);
      actions.push(`linked ${item.name}`);
    } catch (err: any) {
      if (process.platform === "win32" && item.kind !== "dir") {
        actions.push(
          `skipped ${item.name}: Windows file symlinks need Developer Mode or admin ` +
            `(directories are shared via junction regardless)`,
        );
      } else {
        throw err;
      }
    }
  }

  writeManifest(targetDir, [...managed]);
  return actions;
}

/**
 * Reconcile forked file links: a managed file that is now a regular file was
 * forked by an in-profile `/config` write. Push its content back into the
 * shared source (so the edit propagates, last-sync-wins), then re-link. Also
 * re-creates a managed link that vanished. Directory links do not fork, so an
 * unexpected directory in place of a link is reported, never clobbered.
 */
export function syncSharing(sourceDir: string, targetDir: string): string[] {
  const actions: string[] = fs.existsSync(targetDir) ? recoverProfile(targetDir) : [];
  for (const name of readManifest(targetDir)) {
    const src = path.join(sourceDir, name);
    const dst = path.join(targetDir, name);
    const kind = ITEM_KIND.get(name) ?? "file";

    let st: fs.Stats | null = null;
    try {
      st = fs.lstatSync(dst);
    } catch {
      /* missing */
    }

    if (!st) {
      if (fs.existsSync(src)) {
        link(src, dst, kind);
        actions.push(`relinked ${name} (was missing)`);
      }
      continue;
    }
    if (st.isSymbolicLink()) continue; // intact

    if (st.isFile() && kind === "log") {
      actions.push(`${adoptLog(src, dst, name)}, re-linked`);
      link(src, dst, kind);
    } else if (st.isFile()) {
      // Forked file: propagate the profile's edit to the source, then re-link.
      if (name === "settings.json") {
        const risk = settingsSharingRisk(dst);
        if (risk) {
          actions.push(`skipped ${name}: ${risk} — profile edit not pushed to the shared source`);
          continue;
        }
      }
      fs.mkdirSync(path.dirname(src), { recursive: true });
      fs.copyFileSync(dst, src);
      fs.unlinkSync(dst);
      link(src, dst, "file");
      actions.push(`synced ${name} (profile edit pushed to source, re-linked)`);
    } else {
      actions.push(`skipped ${name}: unexpected directory where a link was — left untouched`);
    }
  }
  return actions;
}

/**
 * Link the shared items a profile has none of (follow.ts): directories and
 * files except settings.json, which the settings sync merges instead. What the
 * profile has of its own, or a link it already has, is left alone.
 */
export function linkMissing(sourceDir: string, targetDir: string): string[] {
  const actions: string[] = [];
  const managed = new Set(readManifest(targetDir));
  let added = false;
  for (const item of BASE_ITEMS) {
    if (item.name === "settings.json") continue;
    const src = path.join(sourceDir, item.name);
    const dst = path.join(targetDir, item.name);
    if (!fs.existsSync(src)) continue;
    try {
      fs.lstatSync(dst);
      continue;
    } catch {
      /* absent: link it */
    }
    try {
      link(src, dst, item.kind);
    } catch {
      continue; // win32 without file symlinks: the item stays the profile's own
    }
    managed.add(item.name);
    added = true;
    actions.push(`linked ${item.name}`);
  }
  if (added) writeManifest(targetDir, [...managed]);
  return actions;
}

/** The directory a profile's managed links point into, or null without any. */
export function sharedSourceOf(targetDir: string): string | null {
  for (const name of readManifest(targetDir)) {
    try {
      return path.dirname(path.resolve(targetDir, fs.readlinkSync(path.join(targetDir, name))));
    } catch {
      /* forked or gone: try the next */
    }
  }
  return null;
}

/**
 * The real folder a profile's conversation history is shared from: when `<targetDir>/projects`
 * is the link `share on --history` made (named in the manifest) and it points at another
 * folder's own `projects/` (a plain folder there, reached through no further link), its real
 * path; null otherwise.
 */
export function sharedHistoryProjects(targetDir: string): string | null {
  if (!readManifest(targetDir).includes("projects")) return null;
  const dst = path.join(targetDir, "projects");
  try {
    if (!fs.lstatSync(dst).isSymbolicLink()) return null;
    // A junction's target may carry the `\\?\` prefix and a trailing separator.
    const to = path.resolve(targetDir, fs.readlinkSync(dst).replace(/^\\\\\?\\/, "").replace(/[\\/]+$/, ""));
    if (path.basename(to) !== "projects" || !fs.lstatSync(to).isDirectory()) return null;
    const real = path.join(fs.realpathSync.native(path.dirname(to)), "projects");
    if (fs.realpathSync.native(to) !== real || fs.realpathSync.native(dst) !== real) return null;
    if (real === path.join(fs.realpathSync.native(targetDir), "projects")) return null;
    return real;
  } catch {
    return null;
  }
}

export type LinkState = "linked" | "forked" | "missing";

/** Health of each manifest-managed link in a profile, for `doctor`.
 *  `linked` = intact symlink/junction; `forked` = a /config write replaced it
 *  with a regular file (run `share sync`); `missing` = the link is gone. */
export function sharedLinkHealth(targetDir: string): { name: string; state: LinkState }[] {
  return readManifest(targetDir).map((name) => {
    const dst = path.join(targetDir, name);
    try {
      return { name, state: fs.lstatSync(dst).isSymbolicLink() ? "linked" : "forked" };
    } catch {
      return { name, state: "missing" };
    }
  });
}

/** Remove agent-switch-created links only (manifest-guarded). */
export function removeSharing(targetDir: string): string[] {
  const actions: string[] = [];
  for (const name of readManifest(targetDir)) {
    const dst = path.join(targetDir, name);
    try {
      const st = fs.lstatSync(dst);
      // A symlink (POSIX) or a junction (win32, reported as a symlink by
      // lstat) is ours to remove; a forked regular file is the user's, leave it.
      if (st.isSymbolicLink()) {
        const shared = ITEM_KIND.get(name) === "log" && fs.existsSync(dst) ? fs.realpathSync(dst) : null;
        fs.unlinkSync(dst);
        // Unsharing must not empty a profile's prompt history: it keeps a copy, created at the
        // freed name in the profile's own folder (never written through a link planted there).
        if (shared) {
          // The shared history may grow while it is copied (a live session appends): try again, and say so when it never settles.
          let copied = false;
          let why = "";
          for (let attempt = 0; attempt < 3 && !copied; attempt++) {
            try {
              writeConfined(profileDir(targetDir), name, { copyOf: shared }, { exclusive: true });
              copied = true;
            } catch (err) {
              why = (err as Error).message;
              if ((err as NodeJS.ErrnoException).code === "EEXIST") break;
            }
          }
          actions.push(copied ? `unlinked ${name}` : `unlinked ${name}; its copy was not kept (${why}); the shared one stays at ${shared}`);
        } else actions.push(`unlinked ${name}`);
      }
    } catch {
      /* already gone */
    }
  }
  writeManifest(targetDir, []);
  return actions;
}
