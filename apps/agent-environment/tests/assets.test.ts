// Which commit the built assets come from (road-to-an-environment-that-says-what-it-runs 1.4).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { parseMarker } from "../src/assets.js";
import type { CheckAnswer } from "../src/probe.js";
import { cli, type Fixture, fixture, MANIFEST } from "./helpers.js";

const withVite = (f: Fixture): void => {
  f.engine.model.services.vite = { image: "node:22-alpine" };
};

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

const WITH_MARKER = `${MANIFEST}dev_servers:\n  assets: { repository: main, paths: [resources/js], services: [vite], marker: /build/marker.json }\n`;

test("1.4: parseMarker reads JSON or key=value, keeps only a commit and a time", () => {
  assert.deepEqual(parseMarker('{"commit":"ABCDEF1234567","builtAt":"2026-12-12T08:00:00Z","token":"x"}'), { commit: "abcdef1234567", builtAt: "2026-12-12T08:00:00Z" });
  assert.deepEqual(parseMarker("sha=abcdef1\ntime=2026-12-12T08:00:00Z\n"), { commit: "abcdef1", builtAt: "2026-12-12T08:00:00Z" });
  assert.deepEqual(parseMarker('{"commit":"not a sha; rm -rf"}'), { commit: null, builtAt: null });
  assert.equal(parseMarker("<html>hello</html>"), null);
  assert.equal(parseMarker('{"commit":"abcdef1","builtAt":"2026-12-12 (SECRET=x)"}')?.builtAt, null, "only an ISO time is kept from the body");
});

for (const [name, current] of [["the tree's HEAD", true], ["an older commit", false]] as const) {
  test(`1.4: built assets from ${name} are read through the gateway and shown`, async (t) => {
    const f = fixture(t, WITH_MARKER);
    withVite(f);
    f.engine.databases.add("shop_template");
    fs.rmSync(path.join(f.main, ".git"), { recursive: true, force: true });
    git(f.main, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(f.main, ".gitignore"), ".env\n");
    git(f.main, "add", "-A");
    git(f.main, "commit", "-q", "-m", "first");
    const head = git(f.main, "rev-parse", "HEAD");
    const commit = current ? head.slice(0, 12) : "0123456789ab";
    const asked: string[] = [];
    const check = async (url: string): Promise<CheckAnswer> => {
      asked.push(new URL(url).pathname);
      return { status: 200, location: null, body: JSON.stringify({ commit, builtAt: "2026-12-12T08:00:00Z" }), detail: "HTTP 200" };
    };
    const r = await cli(f, ["up", "--json"], { check });
    assert.equal(r.code, 0, r.stderr + r.stdout);
    assert.deepEqual(asked, ["/build/marker.json"]);
    const st = (await cli(f, ["status", "shop.main", "--json"])).json().environment;
    const a = st.assets.find((x: { switch: string }) => x.switch === "assets");
    assert.equal(a.state, "built");
    assert.equal(a.commit, commit);
    assert.equal(a.current, current);
    assert.equal(a.head, head);
    assert.match((await cli(f, ["status", "shop.main"])).stdout, current ? /assets {5}assets \(built\): built from / : /the assets are older than the tree/);
  });
}

test("1.4: a dev server in watch is never read and a change there never restarts anything", async (t) => {
  const f = fixture(t, WITH_MARKER);
  withVite(f);
  f.engine.databases.add("shop_template");
  const asked: string[] = [];
  const check = async (url: string): Promise<CheckAnswer> => {
    asked.push(url);
    return { status: 200, location: null, body: "{}", detail: "HTTP 200" };
  };
  const r = await cli(f, ["up", "--switch", "assets=watch", "--json"], { check });
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.deepEqual(asked, [], "no marker is read in watch");
  const ups = f.engine.count((a) => a[0] === "compose" && a.includes("up") && a.includes("-d"));
  fs.mkdirSync(path.join(f.main, "resources", "js"), { recursive: true });
  for (let i = 0; i < 3; i++) {
    fs.writeFileSync(path.join(f.main, "resources", "js", "app.js"), `console.log(${i});\n`);
    await cli(f, ["status", "shop.main", "--json"], { check });
  }
  assert.equal(f.engine.count((a) => a[0] === "compose" && a.includes("up") && a.includes("-d")), ups, "reading never restarts");
  const a = (await cli(f, ["status", "shop.main", "--json"])).json().environment.assets.find((x: { switch: string }) => x.switch === "assets");
  assert.equal(a.state, "watch");
  assert.match(a.detail, /never restarts/);
});
