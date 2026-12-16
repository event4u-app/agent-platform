/**
 * CLI argument parsing — extracted so it is unit-testable without running the
 * `index.ts` entry point.
 *
 * The bug this fixes (round-2 review F1): the old
 * `positional = rest.filter(a => !a.startsWith("--"))` stripped a flag but NOT
 * its value, so `--provider codex` left `"codex"` in the positionals — and
 * `remove --provider codex opfer` then targeted `codex` instead of `opfer`
 * (destructive, silent). Value-flags consume their value here.
 */

import { ProviderId, PROVIDER_IDS, isProviderId } from "./providers.js";
import { parseContinueFlags, type ContinuePick } from "./session-ref.js";
import { PRINT_FORMATS, type PrintFormat } from "./headless.js";

/** Flags that take a value (the next token), as opposed to boolean switches.
 *  Every flag read as a string in index.ts MUST be listed here, or its value
 *  leaks into the positionals and the flag reads back as boolean `true`
 *  (the bug behind `notify`/`providers --surface` silently losing their args). */
const VALUE_FLAGS = new Set([
  // `engine watch --topics sessions,needs,limits,runs`: the notices to print.
  "topics",
  // `workflows --council RUN --say TEXT`: the live council table's run and the remark.
  "council",
  "say",
  // `workflows --arena RUN --name TEXT|--decision TEXT`: name an arena run or its decision (the GUI, as the user).
  "arena",
  "decision",
  // `workflows --exchange RUN/MATCH/FILE`: one file of a finished match's exchange.
  "exchange",
  "provider",
  // `uninstall --force --keep shell,claude`: the parts outside the state folder that stay.
  "keep",
  "exclude",
  "prompt",
  // `swarm start --members claude:opus@high,codex`: the tools and models of a swarm.
  "members",
  // `host start --parent-swarm ID --parent-label TEXT`: a swarm member's head in the lineage contract (swarm 2.4).
  "parent-swarm",
  "parent-label",
  // `swarm start --compare council|arena|panel`: the comparison mode the swarm's card opens on (swarm review 6).
  "compare",
  // `swarm bundle --seed S`: the label shuffle's seed (swarm 3.2).
  "seed",
  "text",
  "hosted",
  "browser",
  "shell",
  "source",
  "threshold",
  "to",
  "from",
  "recent",
  "kind",
  "title",
  "message",
  // `notify --category <switch|fetch|threshold|error>`: the alert-type switch that governs it.
  "category",
  "surface",
  "path",
  "tag",
  "ack",
  "brief",
  "profile",
  "by",
  "reason",
  "limit",
  "after-pid",
  "format",
  "session",
  "cwd",
  "how",
  "with",
  "effort",
  "advisor",
  "model",
  // `host start|swarm start --permission-mode M`: never above the starter's mode (src/start-mode.ts).
  "permission-mode",
  "file",
  "line",
  "repo",
  "remote",
  "mode",
  "before",
  "query",
  "hunk",
  "file-hash",
  "scope",
  "tier", "groups", // `mcp serve --tier N --groups link,sessions` (src/link/door.ts)
  "name",
  "binary",
  "agent",
  "account",
  "executed",
  "base",
  "expect-branch",
  "expect-head",
  "expect-remote",
  "expect-ref",
  "expect-push-url",
  "expect-repo",
  // `ship <session> --rename B --body TEXT --expect-content HASH --expect-base B --expect-stages LIST`: the new branch name,
  // the PR text, the bound change set, and the base and stages the confirmation agreed to.
  "rename",
  "body",
  "expect-content",
  "expect-base",
  "expect-stages",
  // `ship <session> --repos T1:T2 --expect-set HASH`: a set over several reached checkouts and its one confirmation.
  "repos",
  "expect-set",
  // `ship <session> --expect-effects HASH`: what the owner acknowledged the push carries (D10).
  "expect-effects",
  // `sessions resume <session> --yes --expect-target T`: the plan (where it runs) the person saw.
  "expect-target",
  "subagent",
  // `timeline <session> --image ID --index N`: one image of a user message.
  "image",
  "index",
  "since",
  // `timeline <session> --json --if-rev REV`: the transcript revision the caller already shows.
  "if-rev",
  // `mail add imap --preset P | --host H --port N --user U --address A`: an IMAP login mailbox's connection.
  // `login --window browser`: the account's browser instead of Agent Nexus's sign-in window.
  "window",
  "preset",
  "host",
  "port",
  "user",
  "address",
  "dir",
  // `sessions vault retention --days N|off --max-mb N|off`: the vault's retention rule.
  "days",
  "max-mb",
  // `project add DIR --main DIR`, `project <write> --revision N`, `project set-main P DIR --start-folder D`,
  // `project relink|import-ide P --expect VERSION`, `project resolve --project P`.
  "main",
  "revision",
  "start-folder",
  "expect",
  "project",
  // `project git <p> --fetch <member>`: the one member to fetch (projects 3.4).
  "fetch",
]);

export interface ParsedArgs {
  cmd?: string;
  /** Resolved provider (default claude). Throws on an explicit invalid value. */
  providerId: ProviderId;
  /** Whether `--provider` was given (commands that list "all vs one" use this). */
  providerExplicit: boolean;
  positional: string[];
  flags: Record<string, string | boolean>;
  /** A start's own command line, everything after the first `--` (null without one). */
  wrapped: string[] | null;
}

/** Commands whose `--` hands the rest to the provider's binary: their own flags end there,
 *  so a wrapped `codex exec --json` never reads as agent-nexus's `--json`. */
const STARTS = new Set(["dir", "exec", "run", "resume", "launch"]);

/** Resolve a `--provider` value to a ProviderId; throws (not exits) on invalid
 *  so callers can test it. Undefined → claude. */
export function resolveProviderValue(v: string | boolean | undefined): ProviderId {
  if (v === undefined) return "claude";
  if (typeof v !== "string" || !isProviderId(v)) {
    throw new Error(`unknown provider "${String(v)}" (choose: ${PROVIDER_IDS.join(", ")})`);
  }
  return v;
}

/** Value flags of one command whose names are switches elsewhere (`sessions --tree`, `focus --where`). */
const COMMAND_VALUE_FLAGS: Record<string, ReadonlySet<string>> = {
  // `project set-default P --tool T --tree on|off --where terminal|hosted` (projects 2.1).
  project: new Set(["tool", "tree", "where"]),
  projects: new Set(["tool", "tree", "where"]),
  // `browser tool-entry <account> --leg public|signed-in --tool ID`, `browser tool-entry --public-leg off|<tool>|status`.
  browser: new Set(["leg", "tool", "public-leg"]),
  // `crowd ask --url U --visitors N --seconds S --visit FILE --allow-host H` (crowd 2.1; --allow-host repeats, read from argv).
  crowd: new Set(["url", "visitors", "seconds", "visit", "allow-host", "steps"]),
  // `swarm start --target URL --roles a,b --confirm-host H:P`, `swarm explorers set --max-per-host N --roles a,b` (crowd roadmap 4.1-4.4).
  swarm: new Set(["target", "roles", "confirm-host", "max-per-host"]),
  swarms: new Set(["target", "roles", "confirm-host", "max-per-host"]),
  // `needs question-open --tree PATH --id OQ-N --nth N` (owner questions, step 3.4).
  needs: new Set(["tree", "id", "nth"]),
  // `space list --state s --zone z --vault v --handed-to P`, `space add --body-file -`, `space hand --as A --if-hash H` (src/commands/space.ts).
  space: new Set(["state", "zone", "vault", "handed-to", "body-file", "as", "taint", "if-hash"]),
  // `remote rpc --door <name>.<id>`: the forced command of a door's SSH key (voice roadmap 6.3).
  remote: new Set(["door"]),
  // `worktrees delete-branch <main> <branch> --tip <sha>`: the tip the branch must still point at (second pass 3.4).
  worktrees: new Set(["tip"]),
  // `host start --reach <member>`, repeatable (projects 2.3; every value read with `repeatedValues`).
  host: new Set(["reach"]),
};

/** Every value of a flag that repeats, in order (the general parser keeps only the last). A flag without a value throws. */
export function repeatedValues(argv: readonly string[], flag: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--") break;
    if (argv[i] !== flag) continue;
    const v = argv[i + 1];
    if (v === undefined || v === "--" || v.startsWith("--")) throw new Error(`${flag} needs a value`);
    out.push(v);
    i++;
  }
  return out;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const [cmd, ...all] = argv;
  const sep = cmd !== undefined && STARTS.has(cmd) ? all.indexOf("--") : -1;
  const rest = sep >= 0 ? all.slice(0, sep) : all;
  const wrapped = sep >= 0 ? all.slice(sep + 1) : null;
  const own = cmd !== undefined ? COMMAND_VALUE_FLAGS[cmd] : undefined;
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      if (VALUE_FLAGS.has(key) || own?.has(key)) {
        flags[key] = rest[i + 1]; // consume the value...
        i++; // ...so it never leaks into positionals
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return {
    cmd,
    providerId: resolveProviderValue(flags.provider),
    providerExplicit: "provider" in flags,
    positional,
    flags,
    wrapped,
  };
}

/**
 * `run` is special: everything after the profile name is passed THROUGH to the
 * provider binary (including its own `--flags`), so it can't go through the
 * general parser. Strip only `--provider <val>` and `--cwd <dir>` (before any
 * bare `--`), take the name, pass the rest.
 */
/** `agent-nexus exec [--provider P] [--exclude a,b] [--plain] [--] <args…>` —
 *  start the provider's binary on the account `dir` resolves, for callers that
 *  are not a shell (a subprocess never sees the shellenv wrapper function). */
export interface ExecArgs {
  providerId: ProviderId;
  /** Profile names this start must not land on (e.g. the one that just hit its limit). */
  exclude: string[];
  /** Skip folder rules, balance across all accounts (`dir --plain`). */
  plain: boolean;
  args: string[];
}

export function parseExec(rest: string[]): ExecArgs {
  const end = rest.indexOf("--");
  const own = end >= 0 ? rest.slice(0, end) : [];
  const args = end >= 0 ? rest.slice(end + 1) : [...rest];
  let providerId: ProviderId = "claude";
  const exclude: string[] = [];
  let plain = false;
  // Without a separator our own flags may still lead: peel them off the front
  // only, so a binary flag that happens to share a name is never eaten.
  const src = end >= 0 ? own : args;
  while (src.length > 0 && src[0].startsWith("--")) {
    const flag = src.shift()!;
    if (flag === "--provider") providerId = resolveProviderValue(src.shift());
    else if (flag === "--exclude") {
      const v = src.shift();
      if (!v) throw new Error("--exclude needs a profile name (comma-separate several)");
      exclude.push(...v.split(",").map((x) => x.trim()).filter(Boolean));
    } else if (flag === "--plain") plain = true;
    else if (end >= 0) throw new Error(`unknown exec option: ${flag}`);
    else {
      src.unshift(flag);
      break;
    }
  }
  return { providerId, exclude, plain, args };
}

export interface RunArgs {
  providerId: ProviderId;
  name?: string;
  args: string[];
  cwd?: string;
  tmux?: true;
  force?: true;
  model?: string;
  effort?: string;
  /** `--advisor M`: a second model that advises the main one (a tool whose capability map says so). */
  advisor?: string;
  /** Start in a new worktree of the folder (src/start-choice.ts). */
  worktree?: true;
  /** `--no-worktree`: this start works in the folder itself, whatever the repository default says. */
  noWorktree?: true;
  /** `--base fresh|here`: where the tree starts (with --worktree). */
  base?: "fresh" | "here";
  /** `--name N`: the tree's name (with --worktree). */
  treeName?: string;
  /** Start in a new window of the user's terminal instead of this one. */
  newWindow?: true;
  /** `-c` / `-r [ref]` in front of the account name: continue a session of this folder (src/session-ref.ts). */
  pick?: ContinuePick;
  /** `-p` in front of the account name: one headless turn (src/commands/headless.ts). */
  print?: HeadlessArgs;
  /** `--project P`: start in this stored project, in its main member unless `--repo` names another (projects 2.2). */
  project?: string;
  /** `--repo R`: the member (or, without `--project`, the folder) to start in. */
  repo?: string;
  /** `--reach R`, repeatable: further members of the start's project it reaches (projects 2.3, J6). */
  reach?: string[];
}

export interface HeadlessArgs {
  /** The prompt, or `-` to read it from stdin. */
  prompt: string;
  format: PrintFormat;
  /** `-c` / `-r <ref>`: the turn continues a session; there is no picker without a keyboard. */
  pick?: { mode: "continue" | "resume"; ref?: string };
  idempotencyKey?: string;
}

/**
 * `run -p <prompt|-> [account] [-c | -r <ref>] [--output-format F] [--idempotency-key K]`,
 * read only when `-p` (or `-c`/`-r` with a `-p`) leads, so `run work -p …` stays
 * Claude's own `-p`. `-p` takes the next word as the prompt unless it is a flag;
 * then the first plain word is the prompt and the next the account. Null: not headless.
 */
export function parseHeadless(args: readonly string[]): { print: HeadlessArgs; account?: string } | null {
  const end = args.indexOf("--");
  const lead = end < 0 ? [...args] : args.slice(0, end);
  const first = lead[0];
  if (!(first === "-p" || ((first === "-c" || first === "-r") && lead.includes("-p")))) return null;
  // No tool flags: a headless run keeps the default mode, never one outside the bridge's list (S-D4).
  if (end >= 0) throw new Error("run -p takes no tool flags after --: a headless run keeps the default permission mode");
  let prompt: string | undefined;
  let account: string | undefined;
  let format: PrintFormat = "text";
  let pick: HeadlessArgs["pick"];
  let idempotencyKey: string | undefined;
  const plain = (t: string | undefined): t is string => t !== undefined && (t === "-" || !t.startsWith("-"));
  for (let i = 0; i < lead.length; i++) {
    const t = lead[i]!;
    if (t === "-p") {
      if (prompt === undefined && plain(lead[i + 1])) prompt = lead[++i];
    } else if (t === "-c" || t === "-r") {
      if (pick) throw new Error("give one of -c and -r");
      pick = { mode: t === "-c" ? "continue" : "resume" };
      if (t === "-r") {
        const ref = lead[i + 1];
        if (ref === undefined || ref.startsWith("-")) throw new Error("-r needs a session with -p: there is no picker without a keyboard (agent-nexus run -p <prompt> -r <session>)");
        pick.ref = ref;
        i++;
      }
    } else if (t === "--output-format") {
      const v = lead[++i];
      if (!PRINT_FORMATS.includes(v as PrintFormat)) throw new Error("--output-format is text, json or stream-json");
      format = v as PrintFormat;
    } else if (t === "--idempotency-key") {
      const v = lead[++i];
      if (!v || v.startsWith("-")) throw new Error("--idempotency-key needs a value");
      idempotencyKey = v;
    } else if (t.startsWith("-") && t !== "-") {
      throw new Error(`run -p does not take ${t}`);
    } else if (prompt === undefined) prompt = t;
    else if (account === undefined) account = t;
    else throw new Error("run -p takes one account");
  }
  if (prompt === undefined) throw new Error("run -p needs a prompt (or - to read it from stdin)");
  if (pick?.mode === "continue" && account !== undefined) throw new Error("-c looks across accounts and providers; the session decides both, so no account is named");
  if (pick && idempotencyKey !== undefined) throw new Error("--idempotency-key is for a start; -c and -r start nothing new");
  const print: HeadlessArgs = { prompt, format, ...(pick ? { pick } : {}), ...(idempotencyKey !== undefined ? { idempotencyKey } : {}) };
  return account === undefined ? { print } : { print, account };
}

export function parseRun(rest: string[]): RunArgs {
  const args = [...rest];
  // Everything after a bare `--` belongs to the provider binary, so our own
  // flags are only looked for before it.
  const own = (flag: string) => {
    const end = args.indexOf("--");
    const i = args.indexOf(flag);
    return i >= 0 && (end < 0 || i < end) ? i : -1;
  };
  let providerId: ProviderId = "claude";
  const pi = own("--provider");
  const providerNamed = pi >= 0;
  if (pi >= 0) {
    providerId = resolveProviderValue(args[pi + 1]);
    args.splice(pi, 2);
  }
  let cwd: string | undefined;
  const ci = own("--cwd");
  if (ci >= 0) {
    cwd = args[ci + 1];
    if (!cwd) throw new Error("--cwd needs a folder");
    args.splice(ci, 2);
  }
  const where: Pick<RunArgs, "project" | "repo"> = {};
  for (const flag of ["--project", "--repo"] as const) {
    const i = own(flag);
    if (i < 0) continue;
    const v = args[i + 1];
    if (!v || v === "--") throw new Error(`${flag} needs a value`);
    where[flag === "--project" ? "project" : "repo"] = v;
    args.splice(i, 2);
  }
  if (where.repo !== undefined && cwd !== undefined) throw new Error("--repo and --cwd both name the folder: give one");
  const reach: string[] = [];
  for (let i = own("--reach"); i >= 0; i = own("--reach")) {
    const v = args[i + 1];
    if (!v || v === "--" || v.startsWith("--")) throw new Error("--reach needs a value");
    reach.push(v);
    args.splice(i, 2);
  }
  const reached = reach.length ? { reach } : {};
  const choice: Pick<RunArgs, "model" | "effort" | "advisor"> = {};
  for (const flag of ["--model", "--effort", "--advisor"] as const) {
    const i = own(flag);
    if (i < 0) continue;
    const v = args[i + 1];
    if (!v || v === "--") throw new Error(`${flag} needs a value`);
    choice[flag === "--model" ? "model" : flag === "--effort" ? "effort" : "advisor"] = v;
    args.splice(i, 2);
  }
  const tree: Pick<RunArgs, "base" | "treeName"> = {};
  for (const flag of ["--base", "--name"] as const) {
    const i = own(flag);
    if (i < 0) continue;
    const v = args[i + 1];
    if (!v || v === "--") throw new Error(`${flag} needs a value`);
    if (flag === "--base") {
      if (v !== "fresh" && v !== "here") throw new Error("--base is fresh or here");
      tree.base = v;
    } else tree.treeName = v;
    args.splice(i, 2);
  }
  const switches: Pick<RunArgs, "tmux" | "force" | "worktree" | "noWorktree" | "newWindow"> = {};
  for (const [flag, key] of [["--tmux", "tmux"], ["--force", "force"], ["--worktree", "worktree"], ["--no-worktree", "noWorktree"], ["--new-window", "newWindow"]] as const) {
    const i = own(flag);
    if (i >= 0) {
      switches[key] = true;
      args.splice(i, 1);
    }
  }
  const headless = parseHeadless(args);
  if (headless) {
    if (switches.tmux || switches.worktree || switches.noWorktree || switches.newWindow || tree.base !== undefined || tree.treeName !== undefined) {
      throw new Error("run -p runs one turn in this process, here; --tmux, --worktree, --no-worktree, --base, --name and --new-window do not apply");
    }
    if (headless.print.pick && providerNamed) throw new Error("-c and -r look across accounts and providers; the session decides both, so --provider does not apply");
    if (where.project !== undefined || where.repo !== undefined || reach.length) throw new Error("run -p runs one turn here; --project, --repo and --reach apply to an interactive start");
    const parsed: RunArgs = { providerId, args: [], print: headless.print, ...(headless.account !== undefined ? { name: headless.account } : {}), ...(cwd !== undefined ? { cwd } : {}) };
    return { ...parsed, ...choice, ...(switches.force ? { force: true } : {}) };
  }
  const pick = parseContinueFlags(args);
  if (pick) {
    if (switches.worktree || switches.noWorktree || switches.newWindow || tree.base !== undefined || tree.treeName !== undefined) {
      throw new Error("-c and -r continue where the session ran; --worktree, --no-worktree, --base, --name and --new-window do not apply");
    }
    if (where.project !== undefined || where.repo !== undefined || reach.length) throw new Error("-c and -r continue where the session ran, in its project, with its reach; --project, --repo and --reach do not apply");
    if (providerNamed) throw new Error("-c and -r look across accounts and providers; the session decides both, so --provider does not apply");
    const parsed: RunArgs = { providerId, args: pick.passthrough ?? [], ...(cwd !== undefined ? { cwd } : {}) };
    const { passthrough: _p, ...own } = pick;
    return { ...parsed, ...choice, ...switches, pick: own };
  }
  // The separator is ours: the binary would read everything after its own `--`
  // as prompt text, so `run work -- --resume` must reach it as `--resume`.
  const end = args.indexOf("--");
  if (end >= 0) args.splice(end, 1);
  const name = args.shift();
  if ((tree.base !== undefined || tree.treeName !== undefined) && !switches.worktree) throw new Error("--base and --name need --worktree");
  if (switches.worktree && switches.noWorktree) throw new Error("--worktree and --no-worktree cannot both be given");
  const parsed: RunArgs = cwd === undefined ? { providerId, name, args } : { providerId, name, args, cwd };
  return { ...parsed, ...choice, ...tree, ...switches, ...where, ...reached };
}
