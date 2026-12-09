// Shared fixture for the owner-questions tests (step 3.4): temp repositories only, never the person's own.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

/** The fixture file, found by walking up from the compiled test (the suite runs from dist-test/). */
export function fixtureText(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const f = path.join(dir, "tests", "fixtures", "owner-questions", "owner-questions.md");
    if (fs.existsSync(f)) return fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
    dir = path.dirname(dir);
  }
  throw new Error("owner-questions fixture not found");
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function tmp(prefix: string): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/** A repository on `main` with `agents/owner-questions.md` (the fixture unless `text` says otherwise) committed. */
export function makeRepo(text: string | null = fixtureText(), name = "repo"): string {
  const dir = path.join(tmp("oq-"), name);
  fs.mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  if (text !== null) {
    fs.mkdirSync(path.join(dir, "agents"));
    fs.writeFileSync(path.join(dir, "agents", "owner-questions.md"), text);
  }
  fs.writeFileSync(path.join(dir, "README.md"), "x\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

export function project(name: string, ...repos: string[]) {
  return { id: `p-${name}`, name, revision: 1, members: repos.map((p, i) => ({ kind: "repo" as const, path: p, remote: null, main: i === 0 })), pinned: false, archived: false, order: 0, createdAt: "" };
}
