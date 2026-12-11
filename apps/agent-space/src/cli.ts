// The command line: argument parsing, the commands, human text and the
// `--json` contract (every JSON answer carries "contract": 1).
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { doctor } from "./doctor.js";
import { ownField, parseValue, type Value } from "./entry.js";
import { EXIT, refused, SpaceError, usage } from "./errors.js";
import type { Env } from "./home.js";
import { allReceipts, checkHandoffId, checkIntent, copyState, hand, handedTo, handText, undoHand, undoText } from "./hand.js";
import { HELP } from "./help.js";
import { serveStdio } from "./mcp.js";
import { listSettings, setSetting, settingsFile } from "./settings.js";
import { confirm, propose, proposalText, QUESTIONS, readAnswers } from "./interview.js";
import { canonicalRepos, checkId, checkSetKey } from "./model.js";
import { addOrigins, addProject, checkOrigins, clearChoice, forgetProject, listProjects, localizeProject, projectOf, type ProjectOf, type ProjectView, projectView, readMap, showProject, travels, useProject } from "./projects.js";
import { addEntry, editEntry, findEntry, type LoadedEntry, listEntries, loadEntry } from "./store.js";
import { guardWrite } from "./vendor/secret-guard/index.js";
import { addVault, DEFAULT_VAULT, initHome, listVaults, type Zone } from "./vault.js";

export const CONTRACT = 1;

export interface Io {
  readonly env: Env;
  out(text: string): void;
  err(text: string): void;
  stdin(): string;
}

const BOOLEAN = new Set(["json", "owner", "interview", "confirm", "help", "version", "unhanded", "clear"]);
const MULTI = new Set(["set", "unset", "link", "false-positive"]);
const VALUE = new Set(["vault", "kind", "title", "body", "body-file", "due", "project", "product", "repos", "zone", "by", "state", "if-hash", "to", "answers", "repo", "as", "undo", "handed-to", "origin"]);

interface Args {
  readonly positional: string[];
  readonly one: Map<string, string>;
  readonly many: Map<string, string[]>;
  readonly flags: Set<string>;
}

export function parseArgs(argv: readonly string[]): Args {
  const a: Args = { positional: [], one: new Map(), many: new Map(), flags: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "-h") {
      a.flags.add("help");
      continue;
    }
    if (!arg.startsWith("--") || arg === "--") {
      a.positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq > 0 ? arg.slice(2, eq) : arg.slice(2);
    if (BOOLEAN.has(name)) {
      if (eq > 0) throw usage(`--${name} takes no value`);
      a.flags.add(name);
      continue;
    }
    if (!VALUE.has(name) && !MULTI.has(name)) throw usage(`unknown option --${name}`);
    let value: string;
    if (eq > 0) value = arg.slice(eq + 1);
    else {
      const next = argv[i + 1];
      // An option never takes the next option as its value; a value starting with -- is given as --name=--value.
      if (next === undefined || next.startsWith("--")) throw usage(`--${name} needs a value${next === undefined ? "" : `; to give one that starts with --, write --${name}=${next}`}`);
      value = next;
      i++;
    }
    if (MULTI.has(name)) a.many.set(name, [...(a.many.get(name) ?? []), value]);
    else if (a.one.has(name)) throw usage(`--${name} given twice`);
    else a.one.set(name, value);
  }
  return a;
}

/** Which options each command accepts, beyond --json and --vault. */
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  init: ["interview", "answers", "confirm"],
  add: ["kind", "title", "body", "body-file", "due", "project", "product", "repos", "zone", "owner", "by", "link", "set", "false-positive"],
  list: ["kind", "state", "zone", "project", "unhanded", "handed-to"],
  show: [],
  edit: ["title", "body", "body-file", "set", "unset", "if-hash", "owner", "false-positive"],
  done: ["owner"],
  drop: ["owner"],
  vault: [],
  copy: ["to"],
  hand: ["repo", "as", "confirm", "if-hash", "false-positive", "undo"],
  doctor: [],
  project: ["title", "repos", "repo", "origin", "clear", "false-positive"],
  settings: [],
  mcp: [],
  help: [],
};

/** How many positionals each command takes, the command included. */
const POSITIONALS: Readonly<Record<string, readonly [number, number]>> = {
  init: [1, 1],
  add: [1, 1],
  list: [1, 1],
  show: [1, 2],
  edit: [1, 2],
  done: [1, 2],
  drop: [1, 2],
  vault: [1, 3],
  copy: [1, 2],
  hand: [1, 2],
  doctor: [1, 1],
  project: [2, 3],
  settings: [1, 4],
  mcp: [2, 2],
  help: [0, 1],
};

function checkPositionals(command: string, a: Args): void {
  const [min, max] = POSITIONALS[command] ?? [1, 1];
  const n = a.positional.length;
  if (n > max) throw usage(`usage: agent-space ${command} takes no ${JSON.stringify(a.positional[max])}; agent-space help lists what it takes`);
  if (n < min) throw usage(`usage: agent-space ${command} needs more arguments; agent-space help lists them`);
}

function checkOptions(command: string, a: Args): void {
  const allowed = new Set([...(ALLOWED[command] ?? []), "json", "vault"]);
  for (const name of [...a.one.keys(), ...a.many.keys(), ...a.flags]) {
    if (name === "help") continue;
    if (!allowed.has(name)) throw usage(`${command} takes no --${name}`);
  }
}

function packageVersion(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const p = path.join(dir, "package.json");
    if (fs.existsSync(p)) {
      const pkg = JSON.parse(fs.readFileSync(p, "utf8")) as { name?: string; version?: string };
      if (pkg.name === "@event4u/agent-space") return pkg.version ?? "0.0.0";
    }
    const up = path.dirname(dir);
    if (up === dir) return "0.0.0";
    dir = up;
  }
}

function body(a: Args, io: Io): string | undefined {
  const inline = a.one.get("body");
  const file = a.one.get("body-file");
  if (inline !== undefined && file !== undefined) throw usage("give --body or --body-file, not both");
  if (inline === "-" || file === "-") return io.stdin();
  if (file !== undefined) {
    try {
      return fs.readFileSync(file, "utf8");
    } catch (e) {
      throw usage(`--body-file ${file}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
    }
  }
  return inline;
}

function setPairs(a: Args): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const pair of a.many.get("set") ?? []) {
    const eq = pair.indexOf("=");
    if (eq <= 0) throw usage(`--set ${pair}: expected key=value`);
    const key = checkSetKey(pair.slice(0, eq));
    try {
      ownField(out, key, parseValue(pair.slice(eq + 1)));
    } catch {
      throw usage(`--set ${key}: the value is no valid header value`);
    }
  }
  return out;
}

function falsePositives(a: Args): number[] {
  return (a.many.get("false-positive") ?? []).map((v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw usage(`--false-positive ${v}: a line number, 1 or more`);
    return n;
  });
}

function zone(a: Args): Zone | undefined {
  const z = a.one.get("zone");
  if (z === undefined) return undefined;
  if (z !== "items" && z !== "shared") throw usage("--zone is items or shared");
  return z;
}

const need = (a: Args, name: string): string => {
  const v = a.one.get(name);
  if (v === undefined || v === "") throw usage(`--${name} is required`);
  return v;
};

function oneId(a: Args, command: string): string {
  if (a.positional.length !== 2) throw usage(`usage: agent-space ${command} <id>`);
  return checkId(a.positional[1] as string);
}

function entryJson(e: LoadedEntry): Record<string, unknown> {
  return { contract: CONTRACT, vault: e.vault.name, zone: e.zone, id: e.id, hash: e.hash, header: e.parsed.fields, body: e.parsed.body };
}

const ofText = (r: ProjectOf): string =>
  `origin ${r.origin ?? "none"}\nprojects ${r.projects.join(", ") || "none"}\nactive ${r.active}${
    r.active === "none" && r.projects.length > 1 ? `  (several projects claim it; choose one: agent-space project use <id> --repo <checkout>)` : ""
  }${r.choice?.stale ? `\nthe choice of ${r.choice.project} was made for another set of projects; choose again` : ""}\n`;

const viewText = (p: ProjectView): string => {
  const o = [...p.origins.local, ...p.origins.vault.map((v) => `${v} (in the vault)`)];
  return `${p.id}  ${p.state.padEnd(7)}  ${p.title}${o.length ? `  ${o.join(", ")}` : ""}\n`;
};

function project(a: Args, env: Env, vault: string, emit: (data: Record<string, unknown>, human: string) => number): number {
  const sub = a.positional[1] as string;
  const n = a.positional.length;
  const takes = (allowed: readonly string[], vaultToo: boolean): void => {
    for (const name of [...a.one.keys(), ...a.many.keys(), ...a.flags]) {
      if (name === "json" || name === "help" || allowed.includes(name) || (vaultToo && name === "vault")) continue;
      throw usage(`project ${sub} takes no --${name}`);
    }
  };
  const id = (): string => checkId(a.positional[2] as string);
  const where = { origin: a.one.get("origin"), repo: a.one.get("repo") };
  switch (sub) {
    case "add": {
      if (n !== 3) break;
      takes(["title", "repos", "false-positive"], true);
      const r = addProject({ env, vault, id: id(), title: a.one.get("title"), repos: a.one.get("repos")?.split(","), guard: guardWrite, falsePositive: falsePositives(a) });
      return emit({ ...r }, `${r.already ? "project already there: " : ""}${viewText(r.project)}`);
    }
    case "list": {
      if (n !== 2) break;
      takes([], true);
      const projects = listProjects(env, vault);
      return emit({ vault, projects }, projects.map(viewText).join(""));
    }
    case "show": {
      if (n !== 3) break;
      takes([], true);
      const { project: p, entry } = showProject(env, vault, id());
      return emit({ project: p, header: entry.parsed.fields, body: entry.parsed.body }, `${viewText(p)}${entry.text}`);
    }
    case "use": {
      takes(["repo", "origin", "clear"], false);
      if (a.flags.has("clear")) {
        if (n !== 2) throw usage("usage: agent-space project use --clear [--repo <path>]: --clear takes no project id");
        const r = clearChoice(env, where);
        return emit({ ...r }, `${r.cleared ? "choice cleared" : "no choice to clear"} for ${r.checkout}\n${ofText(r)}`);
      }
      if (n !== 3) break;
      const r = useProject(env, id(), where);
      return emit({ ...r }, `${r.checkout}: ${ofText(r)}`);
    }
    case "of": {
      if (n !== 2) break;
      takes(["repo", "origin"], false);
      const r = projectOf(env, where);
      return emit({ ...r }, ofText(r));
    }
    case "forget": {
      if (n !== 3) break;
      takes([], false);
      const r = forgetProject(env, id());
      return emit({ ...r }, `${r.project}: ${r.origins.length} origin(s) and ${r.choices} choice(s) removed from this machine's project map; the entry stays\n`);
    }
    case "localize": {
      if (n !== 3) break;
      takes([], true);
      const r = localizeProject(env, vault, id(), guardWrite);
      return emit({ ...r }, `${r.moved.length} origin(s) moved from the entry to this machine's project map\n${viewText(r.project)}`);
    }
  }
  throw usage("usage: agent-space project add <id> [--title t] [--repos url,url] | list | show <id> | use <id> [--repo p] | use --clear [--repo p] | of --origin <url> [--repo p] | forget <id> | localize <id>");
}

export function main(argv: readonly string[], io: Io): number | Promise<number> {
  let json = argv.includes("--json");
  try {
    const a = parseArgs(argv);
    json = a.flags.has("json");
    const command = a.positional[0] ?? (a.flags.has("version") ? "--version" : "help");
    if (a.flags.has("version")) {
      io.out(`${packageVersion()}\n`);
      return EXIT.ok;
    }
    if (command === "help" || a.flags.has("help")) {
      if (command === "help") checkPositionals(command, a);
      io.out(HELP);
      return EXIT.ok;
    }
    if (!(command in ALLOWED)) throw usage(`unknown command ${JSON.stringify(command)}`);
    checkOptions(command, a);
    checkPositionals(command, a);
    const vault = a.one.get("vault") ?? DEFAULT_VAULT;
    const emit = (data: Record<string, unknown>, human: string): number => {
      io.out(json ? `${JSON.stringify({ contract: CONTRACT, ...data }, null, 2)}\n` : human);
      return EXIT.ok;
    };
    const env = io.env;

    switch (command) {
      case "init": {
        if (!a.flags.has("interview")) {
          if (a.one.has("answers") || a.flags.has("confirm")) throw usage("--answers and --confirm belong to init --interview");
          const v = initHome(env);
          return emit({ home: v.root, vault: v.name }, `Space home ${v.root}, vault ${v.name}\n`);
        }
        const file = a.one.get("answers");
        if (file === undefined) {
          if (a.flags.has("confirm")) throw usage("--confirm needs --answers <file>");
          const human = `Questions to ask before a new Space is set up. Answer them in a JSON file
({"who": "...", "work": ["..."], "vaults": ["personal"], "projects": [{"title": "...", "vault": "personal", "repos": ["<remote url>"]}]})
and run: agent-space init --interview --answers <file>

${QUESTIONS.map((q, i) => `${i + 1}. ${q.question}`).join("\n")}
`;
          return emit({ questions: QUESTIONS, written: false }, human);
        }
        const proposal = propose(readAnswers(file), travels(env));
        if (a.flags.has("confirm")) confirm(env, proposal, guardWrite);
        const written = a.flags.has("confirm");
        return emit({ proposal, written }, written ? `${proposalText(proposal).replace("(nothing written yet)", "(written)").replace(/Run the same command with --confirm to write this\.\n$/, "")}` : proposalText(proposal));
      }
      case "add": {
        const kind = need(a, "kind");
        const set = setPairs(a);
        let repos: string[] | undefined = a.one.get("repos")?.split(",");
        // Off (the default): a project's origins go to this machine's map, never into the vault (E14).
        let local: string[] = [];
        if ((repos !== undefined || set.repos !== undefined) && kind !== "project") {
          throw refused("origins (--repos, repos=) belong to a project entry; with projects.origins_travel off they go to this machine's project map, keyed by the project id");
        }
        if (!travels(env) && (repos !== undefined || set.repos !== undefined)) {
          local = canonicalRepos([...(repos ?? []), ...(set.repos === undefined ? [] : canonicalRepos(set.repos))]);
          repos = undefined;
          delete set.repos;
          checkOrigins(env, local);
        }
        const e = addEntry({
          env,
          vault,
          kind,
          title: need(a, "title"),
          body: body(a, io),
          due: a.one.get("due"),
          project: a.one.get("project"),
          product: a.one.get("product"),
          repos,
          links: a.many.get("link"),
          zone: zone(a),
          owner: a.flags.has("owner"),
          by: a.one.get("by"),
          set,
          falsePositive: falsePositives(a),
          guard: guardWrite,
        });
        addOrigins(env, e.id, local);
        return emit({ ...entryJson(e), ...(kind === "project" ? { origins: projectView(e, readMap(env)).origins } : {}) }, `${e.id}\n`);
      }
      case "list": {
        const handedToArg = a.one.get("handed-to");
        if (handedToArg !== undefined && a.flags.has("unhanded")) throw usage("give --unhanded or --handed-to, not both");
        const r = listEntries(env, vault, { kind: a.one.get("kind"), state: a.one.get("state"), zone: zone(a), project: a.one.get("project") });
        for (const u of r.unreadable) io.err(`agent-space: ${u} has a broken header (agent-space doctor)\n`);
        const receipts = allReceipts(env);
        let entries = r.entries;
        if (a.flags.has("unhanded")) entries = entries.filter((e) => !e.handed?.length);
        if (handedToArg !== undefined) {
          const abs = path.resolve(handedToArg);
          const real = fs.existsSync(abs) ? fs.realpathSync.native(abs) : abs;
          const ids = new Set(handedTo(env, real).map((rc) => rc.handoff));
          entries = entries.filter((e) => e.handed?.some((h) => ids.has(h)));
        }
        const out = entries.map((e) =>
          e.handed === undefined
            ? e
            : {
                ...e,
                handed: e.handed.map((h) => {
                  const rc = receipts.get(h);
                  const state = copyState(rc);
                  return rc === undefined ? { handoff: h, state } : { handoff: h, intent: rc.intent, repo: rc.repo, file: rc.file, at: rc.at, state };
                }),
              },
        );
        const human = entries.map((e) => `${e.id}  ${e.state.padEnd(7)}  ${e.kind.padEnd(9)}  ${e.title}${e.due ? `  (due ${e.due})` : ""}${e.handed?.length ? "  (handed)" : ""}\n`).join("");
        return emit({ vault, entries: out, unreadable: r.unreadable }, human);
      }
      case "hand": {
        const undo = a.one.get("undo");
        if (undo !== undefined) {
          for (const o of ["repo", "as", "if-hash", "false-positive", "vault"]) if (a.one.has(o) || a.many.has(o)) throw usage(`hand --undo takes no --${o}`);
          if (a.flags.has("confirm")) throw usage("hand --undo takes no --confirm");
          if (a.positional.length !== 1) throw usage("usage: agent-space hand --undo <handoff-id>");
          const u = undoHand(env, checkHandoffId(undo), guardWrite);
          return emit({ ...u }, undoText(u));
        }
        const id = oneId(a, "hand");
        const ifHash = a.one.get("if-hash");
        if (ifHash !== undefined && !a.flags.has("confirm")) throw usage("--if-hash goes with --confirm: it binds the hand to the preview you saw");
        if (ifHash !== undefined && !/^[0-9a-f]{64}$/.test(ifHash)) throw usage("--if-hash takes the entry_hash of a preview (64 hex digits)");
        const h = hand({
          env,
          vault,
          id,
          repo: need(a, "repo"),
          intent: checkIntent(a.one.get("as")),
          confirm: a.flags.has("confirm"),
          ifHash,
          guard: guardWrite,
          falsePositive: falsePositives(a),
        });
        return emit({ ...h }, handText(h));
      }
      case "show": {
        const e = loadEntry(findEntry(env, vault, oneId(a, "show")));
        return emit(entryJson(e), e.text);
      }
      case "edit":
      case "done":
      case "drop": {
        const id = oneId(a, command);
        const b = command === "edit" ? body(a, io) : undefined;
        const setRepos = setPairs(a);
        if (setRepos.repos !== undefined) {
          if (!travels(env)) throw refused(`repos: stays out of the vault while projects.origins_travel is off; agent-space project add ${id} --repos <url> puts origins in this machine's project map`);
          const kind = setRepos.kind ?? loadEntry(findEntry(env, vault, id)).parsed.fields.kind;
          if (kind !== "project") throw refused("repos: belongs to a project entry");
        }
        const e = editEntry({
          env,
          vault,
          id,
          change: {
            ...(command === "done" ? { state: "done" } : command === "drop" ? { state: "dropped" } : {}),
            ...(a.one.has("title") ? { title: a.one.get("title") } : {}),
            ...(b !== undefined ? { body: b } : {}),
            set: setPairs(a),
            unset: a.many.get("unset") ?? [],
          },
          ifHash: a.one.get("if-hash"),
          owner: a.flags.has("owner"),
          falsePositive: falsePositives(a),
          guard: guardWrite,
        });
        return emit(entryJson(e), `${e.id}\n`);
      }
      case "vault": {
        const sub = a.positional[1];
        if (sub === "add" && a.positional.length === 3) {
          const v = addVault(env, a.positional[2] as string);
          return emit({ vault: v.name, team: v.meta.team }, `vault ${v.name}\n`);
        }
        if (sub === "list" && a.positional.length === 2) {
          const vaults = listVaults(env).map((v) => ({ name: v.name, team: v.meta.team }));
          return emit({ vaults }, vaults.map((v) => `${v.name}\n`).join(""));
        }
        throw usage("usage: agent-space vault add <name> | agent-space vault list");
      }
      case "project":
        return project(a, env, vault, emit);
      case "settings": {
        if (a.one.has("vault")) throw usage("settings takes no --vault: the settings are the home's, outside every vault");
        const sub = a.positional[1] ?? "list";
        if (sub === "list" && a.positional.length <= 2) {
          const settings = listSettings(env);
          const human = settings.map((s) => `${s.key}  ${s.value}${s.value === s.default ? "" : ` (default ${s.default})`}  ${s.description}\n`).join("");
          return emit({ file: settingsFile(env), settings }, human);
        }
        if (sub === "set" && a.positional.length === 4) {
          const r = setSetting(env, a.positional[2] as string, a.positional[3]);
          return emit({ ...r }, `${r.key} ${r.value}\n`);
        }
        throw usage("usage: agent-space settings [list] | agent-space settings set <key> on|off");
      }
      case "mcp": {
        if (a.positional[1] !== "serve") throw usage("usage: agent-space mcp serve");
        if (a.one.has("vault") || a.flags.has("json")) throw usage("mcp serve takes no options");
        return serveStdio({ env, cwd: process.cwd(), version: packageVersion() });
      }
      case "copy":
        throw refused("copies between vaults come with publish (roadmap 7.2)");
      case "doctor": {
        const r = doctor(env);
        const human = `${r.findings.map((f) => `${f.check}: ${f.file}: ${f.detail}\n`).join("")}doctor: ${r.entries} entries, ${r.findings.length} finding(s)\n`;
        emit({ ok: r.findings.length === 0, entries: r.entries, findings: r.findings }, human);
        return r.findings.length ? EXIT.findings : EXIT.ok;
      }
      default:
        throw usage(`unknown command ${JSON.stringify(command)}`);
    }
  } catch (e) {
    const err = e instanceof SpaceError ? e : new SpaceError(EXIT.findings, (e as Error).message ?? String(e));
    io.err(`agent-space: ${err.message}\n`);
    if (err.exit === EXIT.usage && /^unknown (command|option)|^usage:/.test(err.message)) io.err(`usage: agent-space <command> [options]; agent-space help lists them\n`);
    if (json) io.out(`${JSON.stringify({ contract: CONTRACT, error: { exit: err.exit, message: err.message, ...err.detail } }, null, 2)}\n`);
    return err.exit;
  }
}
