import { test } from "node:test";
import assert from "node:assert/strict";

import { applyRepair, checkAccounts, planRepair, STASH_WARN_MS, type AccountsDeps } from "../src/accounts.js";
import { accountChecks } from "../src/doctor.js";
import type { AccountPin } from "../src/account-pin.js";
import type { ProviderId } from "../src/providers.js";

const NOW = Date.parse("2026-11-29T10:00:00.000Z");
const pin = (email: string): AccountPin => ({ accountUuid: null, email, orgUuid: null, pinnedAt: "2026-11-01T00:00:00.000Z", pinnedBy: "sign-in" });

interface Fixture {
  profiles: { provider: ProviderId; name: string; pin?: string; stamp?: string }[];
  /** borrower → the profile whose account it serves */
  bindings?: Record<string, string>;
  stashEnd?: Record<string, number>;
}

function deps(f: Fixture): AccountsDeps {
  const key = (p: ProviderId, n: string) => f.profiles.find((x) => x.provider === p && x.name === n);
  const bindings = () => f.bindings ?? {};
  return {
    profiles: () => f.profiles.map(({ provider, name }) => ({ provider, name })),
    pin: (p, n) => (key(p, n)?.pin ? pin(key(p, n)!.pin!) : null),
    stamp: (p, n) => key(p, n)?.stamp ?? null,
    borrowing: (n) => bindings()[n] ?? null,
    lentTo: (n) => Object.entries(bindings()).find(([, lender]) => lender === n)?.[0] ?? null,
    stashRefreshEnd: (n) => f.stashEnd?.[n] ?? null,
    now: () => NOW,
  };
}

const verdicts = (f: Fixture) => Object.fromEntries(checkAccounts(deps(f)).map((r) => [`${r.provider}/${r.name}`, r.label]));

test("accounts check: one verdict per profile, for every verdict", () => {
  const f: Fixture = {
    profiles: [
      { provider: "claude", name: "home", pin: "a@example.com", stamp: "a@example.com" },
      { provider: "claude", name: "work", pin: "w@example.com", stamp: "w@example.com" },
      { provider: "claude", name: "busy", pin: "b@example.com", stamp: "w@example.com" },
      { provider: "claude", name: "late", pin: "l@example.com", stamp: "x@example.com" },
      { provider: "claude", name: "lender2", pin: "x@example.com", stamp: "x@example.com" },
      { provider: "claude", name: "odd", pin: "o@example.com", stamp: "z@example.com" },
      { provider: "codex", name: "c1", pin: "c@example.com", stamp: "c@example.com" },
      { provider: "codex", name: "c2", stamp: "C@example.com" },
      { provider: "codex", name: "new", stamp: "n@example.com" },
      { provider: "antigravity", name: "g" },
    ],
    bindings: { busy: "work", late: "lender2" },
    stashEnd: { busy: NOW + 10 * STASH_WARN_MS, late: NOW + STASH_WARN_MS / 2 },
  };
  assert.deepEqual(verdicts(f), {
    "claude/home": "own",
    "claude/work": "lent to busy",
    "claude/busy": "serves work (lease)",
    "claude/late": "stash ends 2026-11-30",
    "claude/lender2": "lent to late",
    "claude/odd": "foreign account, no lease",
    "codex/c1": "shares an account with c2",
    "codex/c2": "shares an account with c1",
    "codex/new": "unpinned",
    "antigravity/g": "unknown",
  });
});

test("accounts check: rows name accounts by e-mail and never carry credential fields", () => {
  const rows = checkAccounts(deps({ profiles: [{ provider: "claude", name: "p", pin: "a@example.com", stamp: "a@example.com" }] }));
  assert.deepEqual(Object.keys(rows[0]).sort(), ["label", "name", "pinned", "provider", "stamped", "verdict"]);
  assert.doesNotMatch(JSON.stringify(rows), /token|secret|credential/i);
});

test("accounts check: the same e-mail under two providers is not shared", () => {
  const v = verdicts({
    profiles: [
      { provider: "claude", name: "a", pin: "a@example.com", stamp: "a@example.com" },
      { provider: "codex", name: "a", pin: "a@example.com", stamp: "a@example.com" },
    ],
  });
  assert.deepEqual(v, { "claude/a": "own", "codex/a": "own" });
});

test("accounts repair: a recorded binding plans its restore, once, from either side", () => {
  const f: Fixture = {
    profiles: [
      { provider: "claude", name: "work", pin: "w@example.com", stamp: "w@example.com" },
      { provider: "claude", name: "busy", pin: "b@example.com", stamp: "w@example.com" },
    ],
    bindings: { busy: "work" },
  };
  assert.deepEqual(planRepair(checkAccounts(deps(f))), { restores: ["busy"], signInAgain: [] });
});

test("accounts repair: a foreign stamp without a binding plans no write, only a sign-in", () => {
  const plan = planRepair(
    checkAccounts(
      deps({
        profiles: [
          { provider: "claude", name: "odd", pin: "o@example.com", stamp: "z@example.com" },
          { provider: "codex", name: "new", stamp: "n@example.com" },
        ],
      }),
    ),
  );
  assert.deepEqual(plan, { restores: [], signInAgain: [{ provider: "claude", name: "odd" }] }, "an unpinned profile is healthy; its next sign-in pins it");
});

test("accounts repair: applying restores only what was planned; a second run plans nothing", async () => {
  const f: Fixture = {
    profiles: [
      { provider: "claude", name: "work", pin: "w@example.com", stamp: "w@example.com" },
      { provider: "claude", name: "busy", pin: "b@example.com", stamp: "w@example.com" },
      { provider: "claude", name: "late", pin: "l@example.com", stamp: "x@example.com" },
      { provider: "claude", name: "x", pin: "x@example.com", stamp: "x@example.com" },
    ],
    bindings: { busy: "work", late: "x" },
  };
  const restored: string[] = [];
  const out = await applyRepair(planRepair(checkAccounts(deps(f))), async (profile) => {
    restored.push(profile);
    if (profile === "late") throw new Error("offline");
    delete f.bindings![profile];
    f.profiles.find((p) => p.name === profile)!.stamp = f.profiles.find((p) => p.name === profile)!.pin;
  });
  assert.deepEqual(restored, ["busy", "late"]);
  assert.deepEqual(out, [{ profile: "busy", ok: true }, { profile: "late", ok: false, error: "offline" }], "a refusal does not stop the rest");
  assert.deepEqual(planRepair(checkAccounts(deps(f))).restores, ["late"], "only the refused one is still planned");
  delete f.bindings!.late;
  f.profiles.find((p) => p.name === "late")!.stamp = "l@example.com";
  assert.deepEqual(planRepair(checkAccounts(deps(f))), { restores: [], signInAgain: [] });
});

test("doctor: every non-own account row is a finding; unpinned is info only", () => {
  const rows = checkAccounts(
    deps({
      profiles: [
        { provider: "claude", name: "home", pin: "a@example.com", stamp: "a@example.com" },
        { provider: "claude", name: "odd", pin: "o@example.com", stamp: "z@example.com" },
        { provider: "codex", name: "new", stamp: "n@example.com" },
        { provider: "claude", name: "work", pin: "w@example.com", stamp: "w@example.com" },
        { provider: "claude", name: "busy", pin: "b@example.com", stamp: "w@example.com" },
      ],
      bindings: { busy: "work" },
    }),
  );
  const checks = accountChecks(rows);
  assert.deepEqual(
    checks.map((c) => [c.id, c.status, c.fix]),
    [
      ["account-claude-odd", "warn", "agent-switch login odd"],
      ["account-codex-new", "info", "agent-switch login --provider codex new"],
      ["account-claude-work", "warn", "agent-switch accounts repair"],
      ["account-claude-busy", "warn", "agent-switch accounts repair"],
    ],
  );
});
