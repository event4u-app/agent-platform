import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const CLI = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../dist/index.js");

/** One Claude account with `sessions` sessions whose turns each ended on a signed-out login at `failedAt`. */
function home(sessions: number, failedAt: Date) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "asw-signout-"));
  const cfg = path.join(h, "claude", "work", "config");
  const proj = path.join(cfg, "projects", "-tmp-proj");
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "a@example.com", accountUuid: "u" } }));
  fs.mkdirSync(path.join(h, "events"));
  const lines: string[] = [];
  for (let k = 0; k < sessions; k++) {
    const id = `1111aaaa-0000-4000-8000-00000000000${k}`;
    const file = path.join(proj, `${id}.jsonl`);
    fs.writeFileSync(file, JSON.stringify({ type: "user", sessionId: id, cwd: "/tmp/proj", message: { role: "user", content: "hi" } }) + "\n");
    const t = new Date(failedAt.getTime() - 500 + k * 1000);
    fs.utimesSync(file, t, t);
    lines.push(JSON.stringify({ event: "StopFailure", sessionId: id, error: "authentication_failed", at: new Date(t.getTime() + 300).toISOString() }));
  }
  fs.writeFileSync(path.join(h, "events", "claude-work.jsonl"), lines.join("\n") + "\n");
  return h;
}

function signIn(h: string, at: Date) {
  fs.writeFileSync(path.join(h, "claude", "work", "account.json"), JSON.stringify({ accountUuid: "u", email: "a@example.com", orgUuid: null, pinnedAt: at.toISOString(), pinnedBy: "sign-in" }));
}

const signedOut = (h: string) =>
  (JSON.parse(execFileSync("node", [CLI, "needs", "--json"], { env: { ...process.env, AGENT_SWITCH_HOME: h, HOME: h }, encoding: "utf8" })).items as { kind: string; subject: string; what: string }[]).filter(
    (i) => i.kind === "signin" && i.what === "is signed out",
  );

test("sessions that hit the same signed-out login are one item, not one per session", { skip: !fs.existsSync(CLI) }, () => {
  const items = signedOut(home(2, new Date(Date.now() - 3_600_000)));
  assert.deepEqual(items.map((i) => i.subject), ["claude/work"]);
});

test("a sign-in after the failure answers it; a failure after the sign-in still waits", { skip: !fs.existsSync(CLI) }, () => {
  const failedAt = new Date(Date.now() - 3_600_000);
  const before = home(2, failedAt);
  signIn(before, new Date(failedAt.getTime() + 60_000));
  assert.deepEqual(signedOut(before), [], "signed in again since");
  const after = home(1, failedAt);
  signIn(after, new Date(failedAt.getTime() - 60_000));
  assert.equal(signedOut(after).length, 1, "signed out again after the last sign-in");
  const adopted = home(1, failedAt);
  fs.writeFileSync(path.join(adopted, "claude", "work", "account.json"), JSON.stringify({ accountUuid: "u", email: "a@example.com", orgUuid: null, pinnedAt: new Date().toISOString(), pinnedBy: "adopted" }));
  assert.equal(signedOut(adopted).length, 1, "an adopted pin is not a sign-in");
});
