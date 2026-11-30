import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-pin-prop-"));
process.env.AGENT_SWITCH_HOME = home;
const { readPinAt, pinSignIn } = await import("../src/account-pin.js");
const { loginGate, judgeSignIn } = await import("../src/staged-login.js");
const { freshenToken } = await import("../src/token-freshen.js");

type Acct = { email: string; org: string | null; uuid: string };
const ACCOUNTS: Acct[] = ["a", "b", "c"].map((k) => ({ email: `${k}@example.com`, org: "org", uuid: `uuid-${k}` }));

/** mulberry32: a seeded generator, so a failing sequence can be replayed from its seed. */
function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One profile under random sign-ins, rebinds, restores and refreshes. The model
 * holds what Claude Code would: the stamp (which a rebind and a refresh may
 * rewrite to the borrowed account) and the account the credential belongs to.
 */
async function run(seed: number, steps: number): Promise<void> {
  const r = rng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const dir = path.join(home, `seed-${seed}`);
  fs.mkdirSync(path.join(dir, "config"), { recursive: true });
  const m = { stamp: ACCOUNTS[0] as Acct, cred: ACCOUNTS[0] as Acct, borrowing: null as string | null, lentTo: null as string | null, saved: ACCOUNTS[0] as Acct };
  let firstPin: string | null = null;
  const trace: string[] = [];

  for (let i = 0; i < steps; i++) {
    const op = pick(["sign-in", "sign-in", "rebind", "lend", "restore", "refresh"] as const);
    trace.push(op);
    if (op === "sign-in") {
      const staged = pick(ACCOUNTS);
      const gate = await loginGate(dir, {
        borrowing: () => m.borrowing,
        lentTo: () => m.lentTo,
        stamp: () => m.stamp,
        credentialAgreement: async (s) => (r() < 0.2 ? "unknown" : s.uuid === m.cred.uuid ? "agrees" : "disagrees"),
      });
      if (gate.kind === "judge" && judgeSignIn(gate.expected, staged, true) === "commit") {
        assert.equal(m.borrowing ?? m.lentTo, null, "no sign-in is committed while a rebind is live");
        pinSignIn(dir, staged);
        m.stamp = m.cred = staged;
      }
    } else if (op === "rebind" && !m.borrowing && !m.lentTo) {
      m.saved = m.stamp;
      m.borrowing = "other";
      m.stamp = m.cred = pick(ACCOUNTS);
    } else if (op === "lend" && !m.borrowing && !m.lentTo) {
      m.lentTo = "borrower";
    } else if (op === "restore") {
      if (m.borrowing) m.stamp = m.cred = m.saved;
      m.borrowing = m.lentTo = null;
    } else if (op === "refresh") {
      const after = r() < 0.3 ? pick(ACCOUNTS) : m.stamp;
      let spent = true;
      freshenToken(path.join(dir, "config"), {
        now: () => 0,
        readCredential: () => JSON.stringify({ claudeAiOauth: { expiresAt: spent ? 0 : 1e12 } }),
        readLastAttempt: () => -1e12,
        recordAttempt: () => undefined,
        runHealthCheck: () => ((spent = false), (m.stamp = after), true),
        cooldownMs: 0,
        bufferMs: 0,
        pinnedEmail: (cfg) => readPinAt(path.dirname(cfg))?.email ?? null,
        storeEmail: () => m.stamp.email,
      });
    }
    const pin = readPinAt(dir)?.email ?? null;
    if (firstPin === null) firstPin = pin;
    assert.equal(pin, firstPin, `seed ${seed}: the pin changed after ${trace.join(" → ")}`);
  }
}

test("property: random sign-ins, rebinds, restores and refreshes never change a profile's pin", async () => {
  for (let seed = 1; seed <= 200; seed++) await run(seed, 40);
});
