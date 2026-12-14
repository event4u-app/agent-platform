// A start in a process of its own that holds at a named engine call until the test kills it
// (road-to-two-environments-side-by-side 1.4). Started by tests/cut-real-engine.test.ts through
// child_process.fork; never part of the product. The engine is the real DockerEngine; only its
// calls are watched: at the hold point no docker command runs, so where the start is cut off does
// not depend on timing.
//
//   node cut-runner.js <hold> <cwd> <home> <root> -- <agent-environment args…>
//
// <hold> is one of HOLDS below. On reaching it the runner sends { held, args } over IPC and waits
// for ever; the test then sends SIGKILL. A hold that `runs` (1.5) lets the real command start: it
// sends { running, pid } as the command is spawned, and the test kills the runner while that command
// is held running by the test itself (a lock it holds), so the command outlives the runner. A hold
// that also `gates` waits for the test's { go } first, so the test can take its lock before the
// command begins.
import { callerFrom } from "../src/caller.js";
import { main, realDeps } from "../src/cli.js";
import { DockerEngine, type Engine } from "../src/engine.js";

interface Hold {
  at: (args: readonly string[]) => boolean;
  /** Hold after the call answered (true) or before it runs (false). */
  after: boolean;
  /** 1.5: the call runs on the real engine; the runner says so with its pid and is killed while it runs. */
  runs?: boolean;
  /** With `runs`: before the call, { held, args } and a wait for the test's { go }. */
  gates?: boolean;
}

const copyBatch = (args: readonly string[]): boolean => args.some((a) => a.startsWith("SET FOREIGN_KEY_CHECKS=0;"));

export const HOLDS: Record<string, Hold> = {
  // Inside the create act: the containers were made, the act is not recorded as finished.
  create: { at: (a) => a[0] === "compose" && a.includes("up") && a.includes("--no-start"), after: true },
  // Inside the MariaDB copy: the database exists and is empty, the copy is marked as begun.
  copy: { at: copyBatch, after: false },
  // Right after the copy: the rows are in, the mark is still on the record.
  copied: { at: copyBatch, after: true },
  // 1.5: the MariaDB copy runs, once the test said go (it locks the template's table first, so the copy waits on it).
  "copy-running": { at: copyBatch, after: false, runs: true, gates: true },
  // 1.5: the template build (`docker compose run` of the seed) runs; the seed waits on a lock the test holds.
  "build-running": { at: (a) => a[0] === "compose" && a.includes("run") && a.includes("-e"), after: false, runs: true },
};

async function holdHere(name: string, args: readonly string[]): Promise<never> {
  process.send?.({ held: name, args });
  // Kept alive until the test kills this process.
  setInterval(() => undefined, 60_000);
  return new Promise<never>(() => undefined);
}

function holding(inner: Engine, name: string, hold: Hold): Engine {
  return {
    async run(args, opts) {
      if (hold.at(args) && hold.runs) {
        if (hold.gates) {
          process.send?.({ held: name, args });
          await new Promise<void>((res) => process.on("message", (m) => (m as { go?: boolean }).go && res()));
        }
        return inner.run(args, {
          ...opts,
          started: (pid) => {
            opts?.started?.(pid);
            process.send?.({ running: name, pid, args });
          },
        });
      }
      if (hold.at(args) && !hold.after) return holdHere(name, args);
      const r = await inner.run(args, opts);
      if (hold.at(args) && hold.after) {
        // Held only after a call that did its work: a failed one is reported, so the test never kills a start that did not get there.
        if (r.code !== 0) process.send?.({ failed: name, args, code: r.code, stderr: r.stderr });
        else return holdHere(name, args);
      }
      return r;
    },
  };
}

const [name, cwd, home, root, sep, ...args] = process.argv.slice(2);
const hold = HOLDS[name ?? ""];
if (!hold || !cwd || !home || !root || sep !== "--") {
  process.stderr.write(`cut-runner: usage: <${Object.keys(HOLDS).join("|")}> <cwd> <home> <root> -- <args…>\n`);
  process.exit(2);
}
const env = { EVENT4U_ENVIRONMENT_HOME: home, HOME: root };
const io = { env, tty: false, out: (s: string) => void process.stdout.write(s), err: (s: string) => void process.stderr.write(s) };
const real = realDeps(io);
const deps = { ...real, cwd, engine: holding(new DockerEngine(), name as string, hold), caller: callerFrom({}, { agent: null }), spawnDetached: (a: string[]) => (a[0] === "__supervise" ? null : real.spawnDetached(a)) };
const code = await main(args, io, deps);
process.send?.({ ended: code });
process.exit(code);
