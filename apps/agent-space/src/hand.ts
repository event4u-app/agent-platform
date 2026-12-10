// `agent-space hand` (roadmap 2.1, 2.2; D6, D9, D11): a copy of one entry into a
// repository's ignored agents/tmp/, with a handoff id, an intent and a receipt
// kept on this machine under <home>/handoffs/. The original stays in Space.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { newEntryText, parseEntry, type Value } from "./entry.js";
import { EXIT, notFound, refused, SpaceError, usage } from "./errors.js";
import { guardCheck, type GuardInput } from "./guard.js";
import { DIR_MODE, type Env, exists, FILE_MODE, openHome, plainPath, POSIX, tighten } from "./home.js";
import { checkId } from "./model.js";
import { contentHash, editEntry, findEntry, type LoadedEntry, loadEntry, sha256, storeName, writeGuarded } from "./store.js";
import { GIT_REDIRECTS } from "./vault.js";

export const INTENTS = ["note", "knowledge", "todo"] as const;
export type Intent = (typeof INTENTS)[number];
export const HANDOFF_ID = /^h-[0-9a-f]{12}$/;
export const HAND_STORE = "space.hand";
export const RECEIPT_STORE = "space.handoff";
const COPY_FILE = /^agents\/tmp\/space-[a-z0-9][a-z0-9-]{2,63}-(?:note|knowledge|todo)\.md$/;

export interface Receipt {
  readonly schema: 1;
  readonly handoff: string;
  readonly vault: string;
  readonly entry: string;
  readonly intent: Intent;
  /** The repository's real path on this machine. */
  readonly repo: string;
  /** Relative to the repository, with `/`. */
  readonly file: string;
  readonly at: string;
  /** The entry's content hash as handed (contentHash: its text without the `handed:` and `updated:` lines). */
  readonly entry_hash: string;
  /** sha256 of the copy as written. */
  readonly copy_hash: string;
}

export type GuardReport = { readonly ok: true } | { readonly ok: false; readonly findings: { rule: string; kind: string; line: number; column: number }[] };

export interface HandResult {
  readonly written: boolean;
  readonly already: boolean;
  readonly handoff: string;
  readonly vault: string;
  readonly entry: string;
  readonly intent: Intent;
  readonly repo: string;
  readonly file: string;
  readonly binding: Readonly<Record<string, Value>> | null;
  readonly taint: string | null;
  /** The entry's content hash now; `--confirm --if-hash` binds the hand to it. */
  readonly entry_hash: string;
  readonly guard: GuardReport;
  readonly preview: string;
}

export function checkIntent(v: string | undefined): Intent {
  if (v === undefined || !(INTENTS as readonly string[]).includes(v)) throw usage(`--as is one of ${INTENTS.join(", ")}`);
  return v as Intent;
}

export function checkHandoffId(v: string): string {
  if (!HANDOFF_ID.test(v)) throw usage(`${JSON.stringify(v)} is no handoff id (h- and 12 hex digits)`);
  return v;
}

export const handoffId = (vault: string, entry: string, repo: string, intent: string): string =>
  `h-${sha256(`${vault}\0${entry}\0${repo}\0${intent}`).slice(0, 12)}`;

export const copyFile = (entry: string, intent: Intent): string => `agents/tmp/space-${entry}-${intent}.md`;

export const samePath = (a: string, b: string): boolean => {
  const n = (p: string): string => path.normalize(p);
  return process.platform === "win32" ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};

/** Git without anything that could point it at another repository or hand it outside configuration. */
export function git(repo: string, args: readonly string[]): { status: number; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!GIT_REDIRECTS.includes(k) && !/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(k)) env[k] = v;
  const r = spawnSync("git", ["-c", "core.fsmonitor=false", "-C", repo, ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.error && (r.error as NodeJS.ErrnoException).code === "ENOENT") throw new SpaceError(EXIT.usage, "git is not on PATH; hand asks Git whether the target is ignored. Install Git and run the command again.");
  if (r.error) throw refused(`git failed in ${repo}: ${r.error.message}`);
  return { status: r.status ?? -1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** The real path of `arg`, which must be the top of a Git work tree. */
export function resolveRepo(arg: string): string {
  const abs = path.resolve(arg);
  if (!exists(abs)) throw refused(`--repo ${abs} does not exist`);
  const real = fs.realpathSync.native(abs);
  if (!fs.statSync(real).isDirectory()) throw refused(`--repo ${abs} is not a folder`);
  const r = git(real, ["rev-parse", "--show-toplevel"]);
  if (r.status !== 0) throw refused(`--repo ${abs} is not in a Git work tree; give the top folder of a repository`);
  const top = fs.realpathSync.native(r.stdout.trim());
  if (!samePath(top, real)) throw refused(`--repo ${abs} is not the top of a Git work tree; its top is ${top}`);
  return real;
}

/**
 * agents/ and agents/tmp/ of `repo`: never symlinks, never files. With `create`
 * the missing ones are made (0700) and agents/tmp/ is returned confined to the
 * repository's real path; without, nothing is made.
 */
function tmpDir(repo: string, create: boolean): string {
  let p = repo;
  for (const part of ["agents", "tmp"]) {
    p = path.join(p, part);
    if (!exists(p)) {
      if (!create) return path.join(repo, "agents", "tmp");
      fs.mkdirSync(p, { mode: DIR_MODE });
      if (POSIX) fs.chmodSync(p, DIR_MODE);
    }
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) throw refused(`${p} is a symlink; hand never writes through one`);
    if (!st.isDirectory()) throw refused(`${p} is not a folder`);
  }
  if (create && !samePath(fs.realpathSync.native(p), path.join(repo, "agents", "tmp"))) throw refused(`${p} does not resolve inside ${repo}; nothing written`);
  return p;
}

/** Refuses unless the copy's place is free, ignored by Git and not tracked. Writes nothing. */
function checkTarget(repo: string, rel: string): void {
  tmpDir(repo, false);
  if (git(repo, ["ls-files", "--error-unmatch", "--", rel]).status === 0) throw refused(`${rel} is tracked in ${repo}; hand writes only to an ignored, untracked place`);
  // Only the repository's own .gitignore files and .git/info/exclude count: an empty
  // core.excludesFile leaves out the person's global excludes file (and Git's XDG
  // default), which another machine or another Git config would not have.
  const ignored = git(repo, ["-c", "core.excludesFile=", "check-ignore", "-q", "--", rel]);
  if (ignored.status === 1) throw refused(`${rel} is not ignored in ${repo}; add agents/tmp/ to .gitignore and run the command again`);
  if (ignored.status !== 0) throw refused(`git check-ignore failed in ${repo}: ${ignored.stderr.trim()}`);
  const target = path.join(repo, ...rel.split("/"));
  if (exists(target)) throw refused(`${target} exists already and no receipt names it; it is not overwritten. Move it away or remove it, then run the command again`);
}

const appeared = (target: string): SpaceError => refused(`${target} appeared while the copy was written; it is not overwritten`);

/**
 * A new temp file in agents/tmp/, a second look that agents/tmp/ still is the
 * repository's own, then a hard link to the copy's name, which fails instead of
 * replacing a file that appeared there. The temp file goes in every case.
 */
function writeCopy(repo: string, rel: string, text: string): void {
  const dir = tmpDir(repo, true);
  const target = path.join(dir, path.basename(rel));
  const tmp = path.join(dir, `.${path.basename(rel)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  let made = false;
  try {
    fs.writeFileSync(tmp, text, { mode: FILE_MODE, flag: "wx" });
    made = true;
    if (POSIX) fs.chmodSync(tmp, FILE_MODE);
    // agents/tmp/ may have been swapped since tmpDir looked; the temp file shows where it really landed.
    if (!samePath(fs.realpathSync.native(path.dirname(tmp)), path.join(repo, "agents", "tmp"))) throw refused(`${dir} no longer resolves inside ${repo}; nothing written`);
    try {
      fs.linkSync(tmp, target);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EEXIST") throw appeared(target);
      if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EOPNOTSUPP" && code !== "ENOSYS") throw e;
      // No hard links on this filesystem (some Windows and network volumes): a last look
      // and a rename, which still replaces a file that appears between the two.
      if (exists(target)) throw appeared(target);
      fs.renameSync(tmp, target);
    }
  } finally {
    if (made) fs.rmSync(tmp, { force: true });
  }
}

const BINDINGS = ["project", "product", "team"] as const;

function binding(e: LoadedEntry): Record<string, Value> | null {
  const f = e.parsed.fields;
  const b = BINDINGS.filter((k) => f[k] !== undefined);
  return b.length ? Object.fromEntries(b.map((k) => [k, f[k] as Value])) : null;
}

const taintOf = (e: LoadedEntry): string | null => {
  const t = e.parsed.fields.taint;
  return t === undefined ? null : typeof t === "string" ? t : JSON.stringify(t);
};

const handedIds = (v: Value | undefined): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" && v ? [v] : []);

/** The copy: a header naming the handoff, then `# <title>` and the entry's body. */
export function copyText(e: LoadedEntry, hid: string, intent: Intent, at: string): string {
  const f = e.parsed.fields;
  const fields: [string, Value][] = [
    ["space_handoff", hid],
    ["space_entry", e.id],
    ["intent", intent],
    ["handed", at],
  ];
  for (const [k, v] of Object.entries(binding(e) ?? {})) fields.push([k, v]);
  if (f.taint !== undefined) fields.push(["taint", f.taint]);
  const body = e.parsed.body;
  return newEntryText(fields, `# ${String(f.title ?? "")}\n${body === "" ? "" : `\n${body}`}`);
}

function guardReport(text: string, guard: GuardInput, falsePositive: readonly number[]): GuardReport {
  try {
    guardCheck(HAND_STORE, text, guard, falsePositive);
    return { ok: true };
  } catch (e) {
    if (!(e instanceof SpaceError) || e.exit !== EXIT.guard || e.detail.reason !== "secret-found") throw e;
    const findings = (e.detail.findings as { rule: string; kind: string; line: number; column: number }[]).map((x) => ({ rule: x.rule, kind: x.kind, line: x.line, column: x.column }));
    return { ok: false, findings };
  }
}

/**
 * A preview never echoes a secret back: on any finding the whole body is withheld
 * (a finding marks one line of a credential that may span several, like a PEM
 * key), and a header line carrying a finding reads `<masked>`.
 */
function masked(text: string, g: GuardReport): string {
  if (g.ok) return text;
  const p = parseEntry(text);
  const lines = new Set(g.findings.map((x) => x.line));
  const header = [p.open, ...p.lines.map((l) => l.raw), p.close].map((raw, i) => (lines.has(i + 1) ? `<masked>${p.eol}` : raw)).join("");
  const n = p.body === "" ? 0 : (p.body.match(/\n/g) ?? []).length + (p.body.endsWith("\n") ? 0 : 1);
  return `${header}<masked: ${n} lines withheld because the guard found a credential>${p.eol}`;
}

function receiptsDir(root: string, create: boolean): string {
  const dir = plainPath(root, ["handoffs"]);
  if (create && !exists(dir)) {
    fs.mkdirSync(dir, { mode: DIR_MODE });
    if (POSIX) fs.chmodSync(dir, DIR_MODE);
  } else if (create) tighten(dir);
  return dir;
}

function parseReceipt(text: string): Receipt | null {
  try {
    const r = JSON.parse(text) as Partial<Receipt>;
    if (r.schema !== 1 || typeof r.handoff !== "string" || !HANDOFF_ID.test(r.handoff)) return null;
    if (typeof r.repo !== "string" || typeof r.file !== "string" || typeof r.entry !== "string" || typeof r.vault !== "string") return null;
    return r as Receipt;
  } catch {
    return null;
  }
}

function readReceipt(root: string, hid: string): Receipt | null {
  const file = plainPath(root, ["handoffs", `${hid}.json`], true);
  if (!exists(file)) return null;
  const r = parseReceipt(fs.readFileSync(file, "utf8"));
  if (r === null || r.handoff !== hid) throw refused(`${file} is no receipt agent-space wrote; fix or remove it by hand`);
  return r;
}

/** Every receipt on this machine, by handoff id. Reads only; no home → none. */
export function allReceipts(env: Env): Map<string, Receipt> {
  const out = new Map<string, Receipt>();
  const root = openHome(env, false);
  if (root === null) return out;
  const dir = plainPath(root, ["handoffs"]);
  if (!exists(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    const m = /^(h-[0-9a-f]{12})\.json$/.exec(name);
    if (!m) continue;
    const file = path.join(dir, name);
    if (!fs.lstatSync(file).isFile()) continue;
    const r = parseReceipt(fs.readFileSync(file, "utf8"));
    if (r !== null && r.handoff === m[1]) out.set(r.handoff, r);
  }
  return out;
}

/** This machine's receipts for one repository (its real path). A pure read, for the MCP server too. */
export function handedTo(env: Env, repoRealPath: string): Receipt[] {
  return [...allReceipts(env).values()].filter((r) => samePath(r.repo, repoRealPath));
}

export type CopyState = "present" | "consumed" | "gone" | "elsewhere";

/** Where a handoff's copy is: still in agents/tmp/, moved to agents/tmp.old/, gone, or (no receipt here) elsewhere. */
export function copyState(r: Receipt | undefined): CopyState {
  if (r === undefined) return "elsewhere";
  if (exists(path.join(r.repo, ...r.file.split("/")))) return "present";
  if (exists(path.join(r.repo, "agents", "tmp.old", path.basename(r.file)))) return "consumed";
  return "gone";
}

export interface HandOptions {
  readonly env: Env;
  readonly vault: string;
  readonly id: string;
  readonly repo: string;
  readonly intent: Intent;
  readonly confirm: boolean;
  /** With `confirm`: refused (exit 3) unless the entry's content hash is still this one. */
  readonly ifHash?: string;
  readonly guard: GuardInput;
  readonly falsePositive?: readonly number[];
  readonly now?: Date;
}

/** Adds `hid` to the entry's `handed:` list (ids only, never a path); returns the entry as written. */
function recordHanded(o: HandOptions, hid: string): LoadedEntry {
  const e = loadEntry(findEntry(o.env, o.vault, o.id));
  const ids = handedIds(e.parsed.fields.handed);
  if (ids.includes(hid)) return e;
  // The owner runs hand (D6), so this bookkeeping edit is the owner's, in shared/ too.
  return editEntry({ env: o.env, vault: o.vault, id: o.id, change: { set: { handed: [...ids, hid] } }, owner: true, guard: o.guard, now: o.now });
}

function writeReceipt(root: string, r: Receipt, guard: GuardInput): void {
  const dir = receiptsDir(root, true);
  writeGuarded({ store: RECEIPT_STORE, file: path.join(dir, `${r.handoff}.json`), text: `${JSON.stringify(r, null, 2)}\n`, guard, root });
}

const removeReceipt = (root: string, hid: string): void => fs.rmSync(plainPath(root, ["handoffs", `${hid}.json`], true), { force: true });

/**
 * The preview (writes nothing) or, with `confirm`, the hand: guard, repository
 * checks, receipt, copy, then the entry's `handed:` list. The receipt comes
 * first, so whatever stops a hand later, the same command finishes it and
 * `--undo` finds it. A receipt that exists already means the hand happened: no
 * second receipt, and a copy only when the first one never landed.
 */
export function hand(o: HandOptions): HandResult {
  const entry = loadEntry(findEntry(o.env, o.vault, o.id));
  const repo = resolveRepo(o.repo);
  const hid = handoffId(entry.vault.name, entry.id, repo, o.intent);
  const rel = copyFile(entry.id, o.intent);
  const root = entry.vault.root;
  const fp = o.falsePositive ?? [];
  const entryHash = contentHash(entry.text);
  if (o.confirm && o.ifHash !== undefined && o.ifHash !== entryHash) {
    throw new SpaceError(EXIT.concurrent, `entry ${entry.id} changed since the preview you confirm; nothing written. Run the preview again and confirm what it shows`);
  }
  const prior = readReceipt(root, hid);
  const at = prior?.at ?? (o.now ?? new Date()).toISOString();
  const text = copyText(entry, hid, o.intent, at);
  const base = { handoff: hid, vault: entry.vault.name, entry: entry.id, intent: o.intent, repo, file: rel, binding: binding(entry), taint: taintOf(entry), entry_hash: entryHash };
  if (prior !== null) {
    let written = false;
    // A run that stopped after its receipt is finished here: the copy again only when it
    // never landed (and only exactly the one the receipt names), then the entry's id.
    if (o.confirm && !handedIds(entry.parsed.fields.handed).includes(hid)) {
      if (copyState(prior) === "gone") {
        if (sha256(text) !== prior.copy_hash) {
          throw new SpaceError(EXIT.concurrent, `handoff ${hid} stopped before its copy landed, and entry ${entry.id} changed since; nothing written. Run agent-space hand --undo ${hid}, then hand it again`);
        }
        guardCheck(HAND_STORE, text, o.guard, fp);
        checkTarget(repo, rel);
        writeCopy(repo, rel, text);
        written = true;
      }
      recordHanded(o, hid);
    }
    const g = guardReport(text, o.guard, fp);
    return { ...base, written, already: true, guard: g, preview: masked(text, g) };
  }
  if (!o.confirm) {
    const g = guardReport(text, o.guard, fp);
    checkTarget(repo, rel);
    return { ...base, written: false, already: false, guard: g, preview: masked(text, g) };
  }
  guardCheck(HAND_STORE, text, o.guard, fp);
  checkTarget(repo, rel);
  // The entry's own bookkeeping edit is guarded over the whole file; check it here, before anything lands.
  guardCheck(storeName(entry.zone), entry.text, o.guard);
  const receipt: Receipt = { schema: 1, handoff: hid, vault: entry.vault.name, entry: entry.id, intent: o.intent, repo, file: rel, at, entry_hash: entryHash, copy_hash: sha256(text) };
  // writeGuarded runs the guard over the receipt before its first byte.
  writeReceipt(root, receipt, o.guard);
  try {
    writeCopy(repo, rel, text);
  } catch (e) {
    // No copy landed: the receipt goes too, so a refusal leaves nothing behind.
    removeReceipt(root, hid);
    throw e;
  }
  // entry_hash is a content hash, which this edit does not change: the receipt stays as written.
  recordHanded(o, hid);
  return { ...base, written: true, already: false, guard: { ok: true }, preview: text };
}

export type UndoCopy = "removed" | "changed" | "consumed" | "gone" | "left";

export interface UndoResult {
  readonly handoff: string;
  readonly vault: string;
  readonly entry: string;
  readonly repo: string;
  readonly file: string;
  /** What happened to the copy: removed, or left alone because it changed, was consumed, is gone, or is no longer where hand wrote it (`left`). */
  readonly copy: UndoCopy;
  /** Where the copy was left, when it was left (`changed`, `consumed` or `left`). */
  readonly left: string | null;
  /** False when the entry no longer exists in its vault. */
  readonly entry_updated: boolean;
}

/**
 * True while `target` is where hand wrote it: the recorded repository still is
 * its own real path, every folder from it down to agents/tmp/ is a real folder
 * (no symlink), and the copy's folder resolves to <repository>/agents/tmp.
 */
function inPlace(repo: string, target: string): boolean {
  try {
    if (!samePath(fs.realpathSync.native(repo), repo)) return false;
    let p = repo;
    for (const part of [null, "agents", "tmp"]) {
      if (part !== null) p = path.join(p, part);
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink() || !st.isDirectory()) return false;
    }
    return samePath(fs.realpathSync.native(path.dirname(target)), path.join(repo, "agents", "tmp"));
  } catch {
    return false;
  }
}

/**
 * `hand --undo <hid>`, the way out of a hand: drops the id from the entry's
 * `handed:` list, deletes the copy only while its bytes still hash to the
 * receipt's copy_hash, then removes the receipt (last, so a failure can be retried).
 */
export function undoHand(env: Env, hid: string, guard: GuardInput): UndoResult {
  checkHandoffId(hid);
  const root = openHome(env, false);
  const r = root === null ? null : readReceipt(root, hid);
  if (root === null || r === null) throw notFound(`no receipt ${hid} on this machine`);
  if (!COPY_FILE.test(r.file)) throw refused(`receipt ${hid} names ${JSON.stringify(r.file)}, which is no place hand writes; nothing removed`);
  let entryUpdated = true;
  try {
    checkId(r.entry);
    const e = loadEntry(findEntry(env, r.vault, r.entry));
    const ids = handedIds(e.parsed.fields.handed);
    if (ids.includes(hid)) {
      const rest = ids.filter((x) => x !== hid);
      // The owner runs hand --undo, as hand itself (D6).
      editEntry({ env, vault: r.vault, id: r.entry, change: rest.length ? { set: { handed: rest } } : { unset: ["handed"] }, owner: true, guard });
    }
  } catch (e) {
    if (!(e instanceof SpaceError) || e.exit !== EXIT.notFound) throw e;
    entryUpdated = false;
  }
  const target = path.join(r.repo, ...r.file.split("/"));
  const old = path.join(r.repo, "agents", "tmp.old", path.basename(r.file));
  let copy: UndoCopy;
  let left: string | null = null;
  if (exists(target) && !inPlace(r.repo, target)) {
    copy = "left";
    left = target;
  } else if (exists(target)) {
    const st = fs.lstatSync(target);
    if (st.isFile() && sha256(fs.readFileSync(target)) === r.copy_hash) {
      fs.rmSync(target);
      copy = "removed";
    } else {
      copy = "changed";
      left = target;
    }
  } else if (exists(old)) {
    copy = "consumed";
    left = old;
  } else copy = "gone";
  fs.rmSync(plainPath(root, ["handoffs", `${hid}.json`], true));
  return { handoff: hid, vault: r.vault, entry: r.entry, repo: r.repo, file: r.file, copy, left, entry_updated: entryUpdated };
}

export function handText(r: HandResult): string {
  const b = r.binding === null ? "none (private)" : Object.entries(r.binding).map(([k, v]) => `${k} ${String(v)}`).join(", ");
  const g = r.guard.ok
    ? "ok"
    : `${r.guard.findings.length} finding(s); the body is withheld below and --confirm refuses (exit 4)\n${r.guard.findings.map((x) => `    rule ${x.rule} (${x.kind}) at line ${x.line}, column ${x.column}`).join("\n")}`;
  const head = [
    `Hand entry ${r.entry} (vault ${r.vault}) to ${r.repo}`,
    `  file:    ${r.file}`,
    `  intent:  ${r.intent}`,
    `  handoff: ${r.handoff}`,
    `  binding: ${b}`,
    ...(r.taint !== null ? [`  taint: ${r.taint}  (text from someone's sessions, mail or chat)`] : []),
    `  guard:   ${g}`,
    "",
  ];
  const tail = r.already
    ? `Already handed (${r.handoff}); nothing written. Undo it with: agent-space hand --undo ${r.handoff}`
    : r.written
      ? `Written. Undo it with: agent-space hand --undo ${r.handoff}`
      : `Run the same command with --confirm --if-hash ${r.entry_hash} to write this.`;
  const preview = r.preview.endsWith("\n") ? r.preview : `${r.preview}\n`;
  return `${head.join("\n")}\n${preview}\n${tail}\n`;
}

export function undoText(u: UndoResult): string {
  const copy =
    u.copy === "removed"
      ? `copy ${u.file} removed`
      : u.copy === "gone"
        ? `copy ${u.file} was gone already`
        : u.copy === "changed"
          ? `copy left alone: it changed since the hand (${u.left})`
          : u.copy === "left"
            ? `copy left alone: ${u.left} is no longer where hand wrote it (a folder on the way is a symlink or was replaced)`
            : `copy left alone: it was consumed (${u.left})`;
  return `Undid ${u.handoff}: ${copy}; receipt removed; ${u.entry_updated ? `entry ${u.entry} no longer lists it` : `entry ${u.entry} no longer exists`}.\n`;
}
