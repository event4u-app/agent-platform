// Generated from packages/agent-sdk by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * How the client reaches Agent Nexus: a runner runs `agent-nexus <args>` once
 * (`run`) or holds one process open and trades lines with it (`open`, the
 * bridge's stdin and stdout). The client never implements a session operation
 * itself; it only asks Nexus through a runner (road-to-one-session-behind-every-door
 * 5.4: no second implementation of the session core).
 *
 * `spawnRunner` (spawn.ts) is the default; `replayRunner` below plays recorded
 * output back, for tests and for clients written before a Nexus is installed.
 */

export interface RunResult {
  /** The exit code, or null when the process did not start or ended on a signal. */
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface Channel {
  /** The process's stdout, one entry per line, ending when the process ends. Read once. */
  lines: AsyncIterable<string>;
  /** Writes one line to its stdin (the newline is added). */
  write(line: string): void;
  /** Closes its stdin. */
  end(): void;
  /** Settles when the process has ended. */
  exited: Promise<{ code: number | null; stderr: string }>;
}

export interface RunOptions {
  /** Written to the process's stdin, which is then closed; absent: no stdin. */
  stdin?: string;
}

export interface Runner {
  run(args: readonly string[], options?: RunOptions): Promise<RunResult>;
  open(args: readonly string[]): Channel;
}

export interface Replay {
  /** `args.join(" ")` → what that run printed. A run not named here answers code 1. */
  runs?: Record<string, Partial<RunResult>>;
  /** `args.join(" ")` → the stdout lines that channel plays, in order. */
  streams?: Record<string, readonly string[]>;
}

export interface ReplayRunner extends Runner {
  /** Every `args` asked for, in order, as `args.join(" ")`. */
  readonly calls: string[];
  /** Every line written to an opened channel, by its `args.join(" ")`. */
  readonly written: Record<string, string[]>;
  /** What each run was handed on stdin, by its `args.join(" ")`. */
  readonly stdin: Record<string, string[]>;
}

/**
 * A runner that plays recorded output: each run answers its recorded result,
 * each channel plays its recorded lines and then ends with code 0. Writes are
 * kept in `written` and a run's stdin in `stdin`, not answered.
 */
export function replayRunner(replay: Replay): ReplayRunner {
  const calls: string[] = [];
  const written: Record<string, string[]> = {};
  const stdin: Record<string, string[]> = {};
  return {
    calls,
    written,
    stdin,
    async run(args, options) {
      const k = args.join(" ");
      calls.push(k);
      if (options?.stdin !== undefined) (stdin[k] ??= []).push(options.stdin);
      const r = replay.runs?.[k];
      if (!r) return { code: 1, stdout: "", stderr: `replay: no recorded run for "${k}"` };
      return { code: r.code ?? 0, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    },
    open(args) {
      const k = args.join(" ");
      calls.push(k);
      const lines = replay.streams?.[k];
      const sent = (written[k] ??= []);
      return {
        lines: (async function* () {
          for (const l of lines ?? []) yield l;
        })(),
        write: (line) => void sent.push(line),
        end: () => {},
        exited: Promise.resolve(lines ? { code: 0, stderr: "" } : { code: 1, stderr: `replay: no recorded stream for "${k}"` }),
      };
    },
  };
}
