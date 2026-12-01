import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const W = await import("../src/ownership.js");
const O = await import("../src/other-product.js");

const root = () => fs.mkdtempSync(path.join(os.tmpdir(), "asw-owner-"));
const put = (dir: string, file: string, value: unknown) => fs.writeFileSync(path.join(dir, file), typeof value === "string" ? value : JSON.stringify(value));

test("no owner record and no replace: nothing is fenced", () => {
  const r = root();
  assert.equal(W.readOwner(r), null);
  assert.equal(W.fenceRefusal(r), null);
});

test("an owner record of Agent Switch fences nothing: beside it, Agent Nexus does the switching (O7)", () => {
  const r = root();
  put(r, W.OWNER_FILE, { v: 1, product: O.OTHER.npm, generation: 3, command: "/x/index.js", service: O.OTHER.label, autostart: O.OTHER.bundleId, since: "2026-11-30T00:00:00Z" });
  assert.equal(W.fenceRefusal(r), null);
});

test("an owner record of an unknown product fences this one, in the words the app recognises", () => {
  const r = root();
  put(r, W.OWNER_FILE, { v: 1, product: "@example/other", generation: 3, command: "/x/index.js", service: "x", autostart: "x", since: "2026-11-30T00:00:00Z" });
  const msg = W.fenceRefusal(r)!;
  assert.match(msg, /^@example\/other is installed for this user/);
  assert.ok(msg.includes(path.join(r, W.OWNER_FILE)), msg);
  assert.ok(msg.includes(`npx ${O.SELF.npm} replace`), "names the way to change product");
  assert.match(msg, /Nothing was changed/);
});

test("an owner record of this product fences nothing", () => {
  const r = root();
  put(r, W.OWNER_FILE, { v: 1, product: O.SELF.npm, generation: 1, command: null, service: O.SELF.label, autostart: O.SELF.bundleId, since: "x" });
  assert.equal(W.fenceRefusal(r), null);
});

test("a replace in progress fences both products and names recovery", () => {
  const r = root();
  put(r, W.INTENT_FILE, { v: 1, id: "a1", from: O.OTHER.npm, to: O.SELF.npm, steps: [] });
  const msg = W.fenceRefusal(r)!;
  assert.match(msg, /replace of .* is in progress/);
  assert.ok(msg.includes(`npx ${O.SELF.npm} replace --recover`), "M4: the npx command of the target, which works at every step");
});

test("an owner record that cannot be read refuses instead of guessing", () => {
  const r = root();
  put(r, W.OWNER_FILE, "{not json");
  assert.equal(W.readOwner(r), "unreadable");
  assert.match(W.fenceRefusal(r)!, /Cannot verify ownership of .*owner\.json/);
});

test("claiming records this product as the one owner of folder, command, service and autostart", () => {
  const r = root();
  W.claimOwner(r, "/opt/x/dist/index.js", () => "2026-11-30T10:00:00.000Z");
  const rec = W.readOwner(r);
  assert.deepEqual(rec, { v: 1, product: O.SELF.npm, generation: 1, command: "/opt/x/dist/index.js", service: O.SELF.label, autostart: O.SELF.bundleId, since: "2026-11-30T10:00:00.000Z" });
  assert.equal((fs.statSync(path.join(r, W.OWNER_FILE)).mode & 0o777).toString(8), process.platform === "win32" ? (fs.statSync(path.join(r, W.OWNER_FILE)).mode & 0o777).toString(8) : "600");
});

test("claiming again keeps the generation, the first date and members this product does not know", () => {
  const r = root();
  put(r, W.OWNER_FILE, { v: 1, product: O.SELF.npm, generation: 4, command: "/old", service: O.SELF.label, autostart: O.SELF.bundleId, since: "first", later: { kept: true } });
  W.claimOwner(r, "/new", () => "second");
  const raw = JSON.parse(fs.readFileSync(path.join(r, W.OWNER_FILE), "utf8"));
  assert.equal(raw.generation, 4);
  assert.equal(raw.since, "first");
  assert.equal(raw.command, "/new");
  assert.deepEqual(raw.later, { kept: true });
});

test("claiming takes the record over from Agent Switch, as a new owner", () => {
  const r = root();
  put(r, W.OWNER_FILE, { v: 1, product: O.OTHER.npm, generation: 2, command: "/theirs", service: O.OTHER.label, autostart: O.OTHER.bundleId, since: "x" });
  W.claimOwner(r, "/mine", () => "2026-12-01T00:00:00Z");
  const rec = JSON.parse(fs.readFileSync(path.join(r, W.OWNER_FILE), "utf8"));
  assert.deepEqual([rec.product, rec.generation, rec.command, rec.service, rec.autostart, rec.since], [O.SELF.npm, 3, "/mine", O.SELF.label, O.SELF.bundleId, "2026-12-01T00:00:00Z"]);
});

test("claiming never takes the record from an unknown product", () => {
  const r = root();
  const theirs = { v: 1, product: "@example/other", generation: 2, command: "/theirs", service: "x", autostart: "x", since: "x" };
  put(r, W.OWNER_FILE, theirs);
  assert.throws(() => W.claimOwner(r, "/mine"), /belongs to/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r, W.OWNER_FILE), "utf8")), theirs);
});

test("a replace committed to this product no longer fences it, and still fences the other", () => {
  const r = root();
  put(r, W.OWNER_FILE, { v: 1, product: O.SELF.npm, generation: 3, command: "/mine", service: O.SELF.label, autostart: O.SELF.bundleId, since: "x" });
  put(r, W.INTENT_FILE, { v: 1, id: "a1", from: O.OTHER.npm, to: O.SELF.npm, done: ["source-service", "commit"] });
  assert.equal(W.fenceRefusal(r), null);
  put(r, W.INTENT_FILE, { v: 1, id: "a1", from: O.OTHER.npm, to: O.SELF.npm, done: ["source-service"] });
  assert.match(W.fenceRefusal(r)!, /in progress/, "before the commit it fences");
});

test("gap: an intent record that cannot be read fences, and names how to remove it", () => {
  const r = root();
  put(r, W.INTENT_FILE, "{torn");
  assert.match(W.fenceRefusal(r)!, /cannot be read[\s\S]*replace --abort --force/);
});

test("H2: the first claim never leaves a half record: a failed write leaves no owner.json", () => {
  const r = root();
  // The side file cannot be written: as with a full disk, the write fails.
  fs.mkdirSync(path.join(r, `${W.OWNER_FILE}.${process.pid}.new`));
  assert.throws(() => W.claimOwner(r, "/mine"));
  assert.equal(fs.existsSync(path.join(r, W.OWNER_FILE)), false);
});

test("H2: an unreadable owner record names the way out", () => {
  const r = root();
  put(r, W.OWNER_FILE, "");
  assert.match(W.fenceRefusal(r)!, /delete that file and run `agent-nexus activate`/);
});

test("gap: creating a record is exclusive: an existing one is never overwritten", () => {
  const r = root();
  const file = path.join(r, "x.json");
  assert.equal(W.createWhole(file, "first"), true);
  assert.equal(W.createWhole(file, "second"), false);
  assert.equal(fs.readFileSync(file, "utf8"), "first");
});

test("two first claims at once: the second sees the first's record and does not overwrite it", () => {
  const r = root();
  put(r, W.OWNER_FILE, { v: 1, product: "@example/other", generation: 1, command: "/theirs", service: "x", autostart: "x", since: "x" });
  assert.throws(() => W.claimOwner(r, "/mine"), /belongs to/);
});
