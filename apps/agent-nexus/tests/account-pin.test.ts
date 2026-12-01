import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-pin-"));
process.env.AGENT_SWITCH_HOME = home;
const { readPinAt, pinSignIn, adoptPin, pinFileIn, matchesPin, pinByUser, pinnedElsewhere } = await import("../src/account-pin.js");
const { loginGate, judgeSignIn, commitStaged, idNamesAccount, accountIn } = await import("../src/staged-login.js");
const { identity, profileDir, configDir } = await import("../src/profiles.js");

const NOW = new Date("2026-11-29T10:00:00.000Z");
const A = { email: "a@example.com", org: "org-a", uuid: "uuid-a" };
const B = { email: "b@example.com", org: "org-a", uuid: "uuid-b" };

let n = 0;
function freshProfile(): string {
  const dir = path.join(home, "claude", `p${++n}`);
  fs.mkdirSync(path.join(dir, "config"), { recursive: true });
  return dir;
}

function stampInto(cfg: string, a: { email: string; org: string | null; uuid: string | null }): void {
  fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ theme: "dark", oauthAccount: { emailAddress: a.email, organizationUuid: a.org, accountUuid: a.uuid } }));
}

const gateDeps = (o: Partial<Parameters<typeof loginGate>[1]> = {}): Parameters<typeof loginGate>[1] => ({
  borrowing: () => null,
  lentTo: () => null,
  stamp: () => A,
  credentialAgreement: async () => "agrees",
  now: () => NOW,
  ...o,
});

test("account.json: names the account and carries no token material", () => {
  const dir = freshProfile();
  pinSignIn(dir, { ...A, accessToken: "sk-ant-oat-SECRET", refreshToken: "sk-ant-ort-SECRET" } as never, NOW);
  const text = fs.readFileSync(pinFileIn(dir), "utf8");
  assert.deepEqual(JSON.parse(text), { accountUuid: "uuid-a", email: "a@example.com", orgUuid: "org-a", pinnedAt: NOW.toISOString(), pinnedBy: "sign-in" });
  assert.doesNotMatch(text, /token|secret|sk-ant/i);
  assert.equal(path.dirname(pinFileIn(dir)), dir, "beside config/, not inside Claude Code's dir");
  if (process.platform !== "win32") assert.equal(fs.statSync(pinFileIn(dir)).mode & 0o777, 0o600);
});

test("account.json: a malformed pin reads as none", () => {
  const dir = freshProfile();
  fs.writeFileSync(pinFileIn(dir), "{ not json");
  assert.equal(readPinAt(dir), null);
  fs.writeFileSync(pinFileIn(dir), JSON.stringify({ email: "a@example.com", pinnedBy: "guess" }));
  assert.equal(readPinAt(dir), null);
});

test("pinSignIn never re-pins a profile to another account", () => {
  const dir = freshProfile();
  pinSignIn(dir, A, NOW);
  assert.throws(() => pinSignIn(dir, B, NOW), /refusing to re-pin/);
  assert.equal(readPinAt(dir)?.email, "a@example.com");
  assert.equal(pinSignIn(dir, { ...A, email: "A@Example.com" }, NOW)!.pinnedBy, "sign-in", "same account, other case");
});

test("adoptPin: only an unbound profile whose credential confirms the stamp, and only once", () => {
  const dir = freshProfile();
  assert.equal(adoptPin(dir, { stamp: A, credential: "unknown", bound: false }, NOW), null);
  assert.equal(adoptPin(dir, { stamp: A, credential: "disagrees", bound: false }, NOW), null);
  assert.equal(adoptPin(dir, { stamp: A, credential: "agrees", bound: true }, NOW), null);
  assert.equal(adoptPin(dir, { stamp: { email: null, org: null }, credential: "agrees", bound: false }, NOW), null);
  assert.equal(readPinAt(dir), null, "nothing written by a refused adoption");
  assert.equal(adoptPin(dir, { stamp: A, credential: "agrees", bound: false }, NOW)?.pinnedBy, "adopted");
  assert.equal(adoptPin(dir, { stamp: B, credential: "agrees", bound: false }, NOW), null, "one-time");
  assert.equal(readPinAt(dir)?.email, "a@example.com");
});

test("matchesPin: e-mail without case; uuid and org decide where both name one", () => {
  const pin = pinSignIn(freshProfile(), A, NOW)!;
  assert.equal(matchesPin(pin, { email: "A@EXAMPLE.com", org: null }), true);
  assert.equal(matchesPin(pin, { email: "a@example.com", org: "org-a", uuid: "uuid-x" }), false);
  assert.equal(matchesPin(pin, { email: "a@example.com", org: "org-x" }), false);
  assert.equal(matchesPin(pin, B), false);
});

test("loginGate: the pin decides, not the stamp — a borrowed stamp does not make the real account wrong", async () => {
  const dir = freshProfile();
  pinSignIn(dir, A, NOW);
  const gate = await loginGate(dir, gateDeps({ stamp: () => B }));
  assert.equal(gate.kind, "judge");
  if (gate.kind !== "judge") return;
  assert.equal(judgeSignIn(gate.expected, A, true), "commit");
  assert.equal(judgeSignIn(gate.expected, B, true), "wrong-account");
});

test("loginGate: a rebound profile is refused either way, with the profile to restore", async () => {
  const dir = freshProfile();
  pinSignIn(dir, A, NOW);
  assert.deepEqual(await loginGate(dir, gateDeps({ borrowing: () => "other" })), { kind: "bound", restore: path.basename(dir), lentTo: null, borrowing: "other" });
  assert.deepEqual(await loginGate(dir, gateDeps({ lentTo: () => "borrower" })), { kind: "bound", restore: "borrower", lentTo: "borrower", borrowing: null });
});

test("loginGate: unpinned and unbound adopts a confirmed stamp first", async () => {
  const dir = freshProfile();
  const gate = await loginGate(dir, gateDeps());
  assert.equal(gate.kind === "judge" && gate.pin?.pinnedBy, "adopted");
  assert.equal(readPinAt(dir)?.email, "a@example.com");
});

test("loginGate: an unconfirmed stamp is judged against but not adopted; a contradicted one is disputed", async () => {
  const dir = freshProfile();
  const unknown = await loginGate(dir, gateDeps({ credentialAgreement: async () => "unknown" }));
  assert.deepEqual(unknown, { kind: "judge", expected: A, pin: null });
  assert.equal(readPinAt(dir), null);
  const disputed = await loginGate(dir, gateDeps({ credentialAgreement: async () => "disagrees" }));
  assert.equal(disputed.kind, "stamp-disputed");
  assert.equal(readPinAt(dir), null);
});

test("loginGate: no pin and no stamp takes any account", async () => {
  const gate = await loginGate(freshProfile(), gateDeps({ stamp: () => ({ email: null, org: null }) }));
  assert.equal(gate.kind === "judge" && judgeSignIn(gate.expected, B, true), "commit");
});

test("judgeSignIn: another accountUuid is the wrong account", () => {
  assert.equal(judgeSignIn(A, { ...A, uuid: "uuid-x" }, true), "wrong-account");
});

test("idNamesAccount: a uuid against the stamp's uuid; an e-mail against its e-mail; otherwise unknown", () => {
  assert.equal(idNamesAccount("uuid-a", A), "agrees");
  assert.equal(idNamesAccount("uuid-b", A), "disagrees");
  assert.equal(idNamesAccount(null, A), "unknown");
  assert.equal(idNamesAccount("A@example.com", { email: "a@example.com", org: null }), "agrees");
  assert.equal(idNamesAccount("opaque", { email: "a@example.com", org: null }), "unknown");
});

test("identity(): the pin, the stamp only where there is none", () => {
  fs.mkdirSync(configDir("claude", "ident"), { recursive: true });
  stampInto(configDir("claude", "ident"), B);
  assert.equal(identity("claude", "ident"), "b@example.com");
  pinSignIn(profileDir("claude", "ident"), A, NOW);
  assert.equal(identity("claude", "ident"), "a@example.com");
});

test("accountIn reads Claude's accountUuid with the e-mail and org", () => {
  const dir = freshProfile();
  stampInto(path.join(dir, "config"), A);
  assert.deepEqual(accountIn("claude", path.join(dir, "config")), A);
});

function fakeStore(cred: string | null) {
  const calls: string[] = [];
  return {
    calls,
    store: {
      read: () => cred,
      readDefault: () => null,
      removeEntry: () => true,
      clearStale: () => void calls.push("clearStale"),
    },
  };
}

test("commitStaged: the new credential is written before the stale Keychain entry is cleared", () => {
  const dir = freshProfile();
  const staging = path.join(dir, "staging");
  fs.mkdirSync(staging);
  stampInto(staging, A);
  const target = path.join(dir, "config");
  const credFile = path.join(target, ".credentials.json");
  const f = fakeStore('{"claudeAiOauth":{}}');
  f.store.clearStale = () => void f.calls.push(`clearStale:${fs.existsSync(credFile)}`);
  commitStaged("claude", staging, target, f.store);
  assert.deepEqual(f.calls, ["clearStale:true"]);
});

test("commitStaged: a credential write that fails leaves the old Keychain entry alone", () => {
  const dir = freshProfile();
  const staging = path.join(dir, "staging");
  fs.mkdirSync(staging);
  const target = path.join(dir, "config");
  // A directory in the file's place makes the rename onto it fail.
  fs.mkdirSync(path.join(target, ".credentials.json", "x"), { recursive: true });
  const f = fakeStore('{"claudeAiOauth":{}}');
  assert.throws(() => commitStaged("claude", staging, target, f.store));
  assert.deepEqual(f.calls, [], "the old entry was not cleared");
  assert.deepEqual(fs.readdirSync(target).filter((e) => e.endsWith(".tmp")), [], "no temp file left behind");
});

test("2.2: a committed sign-in whose account names no e-mail is not pinned, and does not fail the sign-in", () => {
  const dir = freshProfile();
  assert.equal(pinSignIn(dir, { email: null, org: null, uuid: null } as any, NOW), null);
  assert.equal(readPinAt(dir), null);
});

test("loginGate: an unpinned profile never adopts an account another profile is pinned to", async () => {
  const dir = freshProfile();
  const gate = await loginGate(dir, gateDeps({ pinnedElsewhere: (a) => (a.email === A.email ? "owner" : null) }));
  assert.deepEqual(gate, { kind: "stamp-claimed", stamp: A, owner: "owner" });
  assert.equal(readPinAt(dir), null);
});

test("adoptPin: refuses a stamp another profile is pinned to", () => {
  const dir = freshProfile();
  assert.equal(adoptPin(dir, { stamp: A, credential: "agrees", bound: false, claimedBy: "owner" }, NOW), null);
  assert.equal(readPinAt(dir), null);
});

test("pinByUser: records the original account; a different one only with replace", () => {
  const dir = freshProfile();
  const pin = pinByUser(dir, { email: "orig@example.com", org: null }, { replace: false }, NOW);
  // Older readers know only "sign-in" and "adopted"; the user's hand is kept in `origin`.
  assert.equal(pin.pinnedBy, "adopted");
  assert.equal(pin.origin, "user");
  assert.equal(readPinAt(dir)?.origin, "user");
  assert.equal(readPinAt(dir)?.email, "orig@example.com");
  assert.throws(() => pinByUser(dir, { email: "other@example.com", org: null }, { replace: false }, NOW), /already pinned/);
  assert.equal(pinByUser(dir, { email: "other@example.com", org: null }, { replace: true }, NOW).email, "other@example.com");
});

test("a user pin keeps the original account while the store names another: login is judged against the pin", async () => {
  const dir = freshProfile();
  pinByUser(dir, { email: "orig@example.com", org: null }, { replace: false }, NOW);
  stampInto(path.join(dir, "config"), { email: A.email, org: A.org, uuid: A.uuid });
  const gate = await loginGate(dir, gateDeps());
  assert.equal(gate.kind, "judge");
  if (gate.kind !== "judge") return;
  assert.equal(judgeSignIn(gate.expected, A, true), "wrong-account");
  assert.equal(judgeSignIn(gate.expected, { email: "ORIG@example.com", org: "x", uuid: "y" }, true), "commit");
});

test("pinnedElsewhere: names the other profile pinned to an account, never the asking one", () => {
  const C = { email: "c-only@example.com", org: "org-c", uuid: "uuid-c" };
  const mine = freshProfile();
  const other = freshProfile();
  pinSignIn(other, C, NOW);
  assert.equal(pinnedElsewhere(mine, C), path.basename(other));
  assert.equal(pinnedElsewhere(other, C), null);
  assert.equal(pinnedElsewhere(mine, { ...C, uuid: "uuid-other" }), null);
});

test("pinByUser: the same account again keeps the pin as it is (uuid, org, pinnedBy)", () => {
  const dir = freshProfile();
  const signedIn = pinSignIn(dir, { email: "keep@example.com", org: "org-k", uuid: "uuid-k" }, NOW);
  const again = pinByUser(dir, { email: "KEEP@example.com", org: null }, { replace: false }, new Date("2026-12-01T00:00:00.000Z"));
  assert.deepEqual(again, signedIn);
  assert.deepEqual(readPinAt(dir), signedIn);
});

test("pinByUser: an account another profile is pinned to is refused unless replace says so", () => {
  const owner = freshProfile();
  pinSignIn(owner, { email: "taken@example.com", org: "org-t", uuid: "uuid-t" }, NOW);
  const dir = freshProfile();
  assert.throws(() => pinByUser(dir, { email: "taken@example.com", org: null }, { replace: false }, NOW), new RegExp(`already the account of ${path.basename(owner)}`));
  assert.equal(readPinAt(dir), null);
  assert.equal(pinByUser(dir, { email: "taken@example.com", org: null }, { replace: true }, NOW).email, "taken@example.com");
});

test("pinnedElsewhere: a user pin without uuid or org still claims a stamp that names them", () => {
  const owner = freshProfile();
  pinByUser(owner, { email: "bare@example.com", org: null }, { replace: false }, NOW);
  assert.equal(pinnedElsewhere(freshProfile(), { email: "bare@example.com", org: "org-x", uuid: "uuid-x" }), path.basename(owner));
});
