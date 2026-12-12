// The command line: argument parsing, the commands, human text and the
// `--json` contract (every JSON answer carries "contract": 1).
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { doctor, doctorText } from "./doctor.js";
import { EnvironmentError, EXIT, usage } from "./errors.js";
import { HELP } from "./help.js";
import type { Env } from "./home.js";
import { init, initText } from "./init.js";
import { plan, planText } from "./plan.js";
import { projectText, readProject } from "./project.js";
import { projectInit, projectInitText } from "./project-init.js";
import { setup, setupText, undoSetup, undoText } from "./setup.js";
import { homeView } from "./stores.js";
import { guardWrite } from "./vendor/secret-guard/index.js";

export const CONTRACT = 1;
export const COMMAND = "agent-environment";

export interface Io {
  readonly env: Env;
  readonly cwd: string;
  out(text: string): void;
  err(text: string): void;
}

const BOOLEAN = new Set(["json", "help", "version", "write", "undo"]);
const MULTI = new Set(["repo", "tree-dir", "switch", "false-positive", "with"]);
const VALUE = new Set(["manifest", "tree", "for", "name", "into", "dir"]);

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

/** Which options each command accepts, beyond --json. */
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  home: [],
  init: ["repo", "name", "into", "write", "false-positive"],
  plan: ["manifest", "tree", "tree-dir", "for", "switch"],
  doctor: ["manifest", "repo"],
  project: ["dir"],
  "project init": ["repo", "name", "into", "write", "false-positive"],
  setup: ["dir", "with", "undo"],
  help: [],
};

function checkOptions(command: string, a: Args): void {
  const allowed = new Set([...(ALLOWED[command] ?? []), "json"]);
  for (const name of [...a.one.keys(), ...a.many.keys(), ...a.flags]) {
    if (name === "help") continue;
    if (!allowed.has(name)) throw usage(`${command} takes no --${name}`);
  }
  const max = command === "help" || command === "project init" ? 2 : 1;
  if (a.positional.length > max) throw usage(`usage: ${COMMAND} ${command} takes no ${JSON.stringify(a.positional[max])}; ${COMMAND} help lists what it takes`);
}

function packageVersion(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const p = path.join(dir, "package.json");
    if (fs.existsSync(p)) {
      const pkg = JSON.parse(fs.readFileSync(p, "utf8")) as { name?: string; version?: string };
      if (pkg.name === "@event4u/agent-environment") return pkg.version ?? "0.0.0";
    }
    const up = path.dirname(dir);
    if (up === dir) return "0.0.0";
    dir = up;
  }
}

/** `<key>=<value>` pairs of a repeatable option. */
export function pairs(a: Args, name: string): [string, string][] {
  return (a.many.get(name) ?? []).map((v) => {
    const eq = v.indexOf("=");
    if (eq <= 0 || eq === v.length - 1) throw usage(`--${name} ${v}: expected <name>=<value>`);
    return [v.slice(0, eq), v.slice(eq + 1)];
  });
}

/** `--repo <dir>` or `--repo <role>=<dir>`; a Windows drive letter is no role. */
export function repoArgs(a: Args, cwd: string): { role?: string; dir: string }[] {
  return (a.many.get("repo") ?? []).map((v) => {
    const eq = v.indexOf("=");
    if (eq > 0 && !/^[A-Za-z]:[\\/]/.test(v)) return { role: v.slice(0, eq), dir: path.resolve(cwd, v.slice(eq + 1)) };
    return { dir: path.resolve(cwd, v) };
  });
}

function falsePositives(a: Args): number[] {
  return (a.many.get("false-positive") ?? []).map((v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw usage(`--false-positive ${v}: a line number, 1 or more`);
    return n;
  });
}

export function main(argv: readonly string[], io: Io): number {
  let json = argv.includes("--json");
  try {
    const a = parseArgs(argv);
    json = a.flags.has("json");
    if (a.flags.has("version")) {
      io.out(json ? `${JSON.stringify({ contract: CONTRACT, version: packageVersion() }, null, 2)}\n` : `${packageVersion()}\n`);
      return EXIT.ok;
    }
    const command = a.positional[0] ?? "help";
    if (command === "help" || a.flags.has("help")) {
      if (command === "help") checkOptions(command, a);
      io.out(json ? `${JSON.stringify({ contract: CONTRACT, help: HELP }, null, 2)}\n` : HELP);
      return EXIT.ok;
    }
    if (!(command in ALLOWED)) throw usage(`unknown command ${JSON.stringify(command)}`);
    const sub = command === "project" && a.positional[1] === "init" ? "project init" : command;
    checkOptions(sub, a);
    const emit = (data: Record<string, unknown>, human: string): void => {
      io.out(json ? `${JSON.stringify({ contract: CONTRACT, ...data }, null, 2)}\n` : human);
    };
    switch (command) {
      case "home": {
        const h = homeView(io.env);
        emit(h, `${h.home}${h.exists ? "" : "  (not created yet)"}\n${h.stores.map((s) => `  ${s.name.padEnd(12)} ${s.path}${s.secrets ? "  (may hold secrets)" : ""}\n`).join("")}`);
        return EXIT.ok;
      }
      case "init": {
        const r = init({
          env: io.env,
          cwd: io.cwd,
          repos: repoArgs(a, io.cwd),
          ...(a.one.has("name") ? { name: a.one.get("name") as string } : {}),
          ...(a.one.has("into") ? { into: path.resolve(io.cwd, a.one.get("into") as string) } : {}),
          write: a.flags.has("write"),
          guard: guardWrite,
          falsePositive: falsePositives(a),
        });
        emit({ ...r }, initText(r));
        return EXIT.ok;
      }
      case "plan": {
        const r = plan({
          env: io.env,
          cwd: io.cwd,
          ...(a.one.has("manifest") ? { manifest: path.resolve(io.cwd, a.one.get("manifest") as string) } : {}),
          tree: a.one.get("tree") ?? "main",
          treeDirs: Object.fromEntries(pairs(a, "tree-dir").map(([k, v]) => [k, path.resolve(io.cwd, v)])),
          ...(a.one.has("for") ? { for: a.one.get("for") as string } : {}),
          switches: Object.fromEntries(pairs(a, "switch")),
        });
        emit({ ...r }, planText(r));
        return EXIT.ok;
      }
      case "doctor": {
        const r = doctor({
          cwd: io.cwd,
          ...(a.one.has("manifest") ? { manifest: path.resolve(io.cwd, a.one.get("manifest") as string) } : {}),
          repos: repoArgs(a, io.cwd).map((x) => x.dir),
        });
        emit({ ok: r.findings.length === 0, ...r }, doctorText(r));
        return r.findings.length ? EXIT.findings : EXIT.ok;
      }
      case "project": {
        if (sub === "project init") {
          const r = projectInit({
            cwd: io.cwd,
            repos: repoArgs(a, io.cwd),
            ...(a.one.has("name") ? { name: a.one.get("name") as string } : {}),
            ...(a.one.has("into") ? { into: path.resolve(io.cwd, a.one.get("into") as string) } : {}),
            write: a.flags.has("write"),
            guard: guardWrite,
            falsePositive: falsePositives(a),
          });
          emit({ ...r }, projectInitText(r));
          return EXIT.ok;
        }
        const v = readProject(path.resolve(io.cwd, a.one.get("dir") ?? "."));
        emit({ ...v }, projectText(v));
        return EXIT.ok;
      }
      case "setup": {
        const start = path.resolve(io.cwd, a.one.get("dir") ?? ".");
        if (a.flags.has("undo")) {
          if (a.many.has("with")) throw usage("setup --undo takes no --with: it removes what setup cloned, whatever was switched on");
          const r = undoSetup({ env: io.env, start, guard: guardWrite });
          emit({ ...r }, undoText(r));
          return EXIT.ok;
        }
        const r = setup({ env: io.env, start, with: a.many.get("with") ?? [], guard: guardWrite });
        emit({ ...r }, setupText(r));
        return r.ok ? EXIT.ok : EXIT.findings;
      }
      default:
        throw usage(`unknown command ${JSON.stringify(command)}`);
    }
  } catch (e) {
    const err = e instanceof EnvironmentError ? e : new EnvironmentError(EXIT.findings, (e as Error).message ?? String(e));
    io.err(`${COMMAND}: ${err.message}\n`);
    if (err.exit === EXIT.usage && /^unknown (command|option)|^usage:/.test(err.message)) io.err(`usage: ${COMMAND} <command> [options]; ${COMMAND} help lists them\n`);
    if (json) io.out(`${JSON.stringify({ contract: CONTRACT, error: { exit: err.exit, message: err.message, ...err.detail } }, null, 2)}\n`);
    return err.exit;
  }
}
