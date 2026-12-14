// Argument parsing shared by every command.
import { usage } from "./errors.js";

const BOOLEAN = new Set(["json", "help", "version", "detach", "data", "force", "print", "services", "read-only", "remove", "write", "undo", "preview", "from-window", "update", "reach", "all-machines", "simulated", "probe-writes", "collisions"]);
const MULTI = new Set(["tree", "switch", "repo", "with", "false-positive"]);
const VALUE = new Set(["manifest", "for", "out", "tail", "interface", "extend", "keep", "share-for", "surface", "project", "dir", "name", "into", "machine", "ssh", "port", "expect", "tier", "on", "memory", "cpus", "folder"]);

export interface Args {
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

/** Which options each command takes, beyond --json; and how many positionals (the command included). */
export const COMMANDS: Readonly<Record<string, { options: readonly string[]; positionals: readonly [number, number] }>> = {
  init: { options: ["out", "force", "print"], positionals: [1, 1] },
  plan: { options: ["manifest", "tree", "for", "read-only", "switch"], positionals: [1, 1] },
  up: { options: ["manifest", "tree", "for", "detach", "switch"], positionals: [1, 2] },
  start: { options: ["manifest", "tree", "detach"], positionals: [1, 2] },
  stop: { options: ["manifest", "tree"], positionals: [1, 2] },
  remove: { options: ["manifest", "tree", "data"], positionals: [1, 2] },
  status: { options: ["services", "read-only", "surface", "tree", "project", "all-machines"], positionals: [1, 2] },
  url: { options: ["manifest", "tree", "read-only"], positionals: [1, 2] },
  logs: { options: ["manifest", "tree", "tail", "read-only"], positionals: [1, 3] },
  actions: { options: ["manifest", "tree", "read-only"], positionals: [1, 2] },
  run: { options: ["manifest", "tree", "tail", "probe-writes"], positionals: [2, 4] },
  lifetime: { options: ["manifest", "tree", "for", "extend", "keep", "share-for", "preview", "from-window"], positionals: [1, 2] },
  settings: { options: [], positionals: [1, 4] },
  mcp: { options: ["read-only"], positionals: [2, 2] },
  doctor: { options: ["manifest", "collisions"], positionals: [1, 1] },
  sweep: { options: [], positionals: [1, 1] },
  share: { options: ["manifest", "tree", "for", "interface", "preview", "from-window"], positionals: [1, 2] },
  unshare: { options: ["manifest", "tree"], positionals: [1, 2] },
  help: { options: [], positionals: [0, 1] },
  __op: { options: [], positionals: [2, 2] },
  __supervise: { options: [], positionals: [1, 1] },
  switch: { options: ["manifest", "tree"], positionals: [3, 4] },
  reset: { options: ["manifest", "tree"], positionals: [1, 2] },
  repair: { options: ["manifest", "tree"], positionals: [2, 3] },
  caches: { options: ["remove"], positionals: [1, 1] },
  whoami: { options: [], positionals: [1, 1] },
  home: { options: [], positionals: [1, 1] },
  project: { options: ["dir", "repo", "name", "into", "write", "false-positive", "update", "expect"], positionals: [1, 2] },
  setup: { options: ["dir", "with", "undo"], positionals: [1, 1] },
  machine: { options: ["ssh", "data", "force", "port", "tier", "reach", "on", "simulated", "memory", "cpus"], positionals: [2, 4] },
  __ship: { options: [], positionals: [2, 2] },
  profile: { options: ["folder"], positionals: [2, 3] },
};

export function checkCommand(command: string, a: Args): void {
  const spec = COMMANDS[command];
  if (!spec) throw usage(`unknown command ${JSON.stringify(command)}`);
  const allowed = new Set([...spec.options, "json"]);
  for (const name of [...a.one.keys(), ...a.many.keys(), ...a.flags]) {
    if (name === "help") continue;
    if (!allowed.has(name)) throw usage(`${command} takes no --${name}`);
  }
  const [min, max] = spec.positionals;
  const n = a.positional.length;
  if (n > max) throw usage(`usage: agent-environment ${command} takes no ${JSON.stringify(a.positional[max])}; agent-environment help lists what it takes`);
  if (n < min) throw usage(`usage: agent-environment ${command} needs more arguments; agent-environment help lists them`);
}
