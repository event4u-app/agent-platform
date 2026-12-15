/**
 * `anx`, the short front door (road-to-one-session-behind-every-door 1.1–1.4, OQ-S1
 * decided by the arena of 2026-12-15). Every short form is translated into a long
 * `agent-nexus` form that already exists, so the two cannot drift apart and the
 * front door never grows a command of its own (risk register: "a second command list").
 * The translation is pure; {@link runFrontDoor} does the I/O through injected deps.
 */

export type Hosting = "persistent" | "ephemeral";

export type FrontPlan =
  | { kind: "help" }
  | { kind: "long"; argv: string[] }
  /** Hosted (S-D2): `start` is the `host start … --json` line; without `bg` the terminal joins it. */
  | { kind: "start"; bg: boolean; start: string[] }
  /** No tmux: runs like `run`, in this window; `note` says so first. */
  | { kind: "here"; argv: string[]; note: string }
  | { kind: "refuse"; message: string };

/** Short verb → its long form; the words after it follow unchanged. */
const ALIASES: Readonly<Record<string, readonly string[]>> = {
  ls: ["host", "list"],
  attach: ["host", "attach"],
  logs: ["timeline"],
  end: ["host", "end"],
  chat: ["chat"],
};

/** `run`'s own continue, resume and headless flags: such a call goes to `run` whole. */
const RUN_FLAGS = new Set(["-c", "--continue", "-r", "--resume", "-p", "--print"]);
const VALUE_FLAGS = new Set(["--provider", "--model", "--effort"]);

const HERE_NOTE = "No tmux here: this session runs in this window and ends when the window closes.";

export const SHORT_HELP = `anx — Agent Nexus in the terminal: one session behind the app, the terminal and every other door.

  anx [prompt]              start a session in this folder, on the account its folder rule picks;
                            it is hosted, so it keeps running when you close the terminal
                            (without tmux, as on Windows, it runs in this window and ends with it)
  anx --bg [prompt]         start it hosted and come back to the prompt
      --provider P --model M --effort E   as for agent-nexus run
  anx -c                    continue the newest session of this folder
  anx -r [<session>]        resume one: a numbered picker, or the session named
  anx -p <prompt|->         one headless turn (--output-format text|json|stream-json)
  anx ls [--json]           the hosted sessions
  anx attach <session>      join one in this terminal; detaching leaves it running
  anx logs <session>        its history as events
  anx end <session>         end it, after asking; its transcript stays
  anx chat <session>|--new  a plain line view of one session
  anx app                   open the Agent Nexus app

A session is \`last\`, a unique prefix or a title. Every other command, and the full
options of these, are in agent-nexus help; anx is a short name for the same program.`;

/** Translate an `anx` command line. Pure. */
export function frontDoor(argv: string[], hosting: Hosting): FrontPlan {
  const [first, ...rest] = argv;
  if (first === "help" || first === "--help" || first === "-h") return { kind: "help" };
  if (first === "--version" || first === "-v" || first === "version") return { kind: "long", argv: ["--version"] };
  if (first === "app") return rest.length ? { kind: "refuse", message: "app takes nothing after it" } : { kind: "long", argv: ["gui"] };
  if (first === "stop") {
    // Reserved, so a later interrupt verb cannot change what `anx stop` means.
    return { kind: "refuse", message: "stop is not built yet: no command interrupts a hosted turn. To end the session: anx end <session>; to interrupt a turn: anx attach <session> and press Esc." };
  }
  if (first !== undefined && first in ALIASES) return { kind: "long", argv: [...ALIASES[first], ...rest] };

  const end = argv.indexOf("--");
  const own = end < 0 ? argv : argv.slice(0, end);
  if (own.some((a) => RUN_FLAGS.has(a))) {
    if (own.includes("--bg")) return { kind: "refuse", message: "--bg starts a new session; -c, -r and -p continue one or run one turn here" };
    return { kind: "long", argv: ["run", ...argv] };
  }

  let bg = false;
  const pass: string[] = [];
  const words: string[] = [];
  for (let i = 0; i < own.length; i++) {
    const a = own[i];
    if (a === "--bg") bg = true;
    else if (VALUE_FLAGS.has(a)) {
      const v = own[i + 1];
      if (v === undefined || v.startsWith("-")) return { kind: "refuse", message: `${a} needs a value` };
      pass.push(a, v);
      i++;
    } else if (a.startsWith("-")) {
      return { kind: "refuse", message: `unknown option ${a}; anx takes --provider, --model, --effort and --bg. Every other option is on the long form: agent-nexus run --help` };
    } else words.push(a);
  }
  if (end >= 0) words.push(...argv.slice(end + 1));
  const prompt = words.join(" ");

  if (hosting === "persistent") return { kind: "start", bg, start: ["host", "start", ...pass, ...(prompt ? ["--prompt", prompt] : []), "--json"] };
  if (bg) return { kind: "refuse", message: "--bg needs tmux to keep the session running without a window (Windows has none); start it in the app, or run anx without --bg" };
  return { kind: "here", argv: ["run", ...pass, ...(prompt ? ["--", prompt] : [])], note: HERE_NOTE };
}

export interface FrontDeps {
  /** Runs `agent-nexus <argv>` with stdout captured (stderr reaches the person). */
  startHosted(argv: string[]): { status: number | null; stdout: string };
  /** Runs `agent-nexus <argv>` in this process, as if typed. */
  runLong(argv: string[]): Promise<void>;
  print(line: string): void;
  warn(line: string): void;
  exit(code: number): void;
}

/** The hosted session's key from `host start --json` (its last JSON line), or null. Pure. */
export function startedKey(stdout: string): string | null {
  const line = stdout.trim().split(/\r?\n/).pop() ?? "";
  try {
    const s = JSON.parse(line) as { key?: unknown };
    return typeof s.key === "string" && s.key !== "" ? s.key : null;
  } catch {
    return null;
  }
}

export async function runFrontDoor(plan: FrontPlan, d: FrontDeps): Promise<void> {
  switch (plan.kind) {
    case "help":
      return d.print(SHORT_HELP);
    case "refuse":
      d.warn(`anx: ${plan.message}`);
      return d.exit(1);
    case "long":
      return d.runLong(plan.argv);
    case "here":
      d.warn(plan.note);
      return d.runLong(plan.argv);
    case "start": {
      const r = d.startHosted(plan.start);
      if (r.status !== 0) return d.exit(r.status ?? 1);
      const key = startedKey(r.stdout);
      if (!key) {
        d.warn("anx: the session started, but host start named no session; see it with: anx ls");
        return d.exit(1);
      }
      if (plan.bg) return d.print(`Started ${key}. It keeps running; join it with: anx attach ${key} · end it with: anx end ${key}`);
      return d.runLong(["host", "attach", key]);
    }
  }
}
