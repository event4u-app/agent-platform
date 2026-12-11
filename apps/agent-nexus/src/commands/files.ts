/**
 * `agent-nexus files list|stat|read|search|usages|move-plan|move-apply|settings|checks|new-file|new-folder|duplicate|rename|move|delete|undo|recover|journal`
 * — the file service of the project tree (road-to-a-project-tree-that-keeps-its-references
 * 1.1, 1.4, 2.1–2.3, 3.1, 3.2, 4.1–4.4). Contract: docs/contracts/files.md.
 *
 * Roots are passed in (`--root`, an absolute checkout or folder path); nothing here
 * discovers a project, except `usages --members`, which adds the stored project's members. `files <session> [--query]` (the chat's @-file picker) stays
 * in ./bridge.ts.
 */

import { die, ROOT } from "../profiles.js";
import { Journal } from "../files/journal.js";
import { duplicate, move, newFile, newFolder, type OpsDeps, recover, rename, trash, undo } from "../files/ops.js";
import * as fs from "node:fs";
import * as path from "node:path";

import { openSettingsFile, plan, readOpenSettings, realEnv, TARGET_IDS, type TargetId } from "../open-in.js";
import { FileRefused, openRoot, resolveIn } from "../files/paths.js";
import { list, read, stat } from "../files/read.js";
import { movePlan } from "../files/move-plan.js";
import { moveApply } from "../files/move-apply.js";
import { fileSettingsFile, GATE_TABLE, readFileSettings, setApply } from "../files/apply-gate.js";
import { checksFile } from "../files/checks.js";
import { cmdFileChecks } from "./files-checks.js";
import { usages } from "../files/refs.js";
import type { Ref } from "../files/refs-types.js";
import { search, type SearchMode } from "../files/search.js";
import { loadProjects } from "../projects.js";
import { resolveFolder } from "../project-resolve.js";
import { systemTrash } from "../files/trash.js";

export const FILE_ACTIONS = new Set(["list", "stat", "read", "search", "usages", "move-plan", "move-apply", "settings", "checks", "new-file", "new-folder", "duplicate", "rename", "move", "delete", "undo", "recover", "journal", "open"]);

const VALUE = new Set(["root", "path", "to", "to-root", "name", "query", "mode", "limit", "max-bytes", "deadline-ms", "entry", "with", "binding", "select", "unselect"]);
const REPEATABLE = new Set(["root", "path", "select", "unselect"]);
const BOOL = new Set(["json", "git", "include-ignored", "case", "anyway", "dry-run", "members", "check"]);

export interface FileArgs {
  action: string;
  sub: string[];
  values: Record<string, string[]>;
  bools: Set<string>;
}

/** `files <action> …` after the word `files`. Values may start with `-`; a repeated `--root`/`--path` adds one. Pure. */
export function parseFileArgs(argv: readonly string[]): FileArgs {
  const [action, ...rest] = argv;
  const out: FileArgs = { action: action ?? "", sub: [], values: {}, bools: new Set() };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (VALUE.has(k)) {
        if (i + 1 >= rest.length) throw new Error(`--${k} needs a value`);
        const v = rest[++i];
        if (!REPEATABLE.has(k) && out.values[k]) throw new Error(`--${k} is given once`);
        (out.values[k] ??= []).push(v);
      } else if (BOOL.has(k)) out.bools.add(k);
      else throw new Error(`unknown option --${k}`);
    } else out.sub.push(a);
  }
  return out;
}

const USAGE = `usage:
  agent-nexus files list --root DIR [--path P] [--limit N] [--git] [--json]
  agent-nexus files stat --root DIR --path P [--json]
  agent-nexus files read --root DIR --path P [--max-bytes N] [--json]
  agent-nexus files search --root DIR [--root DIR…] --query Q [--mode name|text|regex] [--path P] [--include-ignored] [--case] [--limit N] [--deadline-ms N] [--json]
  agent-nexus files usages --root DIR --path P [--root DIR…] [--members] [--limit N] [--deadline-ms N] [--json]
  agent-nexus files move-plan --root DIR [--root DIR…] [--members] [--to-root DIR] FROM TO [--binding TOKEN] [--limit N] [--deadline-ms N] [--json]
  agent-nexus files move-apply --root DIR [--root DIR…] [--members] [--to-root DIR] FROM TO --binding TOKEN [--select N…] [--unselect N…] [--check] [--limit N] [--deadline-ms N] [--anyway] [--json]
  agent-nexus files settings [--json] | files settings set apply-typescript|apply-php on|off [--json]
  agent-nexus files checks [approve|revoke|run] [--root DIR…] [--command TEXT] [--json]
  agent-nexus files new-file|new-folder --root DIR --path P [--anyway] [--json]
  agent-nexus files duplicate --root DIR --path P [--to P2] [--anyway] [--json]
  agent-nexus files rename --root DIR --path P --name NAME [--anyway] [--json]
  agent-nexus files move --root DIR --path P [--path P…] [--to-root DIR] --to FOLDER [--anyway] [--json]
  agent-nexus files delete --root DIR --path P [--path P…] [--anyway] [--json]
  agent-nexus files undo [--entry ID] [--anyway] [--json]
  agent-nexus files recover [--anyway] [--json]
  agent-nexus files journal [drop ID | clear] [--json]
  agent-nexus files open --root DIR [--path P] --with vscode|cursor|phpstorm|idea|finder|terminal [--dry-run] [--json]`;

function num(v: string | undefined, name: string): number | undefined {
  if (v === undefined) return undefined;
  if (!/^[0-9]{1,9}$/.test(v)) throw new Error(`--${name} is a whole number`);
  return Number(v);
}

/** The members of the stored project(s) `root` belongs to, opened; one that cannot be opened is reported, never fatal. */
function membersOf(root: string): { roots: string[]; unreadable: { root: string; reason: string }[] } {
  const r = resolveFolder(root, loadProjects());
  const projects = r.kind === "stored" ? [r.project] : r.kind === "ambiguous" ? r.projects.map((x) => x.project) : [];
  const out: { roots: string[]; unreadable: { root: string; reason: string }[] } = { roots: [], unreadable: [] };
  for (const p of projects) {
    for (const m of p.members) {
      try {
        const real = openRoot(m.path);
        if (!out.roots.includes(real)) out.roots.push(real);
      } catch (e) {
        if (!out.unreadable.some((u) => u.root === m.path)) out.unreadable.push({ root: m.path, reason: (e as Error).message });
      }
    }
  }
  return out;
}

const USAGES_VALUES = new Set(["root", "path", "limit", "deadline-ms"]);
const USAGES_BOOLS = new Set(["json", "members"]);

const MOVE_PLAN_VALUES = new Set(["root", "to-root", "binding", "limit", "deadline-ms"]);
const MOVE_APPLY_VALUES = new Set([...MOVE_PLAN_VALUES, "select", "unselect"]);
const MOVE_APPLY_BOOLS = new Set(["json", "members", "anyway", "check"]);
const SETTING_KEYS: Record<string, "typescript" | "php"> = { "apply-typescript": "typescript", "apply-php": "php" };

const CLASS_WORD: Record<Ref["class"], string> = { exact: "exact", persisted: "stored in data", loose: "loose", unresolved: "unresolved" };

/** The live sessions in the checkout at `root` (R5): the same list a start names (src/commands/diff.ts sharedCheckout). */
async function liveWriters(): Promise<(root: string) => string[]> {
  const [{ sessionsWithGit }, { sharedCheckout }] = await Promise.all([import("./pr.js"), import("./diff.js")]);
  let rows: { key: string; toplevel: string | null; live: boolean }[] | null = null;
  return (root) => {
    rows ??= sessionsWithGit(20).map((x) => ({ key: x.key, toplevel: x.git?.toplevel ?? null, live: x.row.live }));
    return sharedCheckout(root, rows);
  };
}

export async function deps(): Promise<OpsDeps> {
  // Test seam (tests/files-cli.test.ts): a real SIGKILL at one named write point, to prove recovery against a dead process.
  const killAt = process.env.AGENT_NEXUS_FILES_KILL_AT;
  return { journal: Journal.at(ROOT), trash: systemTrash(), writers: await liveWriters(), ...(killAt ? { at: (p: string) => void (p === killAt && process.kill(process.pid, "SIGKILL")) } : {}) };
}

export async function cmdFileService(argv: readonly string[]): Promise<void> {
  // `files checks …` has its own options (--command): ./files-checks.ts parses them.
  if (argv[0] === "checks") return cmdFileChecks(argv.slice(1), false);
  let a: FileArgs;
  try {
    a = parseFileArgs(argv);
  } catch (e) {
    die(`${(e as Error).message}\n${USAGE}`);
  }
  // `--select --json` hands "--json" to --select as its value: it is refused, and still answered as JSON.
  const json = a.bools.has("json") || [...(a.values.select ?? []), ...(a.values.unselect ?? [])].includes("--json");
  const one = (k: string) => a.values[k]?.[0];
  const need = (k: string) => one(k) ?? die(`--${k} is needed\n${USAGE}`);
  const say = (o: object, text: string) => console.log(json ? JSON.stringify(o) : text);
  try {
    const roots = () => (a.values.root ?? die(`--root is needed\n${USAGE}`)).map(openRoot);
    const root = () => roots()[0];
    const anyway = a.bools.has("anyway");
    switch (a.action) {
      case "list": {
        const r = list(root(), one("path") ?? "", { limit: num(one("limit"), "limit"), git: a.bools.has("git") });
        return say(r, [...r.entries.map((e) => `${e.kind === "dir" ? `${e.name}/` : e.name}${e.link ? (e.link.inside ? ` -> ${e.link.target}` : " -> (outside)") : ""}`), ...(r.truncated ? [`${r.truncated} more not listed.`] : [])].join("\n"));
      }
      case "stat": {
        const r = stat(root(), need("path"));
        return say(r, `${r.kind} ${r.path} ${r.size} bytes`);
      }
      case "read": {
        const r = read(root(), need("path"), { maxBytes: num(one("max-bytes"), "max-bytes") });
        if (json) return say(r, "");
        if (r.secret) return void console.log(`${r.path} holds credentials; its content is not shown.`);
        if (r.binary) return void console.log(`${r.path} is binary (${r.size} bytes).`);
        process.stdout.write(r.content ?? "");
        if (r.truncated) console.error(`\n(${r.size - Buffer.byteLength(r.content ?? "")} more bytes not shown)`);
        return;
      }
      case "search": {
        const mode = (one("mode") ?? "text") as SearchMode;
        if (!["name", "text", "regex"].includes(mode)) die("--mode is name, text or regex");
        const r = search(roots(), need("query"), { mode, path: one("path"), includeIgnored: a.bools.has("include-ignored"), caseSensitive: a.bools.has("case"), limit: num(one("limit"), "limit"), deadlineMs: num(one("deadline-ms"), "deadline-ms") });
        const lines = r.hits.map((h) => (h.line ? `${h.root}/${h.path}:${h.line}: ${h.preview}` : `${h.root}/${h.path}`));
        if (r.truncated) lines.push(`${r.truncated}${r.complete ? "" : "+"} more not shown.`);
        if (r.timedOut) lines.push("Stopped at the deadline; not every file was searched.");
        return say(r, lines.join("\n"));
      }
      case "usages": {
        // Only what usages reads: a second --path, a stray word or another action's option is a usage error, never silently ignored.
        const stray = [
          ...a.sub.map((x) => `"${x}"`),
          ...Object.keys(a.values).filter((k) => !USAGES_VALUES.has(k)).map((k) => `--${k}`),
          ...[...a.bools].filter((k) => !USAGES_BOOLS.has(k)).map((k) => `--${k}`),
          ...((a.values.path?.length ?? 0) > 1 ? ["a second --path"] : []),
        ];
        if (stray.length) die(`files usages does not take ${stray.join(", ")}\n${USAGE}`);
        const given = roots();
        const m = a.bools.has("members") ? membersOf(given[0]) : { roots: [], unreadable: [] };
        const all = [...given, ...m.roots.filter((x) => !given.includes(x))];
        const r = usages(all, need("path"), { limit: num(one("limit"), "limit"), deadlineMs: num(one("deadline-ms"), "deadline-ms"), unreadable: m.unreadable });
        const where = (x: Ref) => `${x.root}/${x.path}${x.line ? `:${x.line}` : ""}`;
        const lines = [
          `Usages of ${r.target.path}${r.target.fqcns.length ? ` (${r.target.fqcns.join(", ")})` : ""}: a search of the text and the manifests, no model.`,
          ...r.refs.map((x) => `${CLASS_WORD[x.class]}  ${where(x)}${x.preview !== undefined ? `  ${x.preview}` : ""}${x.via ? `  (through ${x.via})` : ""}`),
          ...r.unresolved.map((x) => `unresolved  ${x.path ? where(x) : x.root || "-"}  ${x.reason ?? x.kind}`),
          `${r.counts.exact} exact, ${r.counts.persisted} stored in data, ${r.counts.loose} loose${r.truncated ? `; ${r.truncated} more not shown` : ""}.`,
          `${r.counts.unresolved} unresolved${r.complete ? "" : "; not every file was looked at"}.`,
        ];
        return say(r, lines.join("\n"));
      }
      case "move-plan": {
        // A preview only (4.1): nothing is written; apply is closed until R9's gate exists.
        const stray = [
          ...Object.keys(a.values).filter((k) => !MOVE_PLAN_VALUES.has(k)).map((k) => `--${k}`),
          ...[...a.bools].filter((k) => !USAGES_BOOLS.has(k)).map((k) => `--${k}`),
          ...(a.sub.length > 2 ? a.sub.slice(2).map((x) => `"${x}"`) : []),
        ];
        if (stray.length) die(`files move-plan does not take ${stray.join(", ")}\n${USAGE}`);
        if (a.sub.length !== 2) die(`files move-plan needs FROM and TO\n${USAGE}`);
        const given = roots();
        const toRoot = one("to-root") ? openRoot(one("to-root")!) : given[0];
        const m = a.bools.has("members") ? membersOf(given[0]) : { roots: [], unreadable: [] };
        const all = [...given, ...m.roots.filter((x) => !given.includes(x))];
        const r = movePlan(all, a.sub[0], a.sub[1], { toRoot, binding: one("binding"), limit: num(one("limit"), "limit"), deadlineMs: num(one("deadline-ms"), "deadline-ms"), unreadable: m.unreadable, settings: readFileSettings(fileSettingsFile(ROOT)) });
        const mark = (e: { class: string; selected: boolean; locked: boolean }) => (e.locked ? "[locked]" : e.selected ? "[x]" : "[ ]");
        const lines = [
          `Move ${r.from.path} to ${r.to.root === r.from.root ? "" : `${r.to.root}/`}${r.to.path}: a preview from the text and the manifests, no model.`,
          ...r.fqcns.map((f) => `class ${f.from} -> ${f.to ?? `(unresolved: ${f.reason})`}`),
          ...r.groups.flatMap((g) => [
            `${g.root}${g.head ? ` @ ${g.head.slice(0, 12)}` : " (no git)"}`,
            ...g.edits.map((e) => `  ${mark(e)} ${CLASS_WORD[e.class]}  ${e.path}:${e.line}  ${e.insert ? `+ ${JSON.stringify(e.after)}` : `${e.before} -> ${e.after ?? "(not edited)"}`}`),
          ]),
          ...r.unresolved.map((x) => `unresolved  ${x.path ? `${x.root}/${x.path}${x.line ? `:${x.line}` : ""}` : x.root || "-"}  ${x.reason ?? x.kind}`),
          `${r.counts.exact} exact, ${r.counts.persisted} stored in data, ${r.counts.loose} loose, ${r.counts.unresolved} unresolved${r.complete ? "" : "; partial: not every file was looked at or the limit left refs out"}.`,
          `Binding: ${r.binding.token}`,
          `Nothing was changed; apply is ${r.gate.apply ? "open" : "closed"}: ${r.gate.reason}.`,
        ];
        return say(r, lines.join("\n"));
      }
      case "move-apply": {
        const stray = [
          ...Object.keys(a.values).filter((k) => !MOVE_APPLY_VALUES.has(k)).map((k) => `--${k}`),
          ...[...a.bools].filter((k) => !MOVE_APPLY_BOOLS.has(k)).map((k) => `--${k}`),
          ...(a.sub.length > 2 ? a.sub.slice(2).map((x) => `"${x}"`) : []),
        ];
        if (stray.length) die(`files move-apply does not take ${stray.join(", ")}\n${USAGE}`);
        if (a.sub.length !== 2) die(`files move-apply needs FROM and TO\n${USAGE}`);
        const ids = (k: string) =>
          (a.values[k] ?? []).map((v) => {
            if (!/^[0-9]{1,9}$/.test(v)) throw new FileRefused("bad-select", `--${k} takes an edit id from the preview (a whole number), not ${JSON.stringify(v)}`);
            return Number(v);
          });
        const select = ids("select");
        const unselect = ids("unselect");
        const given = roots();
        const toRoot = one("to-root") ? openRoot(one("to-root")!) : given[0];
        const m = a.bools.has("members") ? membersOf(given[0]) : { roots: [], unreadable: [] };
        const all = [...given, ...m.roots.filter((x) => !given.includes(x))];
        const r = moveApply(await deps(), all, a.sub[0], a.sub[1], {
          toRoot,
          binding: need("binding"),
          select,
          unselect,
          settings: readFileSettings(fileSettingsFile(ROOT)),
          editableRoots: [...given, toRoot],
          anyway,
          limit: num(one("limit"), "limit"),
          deadlineMs: num(one("deadline-ms"), "deadline-ms"),
          ...(a.bools.has("check") ? { checks: { file: checksFile(ROOT) } } : {}),
        });
        const lines = [
          `Moved ${r.moved.path} to ${r.moved.toRoot === r.moved.root ? "" : `${r.moved.toRoot}/`}${r.moved.to} with ${r.applied.length} edit${r.applied.length === 1 ? "" : "s"}.`,
          ...r.notApplied.map((x) => `not applied  ${x.root}/${x.path}  ${x.reason}`),
          ...r.unresolved.map((x) => `unresolved  ${x.path ? `${x.root}/${x.path}${x.line ? `:${x.line}` : ""}` : x.root || "-"}  ${x.reason ?? x.kind}`),
          r.builtinCheck.ok ? "Built-in check: every applied import resolves to its file." : `Built-in check failed:\n${r.builtinCheck.failures.map((f) => `  ${f.root}/${f.path}:${f.line}  ${f.specifier}  ${f.reason}`).join("\n")}`,
          ...(r.checks ?? []).map((c) => `check ${c.outcome}  ${c.root}  ${c.command}`),
          ...(r.checksError ? [`The move is applied, but ${r.checksError}`] : []),
          `Undo: agent-nexus files undo --entry ${r.entry}`,
        ];
        return say(r, lines.join("\n"));
      }
      case "settings": {
        const stray = [...Object.keys(a.values).map((k) => `--${k}`), ...[...a.bools].filter((k) => k !== "json").map((k) => `--${k}`)];
        if (stray.length) die(`files settings does not take ${stray.join(", ")}\n${USAGE}`);
        const file = fileSettingsFile(ROOT);
        const view = (s: ReturnType<typeof readFileSettings>) => ({ typescript: s.apply.typescript, php: false });
        if (a.sub.length === 0) {
          const s = readFileSettings(file);
          const lines = (["typescript", "php"] as const).map((l) => `apply-${l}: ${view(s)[l] ? "on" : "off"}  (gate ${GATE_TABLE[l].passed ? "passed" : "not passed"}; open: ${GATE_TABLE[l].open})`);
          return say({ schema: 1, apply: view(s), gate: GATE_TABLE }, lines.join("\n"));
        }
        const [verb, key, value, ...extra] = a.sub;
        if (verb !== "set" || !(key in SETTING_KEYS) || (value !== "on" && value !== "off") || extra.length) die(`usage: agent-nexus files settings set apply-typescript|apply-php on|off [--json]`);
        const s = setApply(file, SETTING_KEYS[key], value === "on");
        return say({ ok: true, apply: view(s) }, `${key} is ${view(s)[SETTING_KEYS[key]] ? "on" : "off"}.`);
      }
      case "new-file":
      case "new-folder": {
        const d = await deps();
        const r = (a.action === "new-file" ? newFile : newFolder)(d, root(), need("path"), { anyway });
        return say(r, `Made ${r.items[0].path}. Undo: agent-nexus files undo --entry ${r.entry}`);
      }
      case "duplicate": {
        const r = duplicate(await deps(), root(), need("path"), { to: one("to"), anyway });
        return say(r, `Duplicated ${r.items[0].path} as ${r.items[0].to}. Undo: agent-nexus files undo --entry ${r.entry}`);
      }
      case "rename": {
        const r = rename(await deps(), root(), need("path"), need("name"), { anyway });
        return say(r, `Renamed ${r.items[0].path} to ${r.items[0].to}. Undo: agent-nexus files undo --entry ${r.entry}`);
      }
      case "move": {
        const from = root();
        const toRoot = one("to-root") ? openRoot(one("to-root")!) : from;
        const paths = a.values.path ?? die(`--path is needed\n${USAGE}`);
        const r = move(await deps(), paths.map((p) => ({ root: from, path: p })), toRoot, need("to"), { anyway });
        const cross = r.items.some((i) => i.crossVolume) ? " Copied and verified, then removed at the old place (another volume or repository); its Git history stays behind." : "";
        const relinked = r.items.flatMap((i) => i.relinked ?? []);
        const hard = r.items.reduce((n, i) => n + (i.hardLinks ?? 0), 0);
        const notes = `${relinked.length ? ` These relative links point elsewhere now: ${relinked.join(", ")}.` : ""}${hard ? ` ${hard} hard-linked file${hard === 1 ? " is" : "s are"} separate copies now.` : ""}`;
        return say(r, `Moved ${r.items.map((i) => i.path).join(", ")}.${cross}${notes} Undo: agent-nexus files undo --entry ${r.entry}`);
      }
      case "delete": {
        const from = root();
        const paths = a.values.path ?? die(`--path is needed\n${USAGE}`);
        const r = trash(await deps(), paths.map((p) => ({ root: from, path: p })), { anyway });
        return say(r, `Moved ${r.items.map((i) => i.path).join(", ")} to the trash. Undo: agent-nexus files undo --entry ${r.entry}`);
      }
      case "undo": {
        const r = undo(await deps(), one("entry"), { anyway });
        if (!r.ok) process.exitCode = 2;
        const text = [
          ...r.restored.map((x) => `Restored ${x.path}.`),
          ...r.conflicts.map((c) => `Conflict: ${c.path} — ${c.reason}${c.changed?.length ? ` (${c.changed.join(", ")})` : ""}. Left as it is.`),
        ].join("\n");
        return say(r, text || "Nothing left to restore.");
      }
      case "recover": {
        const r = recover(await deps(), { anyway });
        const ok = r.every((x) => x.conflicts.length === 0 && !x.deferred);
        if (!ok) process.exitCode = 2;
        return say({ ok, recovered: r }, r.length ? r.map((x) => `${x.entry}: ${x.deferred ? `left for later — ${x.deferred.join(", ")} working there (--anyway to recover now)` : x.state}${x.conflicts.length ? ` (${x.conflicts.length} conflict${x.conflicts.length === 1 ? "" : "s"})` : ""}`).join("\n") : "Nothing to recover.");
      }
      case "journal": {
        const j = Journal.at(ROOT);
        if (a.sub[0] === "drop") {
          const id = a.sub[1] ?? die("usage: agent-nexus files journal drop ID");
          j.drop(id);
          return say({ ok: true, dropped: id }, `Dropped ${id}.`);
        }
        if (a.sub[0] === "clear") {
          const n = j.clear();
          return say({ ok: true, cleared: n }, `Removed ${n} ${n === 1 ? "entry" : "entries"}.`);
        }
        if (a.sub[0] !== undefined) die(USAGE);
        const entries = j.list().map((e) => ({ id: e.id, op: e.op, state: e.state, createdAt: e.createdAt, items: e.items.map((i) => ({ root: i.root, path: i.path, ...(i.toRoot ? { toRoot: i.toRoot } : {}), ...(i.to ? { to: i.to } : {}) })), conflicts: e.conflicts ?? [] }));
        return say({ schema: 1, entries }, entries.map((e) => `${e.id} ${e.op} ${e.state} ${e.items.map((i) => i.to ? `${i.path} -> ${i.to}` : i.path).join(", ")}`).join("\n") || "The journal is empty.");
      }
      case "open": {
        // The tree's Open in…, Reveal and Terminal here (1.3, 1.5): the same launcher plan as `open <session>`,
        // on a path checked resolved (R4) instead of a session's folder.
        const target = need("with") as TargetId;
        if (!TARGET_IDS.includes(target)) die(`--with is one of ${TARGET_IDS.join(", ")}`);
        const r = resolveIn(root(), one("path") ?? "", { allowRoot: true, mustExist: true });
        const real = fs.realpathSync.native(r.abs);
        const isDir = fs.statSync(real).isDirectory();
        const dir = isDir ? real : path.dirname(real);
        const file = isDir || target === "terminal" ? undefined : real;
        const settings = readOpenSettings(openSettingsFile(ROOT));
        const p = plan(target, dir, realEnv, file, undefined, settings.terminal);
        if (!p) {
          const message = `${target} is not installed here`;
          if (json) console.log(JSON.stringify({ ok: false, error: "not-installed", message }));
          else console.error(`error: ${message}`);
          process.exitCode = 2;
          return;
        }
        if (a.bools.has("dry-run")) return say({ ok: true, target, path: r.rel, program: p.program, args: p.args }, `${p.program} ${p.args.join(" ")}`);
        const { spawn } = await import("node:child_process");
        spawn(p.program, p.args, { detached: true, stdio: "ignore" }).unref();
        return say({ ok: true, target, path: r.rel }, `Opening ${r.rel || dir} in ${target}.`);
      }
      default:
        die(USAGE);
    }
  } catch (err) {
    if (!(err instanceof FileRefused)) throw err;
    if (json) {
      console.log(JSON.stringify({ ok: false, error: err.code, message: err.message, ...err.detail }));
      process.exitCode = 2;
      return;
    }
    console.error(`error: ${err.message}`);
    process.exitCode = 2;
  }
}
