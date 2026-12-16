/**
 * `agent-nexus clip …` — the clip store from the terminal and the shape the app reads
 * (docs/contracts/clips.md § CLI). Every command has --json; a refusal is
 * `{v:1, ok:false, reason, message}` and exits 2, a clip that is not there exits 1.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { clipsDir, openClips } from "../clips-host.js";
import { ClipsBusy, ClipsError, MAX_MARKS_BYTES, type Clip, type ClipSettings, type ClipStore } from "../clips/store.js";
import { readSettings } from "../clips/settings.js";
import { applyTransform, TRANSFORMS } from "../clips/transforms.js";
import { pasteText } from "../clips/terminal-text.js";
import { InputLeases, LeaseHeld, NotHolder, TypeFailed, type Holder } from "../host/lease.js";
import { TmuxHost } from "../host/tmux-host.js";
import { ROOT } from "../profiles.js";

const USAGE = `agent-nexus clip add [TEXT] [--stdin] [--file PATH] [--name N] [--from-app ID] [--marker M]... | list [--limit N] [--starred] [--collection NAME] | get <ID|ALIAS> [--out FILE [--force]] | search <QUERY> | star <ID> [--off] | rm <ID> | prune | purge --yes | on | off | settings [set <KEY> <VALUE>] | collection list|create|rename|delete|add|remove | alias list|set|rm | stack list|push|next|clear | marks get|set|clear <ID|ALIAS> [--stdin] | transforms | transform <ID|ALIAS> <TRANSFORM> [--sep S] | paste <ID|ALIAS> --into <SESSION> [--yes] | send <ID|ALIAS> <HOST> [--draft SESSION] [--yes] | receive [--json] | draft-receive [--json] | devices [list] | devices add|rm <HOST> | devices sync <HOST> [--yes] | devices show <HOST> [--limit N] | remote-list [--limit N] | sync [--json]`;

const VALUE_FLAGS = new Set(["file", "name", "from-app", "marker", "out", "limit", "collection", "into", "sep", "draft"]);

interface Args {
  pos: string[];
  flags: Map<string, string[]>;
  json: boolean;
}

function parse(argv: string[]): Args {
  const pos: string[] = [];
  const flags = new Map<string, string[]>();
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (!/^--[a-z][a-z-]*$/.test(a)) {
      pos.push(a);
      continue;
    }
    const key = a.slice(2);
    if (key === "json") json = true;
    else if (VALUE_FLAGS.has(key)) {
      const v = argv[i + 1];
      if (v === undefined) throw new UsageError(`--${key} needs a value`);
      flags.set(key, [...(flags.get(key) ?? []), v]);
      i++;
    } else flags.set(key, [...(flags.get(key) ?? []), "true"]);
  }
  return { pos, flags, json };
}

class UsageError extends Error {}

const flag = (a: Args, k: string): string | undefined => a.flags.get(k)?.at(-1);
const has = (a: Args, k: string): boolean => a.flags.has(k);

function emit(a: Args, body: Record<string, unknown>, human: string, code = 0): void {
  if (a.json) console.log(JSON.stringify(body));
  else if (code === 0) {
    if (human) console.log(human);
  } else console.error(`error: ${human}`);
  process.exitCode = code;
}

function fail(a: Args, reason: string, message: string, code = 2, extra: Record<string, unknown> = {}): void {
  emit(a, { v: 1, ok: false, reason, message, ...extra }, message, code);
}

const settingsFile = (): string => path.join(clipsDir(), "settings.json");

/**
 * The store for a command that does not create it: null while any part is missing (a purged
 * folder keeps clips.db but no settings.json), so a read never brings the store back.
 */
function reader(): ClipStore | null {
  try {
    return openClips({ create: false });
  } catch (err) {
    if (err instanceof ClipsError && err.reason === "off") return null;
    throw err;
  }
}

const oneLine = (c: Clip): string => {
  const what = c.kind === "text" ? (c.text ?? "").replace(/\s+/g, " ").slice(0, 60) : `${c.kind} ${c.name ?? ""}`.trim();
  return `${c.id}${c.starred ? "*" : " "} ${what}`;
};

function ref(store: ClipStore, r: string | undefined): Clip | undefined {
  if (!r) return undefined;
  return /^\d+$/.test(r) ? store.get(Number(r)) : store.resolveAlias(r);
}

function notFound(a: Args, what: string): void {
  fail(a, "not-found", `no clip ${what}`, 1);
}

const settingsBody = (s: ClipSettings) => ({ v: 1, on: s.on, retentionDays: s.retentionDays, ignoreApps: s.ignoreApps, limits: { textBytes: s.limits.textBytes, fileBytes: s.limits.fileBytes } });

function showSettings(a: Args, s: ClipSettings): void {
  emit(a, settingsBody(s), `clips: ${s.on ? "on" : "off"}\nretention: ${s.retentionDays} days\nignored apps: ${s.ignoreApps.length}\nlimits: text ${s.limits.textBytes} bytes, file ${s.limits.fileBytes} bytes`);
}

function parseSetting(key: string, value: string): Partial<ClipSettings> {
  const whole = (v: string): number => {
    if (!/^\d+$/.test(v)) throw new ClipsError("bad-setting", `${key} must be a whole number`);
    return Number(v);
  };
  switch (key) {
    case "on":
      if (!["true", "false", "on", "off"].includes(value)) throw new ClipsError("bad-setting", "on must be true or false");
      return { on: value === "true" || value === "on" };
    case "retentionDays":
      return { retentionDays: whole(value) };
    case "ignoreApps":
      return { ignoreApps: value.split(",").map((s) => s.trim()).filter(Boolean) };
    case "limits.textBytes":
      return { limits: { textBytes: whole(value) } as ClipSettings["limits"] };
    case "limits.fileBytes":
      return { limits: { fileBytes: whole(value) } as ClipSettings["limits"] };
    default:
      throw new ClipsError("bad-setting", `unknown setting ${JSON.stringify(key)}; keys: on, retentionDays, ignoreApps, limits.textBytes, limits.fileBytes`);
  }
}

const tooLarge = (what: string, cap: number): { reason: string; message: string } => ({ reason: "too-large", message: `${what} is over the ${cap}-byte limit; nothing was saved` });

/** Stops reading as soon as the cap is passed: a stream that never ends must not decide how long this runs. */
async function readStdin(cap: number): Promise<string | { reason: string; message: string }> {
  const parts: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const b = chunk as Buffer;
    total += b.length;
    if (total > cap) {
      process.stdin.destroy();
      return tooLarge("the text", cap);
    }
    parts.push(b);
  }
  return Buffer.concat(parts).toString("utf8");
}

/**
 * One line of stdin (the app writes one and cannot close the pipe), or all of it when no line break comes; stops
 * reading once the cap is passed.
 */
async function readStdinLine(cap: number): Promise<string | { reason: string; message: string }> {
  const parts: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const b = chunk as Buffer;
    const nl = b.indexOf(0x0a);
    const piece = nl >= 0 ? b.subarray(0, nl) : b;
    total += piece.length;
    // One byte of slack while reading: a CRLF line's `\r` is the line ending, not the marks, and may sit past the cap.
    if (total > cap + 1) {
      process.stdin.destroy();
      return tooLarge("the marks", cap);
    }
    parts.push(piece);
    if (nl >= 0) {
      process.stdin.destroy();
      break;
    }
  }
  let line = Buffer.concat(parts);
  if (line.length > 0 && line[line.length - 1] === 0x0d) line = line.subarray(0, line.length - 1);
  if (line.length > cap) return tooLarge("the marks", cap);
  return line.toString("utf8");
}

/** O_NONBLOCK so opening a FIFO cannot hang; the fd is checked, never the path, so nothing swaps in between. */
function readFileBounded(file: string, cap: number): Buffer | { reason: string; message: string } {
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
    return { reason: "bad-input", message: missing ? "the file given with --file was not found" : "the file given with --file could not be opened" };
  }
  try {
    if (!fs.fstatSync(fd).isFile()) return { reason: "bad-input", message: "the file given with --file is not a regular file" };
    const buf = Buffer.alloc(cap + 1);
    let n = 0;
    while (n < buf.length) {
      const r = fs.readSync(fd, buf, n, buf.length - n, null);
      if (r === 0) break;
      n += r;
    }
    return n > cap ? tooLarge("the file", cap) : buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

async function add(a: Args): Promise<void> {
  const text = a.pos[1];
  const file = flag(a, "file");
  const stdin = has(a, "stdin");
  if ([text !== undefined, file !== undefined, stdin].filter(Boolean).length !== 1) throw new UsageError("clip add takes exactly one of TEXT, --stdin or --file PATH");
  if (!readSettings(settingsFile()).on) return fail(a, "off", "clips are off; turn them on with `agent-nexus clip on`");
  const limits = readSettings(settingsFile()).limits;
  let body = text;
  let bytes: Buffer | undefined;
  if (stdin) {
    const r = await readStdin(limits.textBytes);
    if (typeof r !== "string") return fail(a, r.reason, r.message);
    body = r;
  }
  if (file !== undefined) {
    const r = readFileBounded(file, limits.fileBytes);
    if (!Buffer.isBuffer(r)) return fail(a, r.reason, r.message);
    bytes = r;
  }
  const meta = { ...(flag(a, "name") ? { name: flag(a, "name")! } : {}), ...(flag(a, "from-app") ? { sourceApp: flag(a, "from-app")! } : {}), ...(has(a, "marker") ? { markers: a.flags.get("marker")! } : {}) };
  let store: ReturnType<typeof openClips>;
  try {
    store = openClips({ create: false });
  } catch (err) {
    if (err instanceof ClipsError && err.reason === "off") return fail(a, "off", "clips are off; turn them on with `agent-nexus clip on`");
    throw err;
  }
  try {
    const r = bytes !== undefined ? store.add({ kind: "file", file: new Uint8Array(bytes), ...(meta.name ? {} : { name: path.basename(file!) }), ...meta }) : store.add({ kind: "text", text: body!, ...meta });
    if (!r.ok) return fail(a, r.reason, r.message, 2, r.categories ? { categories: r.categories } : {});
    emit(a, { v: 1, ok: true, clip: r.clip }, `Saved clip ${r.clip.id}.`);
  } finally {
    store.close();
  }
}

function listCmd(a: Args, store: ClipStore | null): void {
  let clips: Clip[] = [];
  if (store) {
    let collection: number | undefined;
    const cname = flag(a, "collection");
    if (cname !== undefined) {
      collection = store.listCollections().find((c) => c.name === cname)?.id;
      if (collection === undefined) return fail(a, "not-found", `no collection ${cname}`, 1);
    }
    const limit = flag(a, "limit") === undefined ? 50 : Number(flag(a, "limit"));
    if (!Number.isInteger(limit) || limit < 1) throw new UsageError("--limit is a whole number of 1 or more");
    clips = store.list({ limit, ...(has(a, "starred") ? { starred: true } : {}), ...(collection !== undefined ? { collection } : {}) });
  }
  emit(a, { v: 1, ok: true, clips }, clips.map(oneLine).join("\n"));
}

type Refusal = { reason: string; message: string };

/** The path --out really names (its parent's real path plus its name), and whether it is inside the clips folder. */
function resolveOut(out: string): { dest: string; inside: boolean } | Refusal {
  // Both separators on every platform: Windows collapses `..` lexically, and elsewhere `link/..` is the link target's parent.
  if (out.split(/[\\/]/).includes("..")) return { reason: "bad-path", message: `${out} contains a .. step; give the path without it` };
  // basename() drops a trailing separator, so `./file/` would otherwise write ./file.
  if (/[\\/]$/.test(out)) return { reason: "bad-path", message: `${out} ends with a path separator; give a file name` };
  const base = path.basename(out);
  if (base === "" || base === "." || base === "..") return { reason: "not-a-file", message: `${out} does not name a file` };
  let parentReal: string;
  try {
    parentReal = fs.realpathSync.native(path.dirname(out));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return { reason: "write-failed", message: `could not write ${out} (${code ?? "error"})` };
  }
  const dest = path.join(parentReal, base);
  const dir = clipsDir();
  let storeReal: string;
  try {
    storeReal = fs.realpathSync.native(dir);
  } catch {
    try {
      storeReal = path.join(fs.realpathSync.native(path.dirname(dir)), path.basename(dir));
    } catch {
      storeReal = path.resolve(dir);
    }
  }
  const rel = path.relative(storeReal, dest);
  const inside = rel === "" || !(rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
  return { dest, inside };
}


/**
 * Opens the --out destination for writing. The fd is checked, never the path, so
 * nothing swaps in between; O_NONBLOCK keeps a FIFO from hanging the open. Windows
 * has neither flag and keeps the lstat checks only.
 */
function openOut(out: string, force: boolean): number | Refusal {
  const O = fs.constants;
  const symlink: Refusal = { reason: "symlink", message: `${out} is a symbolic link; it is never written through` };
  const notFile: Refusal = { reason: "not-a-file", message: `${out} is not a regular file` };
  const where = resolveOut(out);
  if ("reason" in where) return where;
  const { dest } = where;
  const st = fs.lstatSync(dest, { throwIfNoEntry: false });
  if (st?.isSymbolicLink()) return symlink;
  if (where.inside) return { reason: "inside-store", message: `${out} is inside the clips folder; write it somewhere else` };
  if (st && !st.isFile()) return notFile;
  if (st && !force) return { reason: "exists", message: `${out} exists; pass --force to overwrite it` };
  const flags = O.O_WRONLY | (O.O_NOFOLLOW ?? 0) | (O.O_NONBLOCK ?? 0) | (force ? O.O_CREAT : O.O_CREAT | O.O_EXCL);
  let fd: number;
  try {
    fd = fs.openSync(dest, flags, 0o600);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return { reason: "exists", message: `${out} exists; pass --force to overwrite it` };
    if (code === "ELOOP") return symlink;
    if (code === "ENXIO") return notFile;
    return { reason: "write-failed", message: `could not write ${out} (${code ?? "error"})` };
  }
  const opened = fs.fstatSync(fd);
  if (!opened.isFile()) {
    fs.closeSync(fd);
    return notFile;
  }
  // A second name may sit inside the clips folder (clips.db): truncating through this one would empty the store.
  if (opened.nlink > 1) {
    fs.closeSync(fd);
    return { reason: "linked", message: `${out} has another name (a hard link); it is never written through` };
  }
  return fd;
}

function get(a: Args, store: ClipStore | null): void {
  const c = store ? ref(store, a.pos[1]) : undefined;
  if (!c || !store) return notFound(a, a.pos[1] ?? "");
  const out = flag(a, "out");
  if (out !== undefined) {
    const data = c.kind === "text" ? (c.text ?? "") : store.readBlob(c.sha!);
    const fd = openOut(out, has(a, "force"));
    if (typeof fd !== "number") return fail(a, fd.reason, fd.message);
    try {
      // Mode first, then truncate: an overwritten file must not show the new bytes under its old mode.
      fs.fchmodSync(fd, 0o600);
      fs.ftruncateSync(fd, 0);
      fs.writeFileSync(fd, data);
    } finally {
      fs.closeSync(fd);
    }
    return emit(a, { v: 1, ok: true, clip: c, out }, `Wrote ${out}.`);
  }
  if (a.json) return emit(a, { v: 1, ok: true, clip: c }, "");
  if (c.kind === "text") process.stdout.write(c.text ?? "");
  else fail(a, "not-text", `clip ${c.id} is a ${c.kind}; write it out with --out FILE`);
}

function transformCmd(a: Args, store: ClipStore | null): void {
  const c = store ? ref(store, a.pos[1]) : undefined;
  if (!c) return notFound(a, a.pos[1] ?? "");
  if (c.kind !== "text") return fail(a, "not-text", `clip ${c.id} is a ${c.kind}; only text clips transform`);
  const id = a.pos[2];
  if (!id) throw new UsageError("clip transform <ID|ALIAS> <TRANSFORM> [--sep S]");
  const sep = flag(a, "sep");
  const r = applyTransform(id, c.text ?? "", sep === undefined ? {} : { separator: sep });
  if (!r.ok) return fail(a, r.reason, r.reason === "unknown-transform" ? `unknown transform ${id}; see \`agent-nexus clip transforms\`` : `the clip does not fit ${id} (${r.reason})`);
  if (a.json) return emit(a, { v: 1, ok: true, transform: id, text: r.text }, "");
  process.stdout.write(r.text.endsWith("\n") ? r.text : `${r.text}\n`);
}

function resolveIds(a: Args, store: ClipStore, refs: string[]): number[] | undefined {
  const ids: number[] = [];
  for (const r of refs) {
    const c = ref(store, r);
    if (!c) return void notFound(a, r);
    ids.push(c.id);
  }
  return ids;
}

function collection(a: Args, store: ClipStore | null): void {
  const sub = a.pos[1];
  if (sub === "list") {
    const cols = store ? store.listCollections() : [];
    return emit(a, { v: 1, ok: true, collections: cols }, cols.map((c) => `${c.name} (${c.count})`).join("\n"));
  }
  const need = (n: number) => {
    if (a.pos.length < n) throw new UsageError("clip collection list | create NAME | rename OLD NEW | delete NAME | add NAME ID | remove NAME ID");
  };
  if (sub === "create") {
    need(3);
    const s = openClips();
    try {
      const id = s.createCollection(a.pos[2]!);
      return emit(a, { v: 1, ok: true, id }, `Created collection ${a.pos[2]}.`);
    } finally {
      s.close();
    }
  }
  if (!["rename", "delete", "add", "remove"].includes(sub ?? "")) throw new UsageError("unknown collection command");
  need(sub === "delete" ? 3 : 4);
  const named = store?.listCollections().find((c) => c.name === a.pos[2]);
  if (!store || !named) return fail(a, "not-found", `no collection ${a.pos[2]}`, 1);
  if (sub === "rename") {
    store.renameCollection(named.id, a.pos[3]!);
    return emit(a, { v: 1, ok: true }, `Renamed to ${a.pos[3]}.`);
  }
  if (sub === "delete") {
    store.deleteCollection(named.id);
    return emit(a, { v: 1, ok: true }, `Deleted collection ${named.name}.`);
  }
  const c = ref(store, a.pos[3]);
  if (!c) return notFound(a, a.pos[3]!);
  if (sub === "add") store.addToCollection(named.id, c.id);
  else if (!store.removeFromCollection(named.id, c.id)) return fail(a, "not-found", `clip ${c.id} is not in ${named.name}`, 1);
  emit(a, { v: 1, ok: true }, "Done.");
}

function alias(a: Args, store: ClipStore | null): void {
  const sub = a.pos[1];
  if (sub === "list") {
    const aliases = store ? store.listAliases() : [];
    return emit(a, { v: 1, ok: true, aliases }, aliases.map((x) => `${x.name} -> ${x.clipId}`).join("\n"));
  }
  if (sub === "set") {
    if (a.pos.length < 4) throw new UsageError("clip alias set NAME ID");
    if (/^\d+$/.test(a.pos[2]!)) return fail(a, "bad-name", "an alias cannot be all digits; clip refs made of digits are read as clip ids");
    const c = store ? ref(store, a.pos[3]) : undefined;
    if (!store || !c) return notFound(a, a.pos[3]!);
    store.setAlias(a.pos[2]!, c.id);
    return emit(a, { v: 1, ok: true, name: a.pos[2], clipId: c.id }, `${a.pos[2]} -> ${c.id}`);
  }
  if (sub === "rm") {
    if (a.pos.length < 3) throw new UsageError("clip alias rm NAME");
    if (!store?.removeAlias(a.pos[2]!)) return fail(a, "not-found", `no alias ${a.pos[2]}`, 1);
    return emit(a, { v: 1, ok: true }, "Removed.");
  }
  throw new UsageError("clip alias list | set NAME ID | rm NAME");
}

function stack(a: Args, store: ClipStore | null): void {
  const sub = a.pos[1];
  if (sub === "list") {
    const clips = store ? store.listStack() : [];
    return emit(a, { v: 1, ok: true, clips }, clips.map(oneLine).join("\n"));
  }
  if (sub === "push") {
    if (a.pos.length < 3) throw new UsageError("clip stack push ID...");
    const ids = store ? resolveIds(a, store, a.pos.slice(2)) : void notFound(a, a.pos[2]!);
    if (!ids || !store) return;
    store.pushStack(ids);
    return emit(a, { v: 1, ok: true, pushed: ids.length }, `Pushed ${ids.length}.`);
  }
  if (sub === "clear") {
    store?.clearStack();
    return emit(a, { v: 1, ok: true }, "Stack cleared.");
  }
  if (sub === "next") {
    const c = store?.nextStack();
    if (!store || !c) return fail(a, "empty", "the stack is empty", 1);
    const file = c.kind === "text" ? undefined : path.join(store.dir, "blobs", c.sha!);
    if (a.json) return emit(a, { v: 1, ok: true, clip: c, ...(file ? { path: file } : { text: c.text }) }, "");
    return void process.stdout.write(file ? `${file}\n` : (c.text ?? ""));
  }
  throw new UsageError("clip stack list | push ID... | next | clear");
}

/** `clip marks get|set|clear <ID|ALIAS>`: the image editor's marks kept with an image clip (clips contract § Marks). */
async function marks(a: Args): Promise<void> {
  const sub = a.pos[1];
  if (!["get", "set", "clear"].includes(sub ?? "") || !a.pos[2]) throw new UsageError("clip marks get|set|clear <ID|ALIAS> (set reads the marks as one JSON line from --stdin)");
  if (sub === "set" && !has(a, "stdin")) throw new UsageError("clip marks set <ID|ALIAS> --stdin");
  let doc: string | undefined;
  if (sub === "set") {
    const r = await readStdinLine(MAX_MARKS_BYTES);
    if (typeof r !== "string") return fail(a, r.reason, r.message);
    doc = r;
  }
  const store = reader();
  try {
    const c = store ? ref(store, a.pos[2]) : undefined;
    if (!store || !c) return notFound(a, a.pos[2]);
    if (sub === "get") {
      const kept = store.getMarks(c.id);
      return emit(a, { v: 1, ok: true, id: c.id, marks: kept === null ? null : JSON.parse(kept) }, kept ?? `clip ${c.id} has no marks`);
    }
    if (sub === "clear") {
      const cleared = store.clearMarks(c.id);
      return emit(a, { v: 1, ok: true, id: c.id, cleared }, cleared ? `Cleared the marks of clip ${c.id}.` : `Clip ${c.id} had no marks.`);
    }
    const r = store.setMarks(c.id, doc!);
    if (!r.ok) return fail(a, r.reason, r.message, 2, r.categories ? { categories: r.categories } : {});
    emit(a, { v: 1, ok: true, id: c.id, bytes: r.bytes }, `Saved the marks of clip ${c.id}.`);
  } finally {
    store?.close();
  }
}

async function paste(a: Args, store: ClipStore | null): Promise<void> {
  const into = flag(a, "into");
  if (!a.pos[1] || !into) throw new UsageError("clip paste <ID|ALIAS> --into <SESSION> [--yes]");
  const c = store ? ref(store, a.pos[1]) : undefined;
  if (!store || !c) return notFound(a, a.pos[1]);
  // A text clip the guard refuses now answers `secret` on every route, before the destination is looked up.
  // Checked as the terminal would get it: a control character inside a token is stripped on the way.
  if (c.kind === "text") {
    const out = store.checkOutgoing(pasteText(c.text ?? ""));
    if (!out.ok) {
      const why = out.categories.length ? `looks like it holds a credential (${out.categories.join(", ")})` : "could not be checked for credentials";
      return fail(a, "secret", `clip ${c.id} ${why}; nothing was sent`, 2, { categories: out.categories });
    }
  }
  const { refToKey } = await import("./session-ref.js");
  const key = (await refToKey(into, () => true, {}, { window: true })) ?? into;
  // A chat open in the window owns the session's input (its bridge holds the lease): the clip goes into its composer.
  const { holdsChat } = await import("../vendor/agent-core/index.js");
  const lease = new InputLeases(ROOT).read(key);
  if (lease && holdsChat(lease, new InputLeases(ROOT).stale(lease))) return intoChat(a, store, c, key);
  // The route first: only once the session is a hosted terminal does the clip's kind matter.
  const notHosted = async () => {
    // A bridge's lease left behind, or a chat session the window does not have open: open it there first.
    if (lease?.holder.id.startsWith("bridge:") || (await knownChat(key))) return fail(a, "no-bridge", `${key} is not open in a chat in the window; open the chat in the window first`);
    return fail(a, "not-hosted", `${key} is neither hosted by Agent Nexus nor open in its chat window; open the chat in the window first`);
  };
  if (!TmuxHost.available()) return notHosted();
  const host = new TmuxHost(ROOT);
  let hosted = false;
  try {
    hosted = !!host.windowOf(key);
  } catch {
    hosted = false;
  }
  if (!hosted) return notHosted();
  // Parked for the chat view: the window shows a notice, not the program; only the chat may take the clip.
  if (host.list().find((r) => r.key === key)?.parked) return fail(a, "no-bridge", `${key} is open in a chat in the window, but its chat is not answering; open the chat in the window again`);
  if (c.kind !== "text") return fail(a, "not-text", `clip ${c.id} is a ${c.kind}; only text clips paste into a terminal`);
  const leases = new InputLeases(ROOT);
  const holder: Holder = { id: `cli-${process.pid}`, pid: process.pid, kind: "cli" };
  try {
    leases.acquire(key, holder);
  } catch (err) {
    if (err instanceof LeaseHeld) return fail(a, "lease-held", `${key} is being typed into by ${err.lease.holder.kind}; wait, or hand the input over there`);
    throw err;
  }
  try {
    leases.paste(host, key, holder, c.text ?? "");
  } catch (err) {
    if (err instanceof NotHolder) return fail(a, "not-holder", (err as Error).message);
    if (err instanceof TypeFailed) return fail(a, "paste-failed", (err as Error).message);
    throw err;
  } finally {
    leases.release(key, holder);
  }
  store.markUsed(c.id);
  emit(a, { v: 1, ok: true, clip: c.id, into: key }, `Pasted clip ${c.id} into ${key}; press Enter there to send it.`);
}

/** A Claude or Codex session the library knows: a chat the window could open. Never throws. */
async function knownChat(key: string): Promise<boolean> {
  try {
    const { resolveSession } = await import("./library.js");
    return !!resolveSession(key);
  } catch {
    return false;
  }
}

/** How long `paste` waits for the chat's bridge (it reads its inbox every 300 ms). */
const DRAFT_WAIT_MS = 5_000;

/**
 * Into a chat (clips C7, step 4.1): the clip goes into the composer of the chat open in the window,
 * through its bridge inbox, and is never sent; the person reviews it and presses Send. Text has its
 * control characters stripped; an image clip goes as its stored blob path, which the window reads
 * into an inline image (the agent never gets a path into the clips folder). Any other file clip is
 * refused: putting it in would mean copying its bytes out of the store.
 */
async function intoChat(a: Args, store: ClipStore, c: Clip, key: string): Promise<void> {
  const inbox = await import("../bridge/inbox.js");
  let text = "";
  const attachments: { sha256: string; name: string }[] = [];
  if (c.kind === "text") {
    const { cleanForTerminal } = await import("../clips/terminal-text.js");
    text = cleanForTerminal(c.text ?? "");
    if (!text.trim()) return fail(a, "empty", `clip ${c.id} has nothing to put in the message`);
    if (text.length > inbox.MESSAGE_MAX) return fail(a, "too-large", `clip ${c.id} is longer than a chat message takes (${inbox.MESSAGE_MAX} characters); copy it instead`);
    const out = store.checkOutgoing(text);
    if (!out.ok) {
      const why = out.categories.length ? `looks like it holds a credential (${out.categories.join(", ")})` : "could not be checked for credentials";
      return fail(a, "secret", `clip ${c.id} ${why}; nothing was put in`, 2, { categories: out.categories });
    }
  } else {
    const { sniffImage } = await import("../bridge/attachments.js");
    let bytes: Uint8Array;
    try {
      bytes = store.readBlob(c.sha ?? "");
    } catch (err) {
      if (err instanceof ClipsError) return fail(a, err.reason, err.message);
      throw err;
    }
    if (!sniffImage(bytes)) return fail(a, "not-image", `clip ${c.id} is a file that is not an image; only text and image clips go into a chat (copy it instead)`);
    // Text in pictures (C4, step 7.5): a credential read in it never goes in; a picture nothing could read asks.
    const pic = store.pictureCheck(c, bytes);
    if (pic.picture && pic.state === "secret") return fail(a, "secret", pic.message.replace("Nothing was saved", "Nothing was put in"), 2, { categories: pic.categories });
    if (pic.picture && pic.state === "unchecked" && !has(a, "yes")) {
      const { uncheckedMessage } = await import("../clips/guard.js");
      return fail(a, "unchecked-image", uncheckedMessage(`clip ${c.id}`, `agent-nexus clip paste ${c.id} --into ${key} --yes`));
    }
    // The digest, never a path: the bridge builds and checks the blob's path itself.
    attachments.push({ sha256: c.sha!, name: c.name || `clip ${c.id}` });
  }
  let nonce: string;
  try {
    nonce = inbox.submitDraft(ROOT, key, { text, attachments, source: "cli" });
  } catch (err) {
    const { StoreRefused } = await import("../store-guard.js");
    if (err instanceof StoreRefused) return fail(a, "secret", (err as Error).message);
    return fail(a, "bad-input", (err as Error).message);
  }
  const ack = (await inbox.waitAck(ROOT, key, nonce, DRAFT_WAIT_MS)) ?? (await inbox.takeBack(ROOT, key, nonce));
  inbox.dropAck(ROOT, key, nonce);
  if (ack === "withdrawn") return fail(a, "not-applied", `the chat of ${key} did not take the clip in time; nothing was put in`);
  if (ack === null) return fail(a, "not-applied", `the chat of ${key} took the clip but did not acknowledge it; look at its message box`);
  if (ack.status !== "applied") return fail(a, "not-applied", `the chat of ${key} did not take the clip: ${ack.reason}`);
  store.markUsed(c.id);
  // `applied` means the bridge handed it to the window, not that the window showed it.
  emit(a, { v: 1, ok: true, clip: c.id, into: key, via: "chat" }, `Handed clip ${c.id} to the chat of ${key} in the window, not sent; review it in its message box and press Send.`);
}

async function run(a: Args): Promise<void> {
  const sub = a.pos[0];
  switch (sub) {
    case "add":
      return add(a);
    case "on": {
      const s = openClips();
      try {
        return showSettings(a, s.settings.set({ on: true }));
      } finally {
        s.close();
      }
    }
    case "off": {
      const s = reader();
      if (!s) return showSettings(a, readSettings(settingsFile()));
      try {
        return showSettings(a, s.settings.set({ on: false }));
      } finally {
        s.close();
      }
    }
    case "settings": {
      if (a.pos[1] === undefined) return showSettings(a, readSettings(settingsFile()));
      if (a.pos[1] !== "set" || a.pos.length < 4) throw new UsageError("clip settings [set <KEY> <VALUE>]");
      const s = openClips();
      try {
        return showSettings(a, s.settings.set(parseSetting(a.pos[2]!, a.pos[3]!)));
      } catch (err) {
        if (err instanceof ClipsError) {
          emit(a, { v: 1, ok: false, error: err.message }, err.message, 2);
          return;
        }
        throw err;
      } finally {
        s.close();
      }
    }
    case "marks":
      return marks(a);
    case "send":
    case "receive": {
      const remote = await import("./clip-remote.js");
      const draft = flag(a, "draft");
      const r = sub === "send" ? await remote.clipSend(a.pos.slice(1), reader, ref, { confirmUnchecked: has(a, "yes"), ...(draft !== undefined ? { draft } : {}) }) : await remote.clipReceive(reader);
      return emit(a, r.body, r.human, r.code);
    }
    case "draft-receive": {
      const { clipDraftReceive } = await import("./clip-draft.js");
      const { liveRemote } = await import("../remote.js");
      const r = await clipDraftReceive(reader, liveRemote(), ROOT);
      return emit(a, r.body, r.human, r.code);
    }
    case "devices":
    case "remote-list":
    case "sync": {
      const devices = await import("./clip-devices.js");
      const r = sub === "devices" ? await devices.clipDevices(a.pos.slice(1), flag(a, "limit"), reader, { confirmUnchecked: has(a, "yes") }) : sub === "remote-list" ? devices.clipRemoteList(flag(a, "limit"), reader) : await devices.clipSync(reader);
      return emit(a, r.body, r.human, r.code);
    }
    case "transforms":
      return emit(a, { v: 1, ok: true, transforms: TRANSFORMS }, TRANSFORMS.map((t) => `${t.id.padEnd(14)} ${t.label}`).join("\n"));
    case "purge": {
      if (!has(a, "yes")) return fail(a, "confirm", "this removes every clip, collection, alias and setting; run `agent-nexus clip purge --yes` to do it");
      if (fs.existsSync(clipsDir())) {
        const s = openClips();
        try {
          s.purge();
        } catch (err) {
          s.close();
          throw err;
        }
      }
      return emit(a, { v: 1, ok: true }, "All clips, blobs and settings removed; an empty database file stays until `agent-nexus uninstall --force`.");
    }
    case "prune": {
      const s = reader();
      try {
        const removed = s ? s.prune() : 0;
        return emit(a, { v: 1, ok: true, removed }, `Removed ${removed} old clip${removed === 1 ? "" : "s"}.`);
      } finally {
        s?.close();
      }
    }
    case "list": case "get": case "search": case "star": case "rm": case "collection": case "alias": case "stack": case "transform": case "paste": {
      const s = reader();
      try {
        if (sub === "list") return listCmd(a, s);
        if (sub === "get") return get(a, s);
        if (sub === "transform") return transformCmd(a, s);
        if (sub === "collection") return collection(a, s);
        if (sub === "alias") return alias(a, s);
        if (sub === "stack") return stack(a, s);
        if (sub === "paste") return await paste(a, s);
        if (sub === "search") {
          if (!a.pos[1]) throw new UsageError("clip search <QUERY>");
          const r = s ? s.search(a.pos.slice(1).join(" ")) : { mode: "like" as const, clips: [] };
          return emit(a, { v: 1, ok: true, mode: r.mode, clips: r.clips }, r.clips.map(oneLine).join("\n"));
        }
        const c = s ? ref(s, a.pos[1]) : undefined;
        if (!s || !c) return notFound(a, a.pos[1] ?? "");
        if (sub === "star") {
          s.star(c.id, !has(a, "off"));
          return emit(a, { v: 1, ok: true, id: c.id, starred: !has(a, "off") }, has(a, "off") ? `Unstarred ${c.id}.` : `Starred ${c.id}.`);
        }
        s.remove(c.id);
        return emit(a, { v: 1, ok: true, id: c.id }, `Removed clip ${c.id}.`);
      } finally {
        s?.close();
      }
    }
    default:
      throw new UsageError(USAGE);
  }
}

export async function cmdClip(argv: string[]): Promise<void> {
  let a: Args = { pos: [], flags: new Map(), json: argv.includes("--json") };
  try {
    a = parse(argv);
    await run(a);
  } catch (err) {
    if (err instanceof UsageError) {
      const m = err.message;
      console.error(m.startsWith("agent-nexus") ? `usage: ${m}` : m.startsWith("clip ") ? `usage: agent-nexus ${m}` : `error: ${m}`);
      process.exitCode = 2;
      return;
    }
    if (err instanceof ClipsBusy) return fail(a, "busy", err.message);
    if (err instanceof ClipsError) return fail(a, err.reason, err.message, err.reason === "not-found" ? 1 : 2);
    throw err;
  }
}
