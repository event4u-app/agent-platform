import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Shared JSON goes through src/shared-json.ts (temp file + rename, read-modify-write under a lock).
 * This lint fails on a plain `fs.writeFileSync` under src/ outside the helper. A call whose target is a
 * temp path that the same file passes as the first argument to a renameSync (the tmp + rename pattern) passes. Every other call is listed
 * here with its count and the reason it is not a shared file. The list can only shrink: a higher count
 * or a new file fails, so a new writer uses the helper (or the tmp + rename pattern) instead of a row here.
 */
const ALLOWED: Record<string, { count: number; reason: string }> = {
  "cc-contract.ts": { count: 1, reason: "cache of the binary check, rebuilt on a miss; a torn file only costs one re-check" },
  "chat-hint.ts": { count: 1, reason: "writes a settings.json in a Claude config dir, not an agent-switch root file" },
  "commands/profiles.ts": { count: 5, reason: "profile creation: new files inside a profile dir being built (config, wrapper, copies, active-cli marker); not read by another process while built" },
  "config-transfer.ts": { count: 1, reason: "restores files into a Claude config dir being imported; confined to that dir" },
  "daemon.ts": { count: 1, reason: "the pidfile, taken once by the single daemon instance (O_EXCL logic around it)" },
  "desktop-settings.ts": { count: 1, reason: "merges into the Claude desktop app's own config, after a backup; not an agent-switch root file" },
  "follow.ts": { count: 2, reason: "the follow sync writes a profile file and its .pre-follow backup inside the Claude config dir" },
  "gui-launch.ts": { count: 1, reason: "downloads the GUI release asset to a path chosen by the caller; not shared JSON" },
  "handoff.ts": { count: 1, reason: "one brief per session id under the Claude config dir; single writer" },
  "hooks.ts": { count: 1, reason: "writes a settings.json in a Claude config dir, not an agent-switch root file" },
  "launchers.ts": { count: 1, reason: "agent-switch root file still written in place by a short-lived command; convert to the helper" },
  "mappings.ts": { count: 1, reason: "agent-switch root file still written in place by a short-lived command; convert to the helper" },
  "vendor/app-support/plain-dir.ts": { count: 1, reason: "writeConfined fills its own O_EXCL temp file through the descriptor and renames it over the name; the lint cannot see a temp path behind an fd" },
  "vendor/app-support/notify.ts": { count: 1, reason: "agent-switch root file still written in place by a short-lived command; convert to the helper" },
  "profiles.ts": { count: 5, reason: "profile layout work: first-run state seed, import marker, credential copies into a new config dir, layout marker; each runs once in a command that owns the profile" },
  "protection.ts": { count: 2, reason: "writes a settings.json in a Claude config dir, not an agent-switch root file" },
  "rebind.ts": { count: 1, reason: "injected writer for the credential rebind; targets files in the profile's config dir" },
  "service.ts": { count: 3, reason: "the service manifest and the launchd or systemd unit; written only by install and activate" },
  "sessions.ts": { count: 1, reason: "trash manifest inside a fresh trash dir this call just created" },
  "share.ts": { count: 2, reason: "share manifest inside a profile dir, and the empty placeholder for a shared file; both written by the share command only" },
  "shellenv.ts": { count: 2, reason: "the person's shell rc file; edited in place on purpose, after a backup" },
  "tmux.ts": { count: 2, reason: "agent-switch root file still written in place by a short-lived command; convert to the helper" },
  "token-freshen.ts": { count: 1, reason: "a timestamp stamp file in the Claude config dir; a torn read parses as 0" },
};

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      // Vendored libraries are skipped; app-support is this app's own code moved into a shared package (step 6.3), so its writes still count.
      if (e.name !== "vendor") out.push(...sourceFiles(p));
      else if (fs.existsSync(path.join(p, "app-support"))) out.push(...sourceFiles(path.join(p, "app-support")));
    } else if (e.name.endsWith(".ts") && e.name !== "shared-json.ts") out.push(p);
  }
  return out;
}

/** The first argument of each `writeFileSync(` call in `text` (whitespace before the parenthesis allowed). */
function writeTargets(text: string, fn = "writeFileSync"): string[] {
  const out: string[] = [];
  const re = new RegExp(`${fn}\\s*\\(\\s*`, "g");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let depth = 0;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth--;
      else if (c === "," && depth === 0) break;
      if (depth < 0) break;
    }
    out.push(text.slice(start, i).trim());
  }
  return out;
}

/** fs.renameSync and the wrappers that retry it on Windows (replace.ts renameRetrying, shared-json.ts renameOver). */
const RENAMES = ["renameSync", "renameRetrying", "renameOver"];

/** How many `writeFileSync` calls in one source text are plain writes (not the tmp + rename pattern). */
function plainWrites(text: string): number {
  // The tmp + rename pattern: a temp-named target that this file also renames (the same expression),
  // with fs.renameSync or one of the repository's retrying wrappers around it.
  const renamed = new Set(RENAMES.flatMap((fn) => writeTargets(text, fn)));
  return writeTargets(text).filter((t) => !(renamed.has(t) && /^tmp\w*$|\.tmp\b|\btmp\b/.test(t))).length;
}

function offenders(): Map<string, number> {
  const found = new Map<string, number>();
  for (const file of sourceFiles(SRC)) {
    const plain = plainWrites(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
    if (plain) found.set(path.relative(SRC, file).split(path.sep).join("/"), plain);
  }
  return found;
}

test("writeTargets reads the first argument, also across lines", () => {
  assert.deepEqual(writeTargets('fs.writeFileSync(a, "x");\nfs.writeFileSync(\n  path.join(d, "y"),\n  z,\n);'), ["a", 'path.join(d, "y")']);
});

test("plainWrites: a space before the parenthesis is still a call; a tmp write passes only with its own rename", () => {
  assert.equal(plainWrites("fs.writeFileSync (shared, x);"), 1);
  assert.equal(plainWrites("fs.writeFileSync\n  (shared, x);"), 1);
  assert.equal(plainWrites("fs.writeFileSync(tmp, x);\nfs.renameSync(tmp, file);"), 0);
  assert.equal(plainWrites("fs.writeFileSync (tmp, x);\nfs.renameSync (tmp, file);"), 0);
  assert.equal(plainWrites("fs.writeFileSync(tmp, x);\nfs.renameSync(other, file);"), 1, "the rename moves a different file");
  assert.equal(plainWrites("fs.writeFileSync(`${f}.tmp`, x);\nfs.renameSync(a, b);"), 1);
  assert.equal(plainWrites("fs.writeFileSync(`${f}.tmp`, x);\nfs.renameSync(`${f}.tmp`, f);"), 0);
  assert.equal(plainWrites("fs.writeFileSync(tmp, x);\nrenameRetrying(tmp, file);"), 0, "the retrying wrapper is a rename too");
});

test("no plain fs.writeFileSync to a shared file outside src/shared-json.ts", () => {
  const found = offenders();
  const problems: string[] = [];
  for (const [file, count] of found) {
    const allowed = ALLOWED[file]?.count ?? 0;
    if (count > allowed) problems.push(`${file}: ${count} plain writeFileSync call(s), ${allowed} allowed; use writeJsonAtomic / updateJsonLocked from src/shared-json.ts or write a temp file and rename it`);
  }
  assert.deepEqual(problems, []);
});

test("the allowlist only shrinks: no entry is stale or too generous", () => {
  const found = offenders();
  const stale: string[] = [];
  for (const [file, { count, reason }] of Object.entries(ALLOWED)) {
    if (reason.trim() === "") stale.push(`${file}: no reason`);
    if ((found.get(file) ?? 0) < count) stale.push(`${file}: lists ${count}, has ${found.get(file) ?? 0}; lower the count`);
  }
  assert.deepEqual(stale, []);
});
