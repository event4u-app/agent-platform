// Moved with src/agy-keychain.ts from both products (their tests/agy-keychain.test.ts
// keep testing the vendored copy, plus the doctor check this package does not hold).
// Fake deps only: no `security` call, no real keychain, no real home.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  agyKeychainPath,
  agyPasswordService,
  ensureAgyKeychain,
} from "../src/agy-keychain.ts";

const HOME = "/Users/u/.agent-switch/antigravity/work/config";
const KC = agyKeychainPath(HOME);
const SVC = agyPasswordService(HOME);

function fake(opts = {}) {
  const store = new Map();
  if (opts.stored !== undefined) store.set(SVC, opts.stored);
  const kc = { password: opts.kcPassword === undefined ? null : opts.kcPassword };
  const calls = [];
  const deps = {
    platform: "darwin",
    exists: (p) => p === KC && kc.password !== null,
    mkdir: () => {},
    security: (args) => {
      calls.push(args);
      const [cmd] = args;
      if (cmd === "create-keychain") {
        kc.password = args[2];
        return true;
      }
      if (cmd === "unlock-keychain") return kc.password !== null && args[2] === kc.password;
      if (cmd === "set-keychain-password") {
        if (opts.setPasswordFails || kc.password === null || args[2] !== kc.password) return false;
        kc.password = args[4];
        return true;
      }
      return true;
    },
    getStored: (s) => store.get(s) ?? null,
    store: (s, v) => {
      if (opts.storeFails) return false;
      store.set(s, v);
      return true;
    },
    randomPassword: () => opts.pw ?? "a".repeat(64),
  };
  return { deps, calls, store, kc };
}

const cmds = (f) => f.calls.map((c) => c[0]);

test("agyPasswordService is stable, per-profile and agent-switch namespaced", () => {
  assert.match(SVC, /^agent-switch\.agy\.[0-9a-f]{16}$/);
  assert.equal(agyPasswordService(HOME), SVC);
  assert.notEqual(agyPasswordService("/Users/u/.agent-switch/antigravity/other/config"), SVC);
});

test("new profile: random password is stored in the login keychain before the keychain is created with it", () => {
  const f = fake({ pw: "N".repeat(64) });
  ensureAgyKeychain(HOME, f.deps);
  assert.equal(f.store.get(SVC), "N".repeat(64));
  assert.deepEqual(f.calls[0], ["create-keychain", "-p", "N".repeat(64), KC]);
  assert.ok(f.calls.some((c) => c[0] === "unlock-keychain" && c[2] === "N".repeat(64)));
  assert.ok(!f.calls.some((c) => c[0] === "unlock-keychain" && c[2] === ""));
});

test("new profile: if the password cannot be stored, fall back to the empty password", () => {
  const f = fake({ storeFails: true });
  ensureAgyKeychain(HOME, f.deps);
  assert.deepEqual(f.calls[0], ["create-keychain", "-p", "", KC]);
  assert.equal(f.kc.password, "");
});

test("keychain file missing but a password stored: recreate with the stored password", () => {
  const f = fake({ stored: "S".repeat(64) });
  ensureAgyKeychain(HOME, f.deps);
  assert.deepEqual(f.calls[0], ["create-keychain", "-p", "S".repeat(64), KC]);
});

test("existing protected profile: unlocks with the stored password, no create, no migration", () => {
  const f = fake({ kcPassword: "P".repeat(64), stored: "P".repeat(64) });
  ensureAgyKeychain(HOME, f.deps);
  assert.ok(!cmds(f).includes("create-keychain"));
  assert.ok(!cmds(f).includes("set-keychain-password"));
  assert.ok(f.calls.some((c) => c[0] === "unlock-keychain" && c[2] === "P".repeat(64)));
});

test("existing empty-password profile: migrates — stores first, then changes the password, then unlocks with it", () => {
  const f = fake({ kcPassword: "", pw: "M".repeat(64) });
  ensureAgyKeychain(HOME, f.deps);
  assert.equal(f.kc.password, "M".repeat(64));
  assert.equal(f.store.get(SVC), "M".repeat(64));
  const setIdx = cmds(f).indexOf("set-keychain-password");
  assert.deepEqual(f.calls[setIdx], ["set-keychain-password", "-o", "", "-p", "M".repeat(64), KC]);
  assert.ok(f.calls.slice(setIdx).some((c) => c[0] === "unlock-keychain" && c[2] === "M".repeat(64)));
});

test("migration: the keychain is not changed when the password cannot be stored", () => {
  const f = fake({ kcPassword: "", storeFails: true });
  ensureAgyKeychain(HOME, f.deps);
  assert.equal(f.kc.password, "");
  assert.ok(!cmds(f).includes("set-keychain-password"));
  assert.ok(f.calls.some((c) => c[0] === "unlock-keychain" && c[2] === ""));
});

test("migration: skipped when the empty password does not unlock (unknown password — never touched)", () => {
  const f = fake({ kcPassword: "user-chosen" });
  ensureAgyKeychain(HOME, f.deps);
  assert.equal(f.kc.password, "user-chosen");
  assert.ok(!cmds(f).includes("set-keychain-password"));
  assert.ok(!cmds(f).includes("create-keychain"));
  assert.equal(f.store.has(SVC), false);
});

test("migration: a failed set-keychain-password keeps the empty password usable", () => {
  const f = fake({ kcPassword: "", setPasswordFails: true });
  ensureAgyKeychain(HOME, f.deps);
  assert.equal(f.kc.password, "");
  // The keychain still ends up unlocked with the old password.
  assert.equal(f.calls.filter((c) => c[0] === "unlock-keychain").at(-1)?.[2], "");
});

test("half-finished migration (stored, keychain still empty) is completed on the next run", () => {
  const f = fake({ kcPassword: "", stored: "H".repeat(64) });
  ensureAgyKeychain(HOME, f.deps);
  assert.equal(f.kc.password, "H".repeat(64));
  assert.ok(f.calls.some((c) => c[0] === "set-keychain-password" && c[2] === "" && c[4] === "H".repeat(64)));
});

test("never throws when a dependency throws", () => {
  const f = fake();
  f.deps.security = () => {
    throw new Error("boom");
  };
  assert.doesNotThrow(() => ensureAgyKeychain(HOME, f.deps));
});

test("off macOS it does nothing", () => {
  const f = fake();
  ensureAgyKeychain(HOME, { ...f.deps, platform: "linux" });
  assert.equal(f.calls.length, 0);
});

