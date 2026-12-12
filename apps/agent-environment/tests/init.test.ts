// `init`: reads repositories, proposes agent-environment.yml. Fixtures: tests/fixtures/shop and init-one-route (fake).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { init } from "../src/init.js";
import { loadManifest, parseManifest } from "../src/manifest.js";
import { APP_DIR, copyFixture, FIXTURES, json, run, snapshotFiles, tempDir, tempHome } from "./helpers.js";

const refusingGuard = () => ({ ok: false as const, store: "environment.manifest", reason: "secret-found" as const, findings: [{ rule: "x", kind: "token", line: 1, column: 1, confidence: "high" as const, masked: "<masked>" as const }] });
const passingGuard = (store: string) => ({ ok: true as const, store });
const base = (env: { EVENT4U_ENVIRONMENT_HOME: string }) => ({ env: env as never, falsePositive: [] as number[], guard: passingGuard });

function shop(t: { after: (fn: () => void) => void }): { root: string; api: string; web: string; home: string } {
  const root = copyFixture(t, "shop");
  return { root, api: path.join(root, "shop-api"), web: path.join(root, "shop-web"), home: tempHome(t) };
}

test("two repositories: roles and name come from the shared prefix; the proposal parses; nothing is written", (t) => {
  const s = shop(t);
  const before = snapshotFiles(s.root);
  const r = json(run(s.home, ["init", "--repo", s.api, "--repo", s.web, "--json"], { cwd: s.root }));
  assert.equal(r.contract, 1);
  assert.equal(r.name, "shop");
  assert.equal(r.written, false);
  assert.equal(r.target, path.join(s.api, "agent-environment.yml"));
  const parsed = parseManifest(r.yaml, s.api);
  assert.deepEqual(parsed.errors, []);
  const m = parsed.manifest!;
  assert.deepEqual(Object.keys(m.environment.repositories).sort(), ["api", "web"]);
  assert.deepEqual(m.environment.compose.map((c) => `${c.repository}:${c.path}`), ["api:compose.yaml", "web:compose.yaml"]);
  assert.deepEqual(m.environment.parts.api!.services, ["api", "worker", "db", "maps-api"]);
  assert.deepEqual(m.environment.parts.web!.services, ["web"]);
  assert.deepEqual(m.environment.secrets.keys, ["DB_PASSWORD", "MAIL_TOKEN"]);
  assert.equal(m.environment.data.class, "synthetic");
  assert.deepEqual(m.environment.values.map((v) => `${v.template.repository}:${v.template.path}`), ["api:.env.example", "web:.env.example"]);
  assert.deepEqual(r.read, ["api:.devcontainer/devcontainer.json", "api:.env.example", "api:compose.yaml", "api:composer.json", "web:.env.example", "web:compose.yaml", "web:package.json"]);
  assert.deepEqual(snapshotFiles(s.root), before);
  assert.equal(fs.existsSync(s.home), false);
});

test("every line has a source in `lines` and as a trailing comment; sources are <role>:<path>:<line>", (t) => {
  const s = shop(t);
  const r = json(run(s.home, ["init", "--repo", s.api, "--repo", s.web, "--json"], { cwd: s.root }));
  const text: string[] = r.yaml.replace(/\n$/, "").split("\n");
  assert.equal(r.lines.length, text.length);
  r.lines.forEach((l: { line: number; source: string | null }, i: number) => {
    assert.equal(l.line, i + 1);
    if (l.source === null) assert.doesNotMatch(text[i]!, /  # from /);
    else {
      assert.match(l.source, /^[a-z0-9_-]+:[^:]+:\d+$/);
      assert.ok(text[i]!.endsWith(`  # from ${l.source}`), text[i]);
    }
  });
  const src = (needle: string) => r.lines.find((l: { line: number }) => text[l.line - 1]!.includes(needle))?.source;
  assert.equal(src("- DB_PASSWORD"), "api:.env.example:4");
  assert.equal(src("- MAIL_TOKEN"), "api:.env.example:5");
  assert.equal(src("- maps-api"), "api:compose.yaml:32");
  const apiLine = r.lines.find((l: { line: number }) => /^ +- api  # from /.test(text[l.line - 1]!));
  assert.equal(apiLine?.source, "api:compose.yaml:3");
});

test("an override file is undecided, routes with two candidates are undecided, and the always-undecided ones are named", (t) => {
  const s = shop(t);
  const r = json(run(s.home, ["init", "--repo", s.api, "--repo", s.web, "--json"], { cwd: s.root }));
  const byKey = (k: string) => r.undecided.filter((u: { key: string }) => u.key === k);
  assert.deepEqual(byKey("environment.compose").map((u: { sources: string[] }) => u.sources), [["api:docker/compose.override.yaml:1"]]);
  assert.deepEqual(byKey("environment.entry.routes")[0].sources, ["api:compose.yaml:7", "web:compose.yaml:7"]);
  assert.equal(byKey("environment.data.class").length, 1);
  assert.equal(byKey("environment.parts").length, 1);
  assert.doesNotMatch(r.yaml, /^ {2}entry:/m);
  assert.doesNotMatch(r.yaml, /^ +- .*override.*  # from/m);
  assert.match(r.yaml, /# Undecided — init could not decide these:/);
  for (const u of r.undecided) assert.ok(r.yaml.includes(`# - ${u.key}: ${u.reason}`), u.key);
});

test("exactly one published non-database service becomes the route /", (t) => {
  const root = copyFixture(t, "init-one-route");
  const solo = path.join(root, "solo");
  const r = json(run(tempHome(t), ["init", "--repo", solo, "--json"], { cwd: root }));
  assert.equal(r.name, "solo");
  const m = parseManifest(r.yaml, solo).manifest!;
  assert.deepEqual(m.environment.entry.routes, { "/": { service: "web", port: 3000 } });
  assert.match(r.yaml, /"\/": web:3000  # from solo:compose\.yaml:5/);
  assert.equal(r.undecided.some((u: { key: string }) => u.key === "environment.entry.routes"), false);
  assert.deepEqual(m.environment.parts.solo!.services, ["web", "db"]);
});

test("role=dir syntax and the default repository (the current folder)", (t) => {
  const s = shop(t);
  const a = json(run(s.home, ["init", "--repo", `backend=${s.api}`, "--name", "shop", "--json"], { cwd: s.root }));
  assert.deepEqual(Object.keys(parseManifest(a.yaml, s.api).manifest!.environment.repositories), ["backend"]);
  assert.match(a.yaml, /^ {4}backend: \.$/m);
  const b = json(run(s.home, ["init", "--json"], { cwd: s.web }));
  assert.equal(b.target, path.join(s.web, "agent-environment.yml"));
  assert.equal(b.name, "shop-web");
  assert.deepEqual(parseManifest(b.yaml, s.web).errors, []);
});

test("a devcontainer-named override stays out of undecided; a repository without services is undecided", (t) => {
  const dir = tempDir(t);
  const repo = path.join(dir, "app");
  fs.mkdirSync(path.join(repo, ".devcontainer"), { recursive: true });
  fs.writeFileSync(path.join(repo, "compose.yaml"), "services:\n  app:\n    image: x\n");
  fs.writeFileSync(path.join(repo, "compose.dev.yaml"), "services:\n  tools:\n    image: y\n");
  fs.writeFileSync(path.join(repo, ".devcontainer", "devcontainer.json"), '{\n  // dev\n  "dockerComposeFile": ["../compose.yaml", "../compose.dev.yaml"],\n  "service": "app"\n}\n');
  const empty = path.join(dir, "docs");
  fs.mkdirSync(empty);
  fs.writeFileSync(path.join(empty, "package.json"), '{ "name": "docs" }\n');
  const r = init({ ...base({ EVENT4U_ENVIRONMENT_HOME: tempHome(t) }), cwd: dir, repos: [{ dir: repo }, { dir: empty }], write: false });
  assert.deepEqual(parseManifest(r.yaml, repo).manifest!.environment.compose.map((c) => c.path), ["compose.yaml", "compose.dev.yaml"]);
  assert.equal(r.undecided.some((u) => u.key === "environment.compose"), false);
  assert.match(r.yaml, /compose\.dev\.yaml  # from app:\.devcontainer\/devcontainer\.json:3/);
  const noSvc = r.undecided.find((u) => u.key === "environment.parts" && u.sources.includes("docs:package.json:1"));
  assert.ok(noSvc);
});

test("a service already in an earlier part is left out and undecided", (t) => {
  const dir = tempDir(t);
  for (const n of ["x-one", "x-two"]) {
    fs.mkdirSync(path.join(dir, n));
    fs.writeFileSync(path.join(dir, n, "compose.yaml"), `services:\n  shared:\n    image: a\n  only-${n}:\n    image: b\n`);
  }
  const r = init({ ...base({ EVENT4U_ENVIRONMENT_HOME: tempHome(t) }), cwd: dir, repos: [{ dir: path.join(dir, "x-one") }, { dir: path.join(dir, "x-two") }], write: false });
  const m = parseManifest(r.yaml, path.join(dir, "x-one")).manifest!;
  assert.deepEqual(m.environment.parts.one!.services, ["shared", "only-x-one"]);
  assert.deepEqual(m.environment.parts.two!.services, ["only-x-two"]);
  assert.deepEqual(r.undecided.find((u) => u.key === "environment.parts.two.services")?.sources, ["two:compose.yaml:2"]);
});

test("--into writes into the environment repository with relative paths that load back", (t) => {
  const s = shop(t);
  const envRepo = path.join(s.root, "shop-environment");
  fs.mkdirSync(envRepo);
  const r = json(run(s.home, ["init", "--repo", s.api, "--repo", s.web, "--into", envRepo, "--write", "--json"], { cwd: s.root }));
  assert.equal(r.written, true);
  assert.equal(r.target, path.join(envRepo, "agent-environment.yml"));
  assert.match(r.yaml, /^ {4}api: \.\.\/shop-api$/m);
  const m = loadManifest(r.target);
  assert.equal(m.environment.repositories.api, s.api);
  assert.equal(m.environment.repositories.web, s.web);
  assert.deepEqual(fs.readdirSync(envRepo), ["agent-environment.yml"]);
  assert.equal(fs.readFileSync(r.target, "utf8"), r.yaml);
  assert.equal(run(s.home, ["init", "--repo", s.api, "--into", path.join(s.root, "nope"), "--json"], { cwd: s.root }).status, 2);
});

test("--write without --into writes into the first repository", (t) => {
  const s = shop(t);
  const r = json(run(s.home, ["init", "--repo", s.api, "--repo", s.web, "--write", "--json"], { cwd: s.root }));
  assert.equal(r.written, true);
  assert.equal(fs.readFileSync(path.join(s.api, "agent-environment.yml"), "utf8"), r.yaml);
  assert.deepEqual(loadManifest(path.join(s.api, "agent-environment.yml")).name, "shop");
  assert.deepEqual(fs.readdirSync(s.api, { withFileTypes: true }).filter((e) => e.name.endsWith(".tmp")), []);
});

test("--write refuses an existing file and leaves it untouched", (t) => {
  const s = shop(t);
  const target = path.join(s.api, "agent-environment.yml");
  fs.writeFileSync(target, "mine\n");
  const out = run(s.home, ["init", "--repo", s.api, "--write", "--json"], { cwd: s.root });
  assert.equal(out.status, 2);
  assert.equal(json(out).error.exit, 2);
  assert.equal(fs.readFileSync(target, "utf8"), "mine\n");
});

test("a guard that refuses gives exit 4 and no file", (t) => {
  const s = shop(t);
  assert.throws(
    () => init({ ...base({ EVENT4U_ENVIRONMENT_HOME: s.home }), guard: refusingGuard, cwd: s.root, repos: [{ dir: s.api }], write: true }),
    (e: { exit?: number }) => e.exit === 4,
  );
  assert.equal(fs.existsSync(path.join(s.api, "agent-environment.yml")), false);
  assert.deepEqual(fs.readdirSync(s.api).filter((n) => n.endsWith(".tmp")), []);
});

test("a missing or non-folder repository is refused (exit 2); bad roles and names are usage errors", (t) => {
  const s = shop(t);
  assert.equal(run(s.home, ["init", "--repo", path.join(s.root, "nope"), "--json"], { cwd: s.root }).status, 2);
  assert.equal(run(s.home, ["init", "--repo", path.join(s.api, "compose.yaml"), "--json"], { cwd: s.root }).status, 2);
  assert.equal(run(s.home, ["init", "--repo", `Bad Role=${s.api}`, "--json"], { cwd: s.root }).status, 2);
  assert.equal(run(s.home, ["init", "--repo", `a=${s.api}`, "--repo", `a=${s.web}`, "--json"], { cwd: s.root }).status, 2);
  assert.equal(run(s.home, ["init", "--repo", s.api, "--name", "Not Valid", "--json"], { cwd: s.root }).status, 2);
});

test("no value of an env template reaches the output; only key names and lines do", (t) => {
  const root = copyFixture(t, "init-one-route");
  const solo = path.join(root, "solo");
  const hint = "Zx9qLm3vTb8RkW2yUc5NpH7aJd4eGf6sQ1wE";
  const pw = "Qp7Lk2Vn9Xr4Ts8Bm3Cj6Hd1Fg5Zw0Ya";
  fs.writeFileSync(path.join(solo, ".env.example"), `# fake\nSESSION_HINT=${hint}\nDB_PASSWORD=${pw}\n`);
  const r = init({ ...base({ EVENT4U_ENVIRONMENT_HOME: tempHome(t) }), cwd: root, repos: [{ dir: solo }], write: false });
  const all = JSON.stringify(r);
  assert.equal(all.includes(hint), false);
  assert.equal(all.includes(pw), false);
  assert.deepEqual(parseManifest(r.yaml, solo).manifest!.environment.secrets.keys, ["DB_PASSWORD"]);
  assert.match(r.yaml, /- DB_PASSWORD  # from solo:\.env\.example:3/);
});

test("CRLF Compose files and templates give the same proposal as LF", (t) => {
  const s = shop(t);
  const lfOut = init({ ...base({ EVENT4U_ENVIRONMENT_HOME: s.home }), cwd: s.root, repos: [{ dir: s.api }, { dir: s.web }], write: false });
  const crlf = tempDir(t);
  for (const n of ["shop-api", "shop-web"]) {
    fs.cpSync(path.join(FIXTURES, "shop", n), path.join(crlf, n), { recursive: true });
    for (const f of [".env.example", "compose.yaml", "docker/compose.override.yaml", ".devcontainer/devcontainer.json", "package.json", "composer.json"]) {
      const p = path.join(crlf, n, f);
      if (fs.existsSync(p)) fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace(/\r?\n/g, "\r\n"));
    }
  }
  const crOut = init({ ...base({ EVENT4U_ENVIRONMENT_HOME: s.home }), cwd: crlf, repos: [{ dir: path.join(crlf, "shop-api") }, { dir: path.join(crlf, "shop-web") }], write: false });
  assert.equal(crOut.yaml, lfOut.yaml);
  assert.equal(crOut.yaml.includes("\r"), false);
  assert.deepEqual(crOut.undecided, lfOut.undecided);
  assert.deepEqual(crOut.read, lfOut.read);
});

test("init never runs a command: its source imports no child_process", () => {
  const text = fs.readFileSync(path.join(APP_DIR, "src", "init.ts"), "utf8");
  assert.doesNotMatch(text, /child_process|execa|spawn/);
});

// ---- review fixes (cmd-review) ----
import { publishExclusive } from "../src/init.js";

const writeFiles = (dir: string, files: Record<string, string>): void => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
};

test("a Compose interpolation default never reaches stdout (human, --json) nor a written file", (t) => {
  const dir = tempDir(t);
  writeFiles(dir, {
    "compose.yaml": 'services:\n  web:\n    image: node:22\n    ports:\n      - "8080:${PORT:-demo-secret-value}"\n  api:\n    image: node:22\n    ports:\n      - "${A:?demo-secret-value}:9000"\n      - "${B-demo-secret-value}:9001"\n',
  });
  const home = tempHome(t);
  for (const args of [["init", "--repo", dir], ["init", "--repo", dir, "--json"], ["init", "--repo", dir, "--write"]]) {
    const r = run(home, args, { cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.includes("demo-secret-value"), false, args.join(" "));
    assert.match(r.stdout, /\$\{PORT:-…\}/);
  }
  const written = fs.readFileSync(path.join(dir, "agent-environment.yml"), "utf8");
  assert.equal(written.includes("demo-secret-value"), false);
});

test("rename-free publish: an existing target is never replaced, also on the hard-link fallback", (t) => {
  const dir = tempDir(t);
  const tmp = path.join(dir, "tmp");
  const target = path.join(dir, "out.yml");
  fs.writeFileSync(tmp, "new");
  const noLink = (): void => {
    throw Object.assign(new Error("no links"), { code: "EPERM" });
  };
  // A target that appears after the existence check: the fallback must refuse, not replace.
  fs.writeFileSync(target, "theirs");
  assert.throws(() => publishExclusive(tmp, target, noLink), /exists/);
  assert.equal(fs.readFileSync(target, "utf8"), "theirs");
  fs.rmSync(target);
  publishExclusive(tmp, target, noLink);
  assert.equal(fs.readFileSync(target, "utf8"), "new");
  assert.equal(fs.existsSync(tmp), true);
});

test("a devcontainer's compose order is the stack; services merge across included files", (t) => {
  const dir = tempDir(t);
  writeFiles(dir, {
    "compose.yaml": "services:\n  cache:\n    image: redis:7\n",
    "compose.a.yaml": "services:\n  app:\n    image: node:22\n",
    "docker-compose.yml": 'services:\n  app:\n    ports:\n      - "3000:3000"\n',
    ".devcontainer/devcontainer.json": '{ "dockerComposeFile": ["../compose.a.yaml", "../docker-compose.yml"], "service": "app" }\n',
  });
  // The devcontainer lists compose.a.yaml before the base file docker-compose.yml; its order wins, compose.yaml (unnamed) comes first.
  const r = init({ ...base({ EVENT4U_ENVIRONMENT_HOME: tempHome(t) }), cwd: dir, repos: [{ dir }], write: false });
  const m = parseManifest(r.yaml, dir).manifest!;
  assert.deepEqual(m.environment.compose.map((c) => c.path), ["compose.yaml", "compose.a.yaml", "docker-compose.yml"]);
  assert.match(r.yaml, /"\/": "?app:3000"?/);
  assert.equal(r.undecided.some((u) => u.key === "environment.entry.routes"), false);
});

test("review 6: a symlinked agent-environment.yml is refused, in the append and the create path, and the link survives", (t) => {
  const s = shop(t);
  const envRepo = path.join(s.root, "shop-environment");
  fs.mkdirSync(envRepo);
  const target = path.join(envRepo, "agent-environment.yml");
  const real = path.join(s.root, "real.yml");
  fs.writeFileSync(real, "schema: 1\nname: shop\nproject:\n  members:\n    api: { path: ../shop-api }\n");
  try {
    fs.symlinkSync(real, target, "file");
  } catch {
    t.skip("symlinks need a privilege here (Windows without developer mode)");
    return;
  }
  const before = fs.readFileSync(real);
  const r = run(s.home, ["init", "--repo", s.api, "--into", envRepo, "--write", "--json"], { cwd: s.root });
  assert.equal(r.status, 2);
  assert.match(json(r).error.message, /is a symlink; init never replaces a link/);
  assert.ok(fs.lstatSync(target).isSymbolicLink());
  assert.ok(fs.readFileSync(real).equals(before));
  fs.rmSync(target);
  fs.symlinkSync(path.join(s.root, "dangling.yml"), target, "file");
  const r2 = run(s.home, ["init", "--repo", s.api, "--into", envRepo, "--write", "--json"], { cwd: s.root });
  assert.equal(r2.status, 2);
  assert.match(json(r2).error.message, /is a symlink; init never replaces a link/);
  assert.ok(!fs.existsSync(path.join(s.root, "dangling.yml")));
});
