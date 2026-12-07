import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The CLI loads a command's module only when that command runs (roadmap
// road-to-a-cli-that-starts-in-budget-on-windows, step 1.2). Not a timing test:
// it records which dist/commands/*.js files a call loads, so a static
// `import … from "./commands/x.js"` added back to src/index.ts turns it red.
// The allowed sets are what each path reaches through its own imports today;
// a shorter list is fine, a longer one is the regression.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../dist/index.js");
const RECORDER = path.resolve(HERE, "../../scripts/measure-cli-load.mjs");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

type Loaded = { status: number | null; stderr: string; modules: { url: string; bytes: number }[] };

async function commandModules(args: string[]): Promise<string[]> {
  const { loadedModules } = await import(pathToFileURL(RECORDER).href);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-cli-load-"));
  try {
    const r: Loaded = loadedModules(CLI, args, { env: { AGENT_SWITCH_HOME: home }, input: "" });
    assert.equal(r.status, 0, r.stderr);
    return r.modules
      .map((m) => fileURLToPath(m.url))
      .filter((f) => path.basename(path.dirname(f)) === "commands" && path.basename(path.dirname(path.dirname(f))) === "dist")
      .map((f) => path.basename(f, ".js"))
      .sort();
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function assertWithin(loaded: string[], allowed: string[], call: string): void {
  const extra = loaded.filter((m) => !allowed.includes(m));
  assert.deepEqual(extra, [], `\`${call}\` loaded command modules it does not need: ${extra.join(", ")} — is one imported statically in src/index.ts?`);
}

test("`help` loads no command module but its own", gate, async () => {
  assertWithin(await commandModules(["help"]), ["help"], "help");
});

test("`--list --json` loads only the command modules its own path imports", gate, async () => {
  // cswap-list imports daemon.js, which reaches these two through its own imports.
  assertWithin(await commandModules(["--list", "--json"]), ["continue", "launches"], "--list --json");
});

test("`__hook-event` loads only the command modules its own path imports", gate, async () => {
  // commands/sessions.js and what it imports; nothing from the other families.
  const allowed = ["bridge", "changes", "continue", "diff", "launches", "library", "pr", "routing", "sessions", "shared", "shelf", "view", "workflows", "worktree-default", "worktrees"];
  assertWithin(await commandModules(["__hook-event"]), allowed, "__hook-event");
});
