// road-to-one-session-behind-every-door 5.3 / 5.4: `agent-nexus chat` is a client
// of the contract. It takes a session through the agent SDK copy and the shared
// ref rules, and imports nothing from the bridge, so a change to the bridge's
// insides cannot reach it except through a contract line.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

function repoRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, "src", "index.ts"))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error("repo root (src/index.ts) not found");
}

/** Every module specifier a file imports, statically, dynamically or re-exported. CRLF-safe. */
export function specifiers(source: string): string[] {
  const text = source.replace(/\r\n/g, "\n");
  return [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g)].map((m) => m[1]!);
}

/** A specifier that names a bridge module: a `bridge` path segment, or a file called `bridge`. */
export function isBridge(spec: string): boolean {
  return /(^|[\\/.])bridge([\\/.]|$)/.test(spec);
}

const FILES = ["src/commands/chat.ts", "src/chat-view.ts"];

test("the chat command and its helper import nothing from the bridge", () => {
  const root = repoRoot();
  for (const f of FILES) {
    const specs = specifiers(fs.readFileSync(path.join(root, f), "utf8"));
    assert.ok(specs.length > 0, f);
    assert.deepEqual(specs.filter(isBridge), [], `${f} imports bridge internals`);
  }
});

test("the chat command reaches the session through the SDK copy only", () => {
  const root = repoRoot();
  const all = FILES.flatMap((f) => specifiers(fs.readFileSync(path.join(root, f), "utf8")));
  assert.ok(all.includes("../vendor/agent-sdk/index.js"));
  assert.ok(all.includes("./vendor/agent-sdk/index.js"));
  // Not the bridge's other doors either: no lease, inbox, hosted-window or launch code.
  assert.deepEqual(all.filter((s) => /\/(host|launches|hooks|sessions|library)(\/|\.js$)/.test(s)), []);
});

test("the import check sees a planted bridge import, static, type-only, dynamic and re-exported", () => {
  for (const planted of [
    'import { x } from "../bridge/claude-bridge.js";',
    'import type { Y } from "../bridge/pending.js";',
    'const m = await import("../commands/bridge.js");',
    'export * from "../bridge/inbox.js";',
    "import { z } from '../../src/bridge/inbox.js';",
  ]) {
    assert.equal(specifiers(planted).filter(isBridge).length, 1, planted);
  }
  assert.equal(specifiers('import { a } from "../vendor/agent-sdk/index.js";\r\nimport b from "node:fs";').filter(isBridge).length, 0);
});
