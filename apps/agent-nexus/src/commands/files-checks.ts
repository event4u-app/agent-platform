/**
 * `agent-nexus files checks [approve|revoke|run]` — the approved checks after a move
 * (road-to-a-project-tree-that-keeps-its-references R10, step 4.3; store ../files/checks.ts).
 *
 *   files checks [--root DIR] [--json]                       list what is approved
 *   files checks approve --root DIR --command TEXT [--json]  approve exactly TEXT for DIR
 *   files checks revoke --root DIR [--command TEXT] [--json] remove one, or all of DIR
 *   files checks run --root DIR [--root DIR…] [--json]       run them now (phase "before"), to try a command
 *
 * Refusals: `{ok:false,error,message}` with --json, exit 2.
 */

import { approveCheck, checksFile, listChecks, revokeCheck, runChecks } from "../files/checks.js";
import { FileRefused } from "../files/paths.js";
import { ROOT } from "../profiles.js";

const USAGE = [
  "usage: agent-nexus files checks [--root DIR] [--json]",
  "       agent-nexus files checks approve --root DIR --command TEXT [--json]",
  "       agent-nexus files checks revoke --root DIR [--command TEXT] [--json]",
  "       agent-nexus files checks run --root DIR [--root DIR…] [--json]",
].join("\n");

class Usage extends Error {}

interface Args {
  sub: string[];
  roots: string[];
  command?: string;
  json: boolean;
}

/** Pure. A value may start with `-` (a command often does); `--root` repeats. */
export function parseChecksArgs(argv: readonly string[]): Args {
  const out: Args = { sub: [], roots: [], json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--root" || a === "--command") {
      if (i + 1 >= argv.length) throw new Usage(`${a} needs a value`);
      const v = argv[++i];
      if (a === "--root") out.roots.push(v);
      else if (out.command !== undefined) throw new Usage("--command is given once");
      else out.command = v;
    } else if (a.startsWith("--")) throw new Usage(`unknown option ${a}`);
    else out.sub.push(a);
  }
  return out;
}

export async function cmdFileChecks(argv: readonly string[], json: boolean, opts: { file?: string } = {}): Promise<void> {
  const file = opts.file ?? checksFile(ROOT);
  let asJson = json;
  const say = (value: unknown, text: string) => console.log(asJson ? JSON.stringify(value) : text);
  const fail = (error: string, message: string) => {
    if (asJson) console.log(JSON.stringify({ ok: false, error, message }));
    else console.error(`error: ${message}`);
    process.exitCode = 2;
  };
  try {
    const a = parseChecksArgs(argv);
    asJson = asJson || a.json;
    const [action, ...extra] = a.sub;
    if (extra.length) throw new Usage(USAGE);
    const oneRoot = (): string => {
      if (a.roots.length !== 1) throw new Usage(`--root is needed once\n${USAGE}`);
      return a.roots[0];
    };
    switch (action) {
      case undefined: {
        if (a.command !== undefined || a.roots.length > 1) throw new Usage(USAGE);
        const approved = listChecks(file, a.roots[0]);
        return say({ schema: 1, approved }, approved.map((c) => `${c.root}  ${c.command}`).join("\n") || "No checks are approved.");
      }
      case "approve": {
        const root = oneRoot();
        if (a.command === undefined) throw new Usage(`--command is needed\n${USAGE}`);
        const c = approveCheck(file, root, a.command);
        return say({ ok: true, ...c }, `Approved for ${c.root}:\n  ${c.command}\nIt runs exactly as written; a changed command needs a new approval.`);
      }
      case "revoke": {
        const root = oneRoot();
        const removed = revokeCheck(file, root, a.command);
        return say({ ok: true, removed }, `Removed ${removed} ${removed === 1 ? "check" : "checks"}.`);
      }
      case "run": {
        if (a.roots.length === 0 || a.command !== undefined) throw new Usage(`--root is needed\n${USAGE}`);
        const results = runChecks(file, a.roots, { phase: "before" });
        if (results.some((r) => !r.ok)) process.exitCode = 1;
        return say(
          { ok: results.every((r) => r.ok), results },
          results
            .map((r) => `${r.ok ? "passed" : r.timedOut ? "timed out" : `failed (exit ${r.exitCode ?? "none"})`}: ${r.command}  [${r.root}]${r.ok || !r.output ? "" : `\n${r.output}`}`)
            .join("\n") || "No checks are approved for these roots.",
        );
      }
      default:
        throw new Usage(USAGE);
    }
  } catch (err) {
    if (err instanceof FileRefused) return fail(err.code, err.message);
    if (err instanceof Usage) return fail("usage", err.message);
    throw err;
  }
}
