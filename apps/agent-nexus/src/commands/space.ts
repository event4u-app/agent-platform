/**
 * `agent-nexus space <sub> … [--json]`: the window's way to Agent Space (src/space.ts). Each sub-command
 * is one `agent-space … --json` call; its JSON is printed as it came. Without agent-space, `status`
 * says so and every other sub-command exits non-zero with the install line; nothing else in Nexus
 * depends on it. Entry text is printed for the person who asked, never logged or stored.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { callSpace, SPACE_CONTRACT, SPACE_INSTALL, spaceArgs, spaceStatus, type Unavailable } from "../space.js";

type Flags = Record<string, string | boolean | undefined>;

/** Exit codes of their own: 2 a usage error, 5 Agent Space not installed or not available. Others are agent-space's. */
const USAGE = 2;
const UNAVAILABLE = 5;
const BODY_CAP = 1024 * 1024;
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const VAULT = /^[a-z0-9][a-z0-9-]{0,39}$/;
const HAND_AS = ["note", "knowledge", "todo"];
const TAINTS = ["session", "mail", "chat"];
/** The sha256 of an entry's content, as a `hand` preview gives it (`entry_hash`). */
const SHA256 = /^[0-9a-f]{64}$/;

const USAGE_LINE = "usage: agent-nexus space status | list [--kind k] [--state s] [--zone z] [--vault v] [--unhanded] [--handed-to <path>] | show <id> | add --kind <k> --title <t> [--body-file - | --body <t>] [--project id] [--taint session|mail|chat] | done <id> | drop <id> | hand <id> --repo <path> --as note|knowledge|todo [--confirm [--if-hash <sha256>]]   (each takes --vault <v> and --json)";

/** Per sub-command: how many words follow it (0 or the id) and the options it takes, besides --json. */
const SUBS: Readonly<Record<string, { id: boolean; values: readonly string[]; switches: readonly string[] }>> = {
  status: { id: false, values: [], switches: [] },
  list: { id: false, values: ["kind", "state", "zone", "vault", "handed-to"], switches: ["unhanded"] },
  show: { id: true, values: ["vault"], switches: [] },
  add: { id: false, values: ["kind", "title", "body", "body-file", "project", "vault", "taint"], switches: [] },
  done: { id: true, values: ["vault"], switches: [] },
  drop: { id: true, values: ["vault"], switches: [] },
  hand: { id: true, values: ["repo", "as", "vault", "if-hash"], switches: ["confirm"] },
};

class Usage extends Error {}

function emit(json: boolean, data: Record<string, unknown>, human: string, toErr = false): void {
  if (json) process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  else if (human) (toErr ? process.stderr : process.stdout).write(human);
}

const UNAVAILABLE_TEXT: Record<Unavailable, string> = {
  timeout: "it did not answer within 10 s",
  failed: "it failed to run",
  "not-json": "it answered with something that is not its JSON",
  contract: "it speaks a different contract version; update Agent Nexus or Agent Space",
};

function absent(json: boolean): void {
  emit(json, { contract: SPACE_CONTRACT, installed: false, install: SPACE_INSTALL, error: { reason: "not-installed", message: "Agent Space is not installed" } }, `error: Agent Space is not installed. Install it with: ${SPACE_INSTALL}\n`, true);
  process.exitCode = UNAVAILABLE;
}

function unavailable(json: boolean, reason: Unavailable): void {
  const message = `Agent Space is not available: ${UNAVAILABLE_TEXT[reason]}`;
  emit(json, { contract: SPACE_CONTRACT, installed: true, error: { reason, message } }, `error: ${message}\n`, true);
  process.exitCode = UNAVAILABLE;
}

function value(flags: Flags, name: string): string | undefined {
  const v = flags[name];
  if (v === undefined && !(name in flags)) return undefined;
  // As agent-space: an option is never another option's value.
  if (typeof v !== "string" || v === "" || v.startsWith("--")) throw new Usage(`--${name} needs a value`);
  return v;
}

/** The agent-space arguments and stdin of one sub-command; a Usage error before any call. */
function plan(sub: string, positional: readonly string[], flags: Flags): { args: string[]; input?: string } {
  const spec = SUBS[sub];
  if (!spec) throw new Usage(sub ? `unknown space command "${sub}"` : "a space command is needed");
  for (const name of Object.keys(flags)) {
    if (name !== "json" && !spec.values.includes(name) && !spec.switches.includes(name)) throw new Usage(`space ${sub} takes no --${name}`);
  }
  for (const name of spec.switches) if (name in flags && flags[name] !== true) throw new Usage(`--${name} takes no value`);
  const words = positional.slice(1);
  if (words.length !== (spec.id ? 1 : 0)) throw new Usage(spec.id ? `space ${sub} needs one entry id` : `space ${sub} takes no ${JSON.stringify(words[0])}`);
  const id = words[0];
  if (id !== undefined && !ID.test(id)) throw new Usage(`"${id}" is no entry id`);

  const values: Record<string, string> = {};
  let input: string | undefined;
  for (const name of spec.values) {
    const v = value(flags, name);
    if (v === undefined) continue;
    if (name === "vault" && !VAULT.test(v)) throw new Usage(`"${v}" is no vault name`);
    if (name === "as" && !HAND_AS.includes(v)) throw new Usage("--as is note, knowledge or todo");
    if (name === "body-file" && v !== "-") throw new Usage("--body-file takes - (the body on stdin)");
    // The preview's entry_hash: agent-space writes nothing if the entry changed since (exit 3).
    if (name === "if-hash" && !SHA256.test(v)) throw new Usage("--if-hash is the 64 lowercase hex digits of a preview's entry_hash");
    if (name === "if-hash" && flags.confirm !== true) throw new Usage("--if-hash goes with --confirm");
    if (name === "body" || name === "body-file") continue;
    // Text taken from a session, mail or chat carries its mark into Space (D11).
    if (name === "taint") {
      if (!TAINTS.includes(v)) throw new Usage(`--taint is ${TAINTS.join(", ")}`);
      values.set = `taint=${v}`;
      continue;
    }
    // A path is the caller's: agent-space runs in a neutral folder, so it gets the absolute one.
    values[name] = name === "repo" || name === "handed-to" ? path.resolve(v) : v;
  }
  if (sub === "add") {
    for (const need of ["kind", "title"]) if (values[need] === undefined) throw new Usage(`space add needs --${need}`);
    const inline = value(flags, "body");
    const file = value(flags, "body-file");
    if (inline !== undefined && file !== undefined) throw new Usage("give --body or --body-file -, not both");
    input = file !== undefined ? readStdin() : inline;
    // The body always travels on stdin, never in agent-space's argv.
    if (input !== undefined) values["body-file"] = "-";
    return { args: spaceArgs(sub, [], values), input };
  }
  if (sub === "hand" && values.repo === undefined) throw new Usage("space hand needs --repo <path>");
  if (sub === "hand" && values.as === undefined) throw new Usage("space hand needs --as note|knowledge|todo");
  return { args: spaceArgs(sub, id === undefined ? [] : [id], values, spec.switches.filter((s) => flags[s] === true)) };
}

function readStdin(): string {
  let text: string;
  try {
    text = fs.readFileSync(0, "utf8");
  } catch {
    throw new Usage("--body-file -: stdin could not be read");
  }
  if (Buffer.byteLength(text) > BODY_CAP) throw new Usage("the body is larger than 1 MiB");
  return text;
}

function human(sub: string, json: Record<string, unknown>): string {
  if (sub === "list") {
    const entries = Array.isArray(json.entries) ? (json.entries as Record<string, unknown>[]) : [];
    if (entries.length === 0) return "No entries.\n";
    return entries.map((e) => `${String(e.id)}  ${String(e.state).padEnd(7)}  ${String(e.kind).padEnd(9)}  ${String(e.title)}${e.due ? `  (due ${String(e.due)})` : ""}\n`).join("");
  }
  if (sub === "show") {
    const header = (json.header ?? {}) as Record<string, unknown>;
    return `${String(header.title ?? json.id)}\n\n${typeof json.body === "string" ? json.body : ""}${typeof json.body === "string" && !json.body.endsWith("\n") ? "\n" : ""}`;
  }
  if (sub === "add" || sub === "done" || sub === "drop") return `${String(json.id)}\n`;
  const { contract: _contract, ...rest } = json;
  return `${JSON.stringify(rest, null, 2)}\n`;
}

export function cmdSpace(positional: readonly string[], flags: Flags): void {
  const json = flags.json === true;
  const sub = positional[0] ?? "";
  if (sub === "status") {
    try {
      plan(sub, positional, flags);
    } catch (e) {
      return usage(json, e);
    }
    const s = spaceStatus();
    if (!s.installed) return emit(json, { contract: SPACE_CONTRACT, installed: false, install: SPACE_INSTALL }, `Agent Space is not installed. Install it with: ${SPACE_INSTALL}\n`);
    if ("unavailable" in s) return unavailable(json, s.unavailable);
    return emit(json, { contract: SPACE_CONTRACT, installed: true, version: s.version }, `Agent Space ${s.version ?? "(version unknown)"}\n`);
  }
  let call: { args: string[]; input?: string };
  try {
    call = plan(sub, positional, flags);
  } catch (e) {
    return usage(json, e);
  }
  const r = callSpace(call.args, call.input);
  if (r.kind === "absent") return absent(json);
  if (r.kind === "unavailable") return unavailable(json, r.reason);
  if (r.exit !== 0) {
    const err = (r.json.error ?? {}) as { message?: unknown };
    emit(json, r.json, `error: agent-space: ${typeof err.message === "string" ? err.message : `exit ${r.exit}`}\n`, true);
    process.exitCode = r.exit;
    return;
  }
  emit(json, r.json, human(sub, r.json));
}

function usage(json: boolean, e: unknown): void {
  if (!(e instanceof Usage)) throw e;
  emit(json, { contract: SPACE_CONTRACT, error: { reason: "usage", message: e.message } }, `error: ${e.message}\n${USAGE_LINE}\n`, true);
  process.exitCode = USAGE;
}
