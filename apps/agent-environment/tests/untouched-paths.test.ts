// Roadmap road-to-environments-that-leave-the-project-untouched 2.4: paths resolve as in the developer's checkout.
// The project's files are read by the real `docker compose config` (no container starts, no engine state is
// touched); every other call goes to the fake engine. A project of three repositories side by side, each with a
// tree `a` at `<repo>/.worktrees/a`: `web` holds the Compose files, `api` has its own, `javascript` is a sibling.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { composeFiles, volumeTarget } from "../src/compose.js";
import { DockerEngine } from "../src/engine.js";
import { FakeEngine } from "./fake-engine.js";
import { cli, type Fixture, tempDir } from "./helpers.js";

const compose = ((): boolean => {
  try {
    execFileSync("docker", ["compose", "version"], { stdio: "ignore", timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
})();
// The isolated test runner gives a home of its own, where Docker Desktop's compose plugin (in ~/.docker) is not found;
// a system-wide plugin (Linux CI) answers there too.
const opts = { skip: !compose && "docker compose does not answer in this environment: these cases read the files with the real `docker compose config`", timeout: 120_000 };

interface Project extends Fixture {
  repo(name: string, tree?: boolean): string;
}

/** Writes `files` (relative path → text) into the main checkout of `name` and into its tree `a`. */
function project(t: { after: (fn: () => void) => void }, manifest: string, files: Record<string, Record<string, string>>): Project {
  const root = tempDir(t, "aenv-paths-");
  const repo = (name: string, tree = false): string => (tree ? path.join(root, name, ".worktrees", "a") : path.join(root, name));
  for (const name of ["web", "api", "javascript", "tools"]) {
    fs.mkdirSync(path.join(repo(name), ".git"), { recursive: true });
    fs.mkdirSync(repo(name, true), { recursive: true });
    for (const [rel, text] of Object.entries(files[name] ?? {})) {
      for (const dir of [repo(name), repo(name, true)]) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), text);
      }
    }
  }
  fs.writeFileSync(path.join(repo("web"), "agent-environment.yml"), manifest);
  const engine = new FakeEngine({});
  const real = new DockerEngine();
  const fake = engine.run.bind(engine);
  // The project's own files (a call without -p) go to Compose; the overlay and everything after it to the fake.
  engine.run = (args, o) => (args[0] === "compose" && args.includes("config") && !args.includes("-p") ? real.run(args, o) : fake(args, o));
  return { root, main: repo("web"), home: path.join(root, "home"), engine, repo };
}

const MANIFEST = (files: string, extra = ""): string => `version: 1
project: shop
repositories:
  web: { path: ., main: true }
  api: { path: ../api }
  javascript: { path: ../javascript }
compose:
  repository: web
  files: [${files}]
${extra}gateway:
  routes:
    - { path: /, service: web, port: 80 }
`;

async function upOverlay(p: Project): Promise<Record<string, any>> {
  const r = await cli(p, ["up", "--tree", "a", "--json"], { cwd: p.main });
  assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
  return JSON.parse(fs.readFileSync(path.join(p.home, "environments", "shop.a", "compose.overlay.json"), "utf8"));
}

const source = (svc: Record<string, any>, target: string): Record<string, any> | undefined => (svc.volumes as Record<string, any>[]).find((v) => v.target === target);
const envPaths = (svc: Record<string, any>): string[] => (svc.env_file as (string | { path: string })[]).map((e) => (typeof e === "string" ? e : e.path));

test("2.4 (a) a relative path that leaves the repository is read against its main checkout, then mapped into the tree", opts, async (t) => {
  const p = project(t, MANIFEST("compose.yml"), {
    web: {
      "compose.yml": `services:
  web:
    image: nginx:alpine
    build: ../javascript
    env_file: [../javascript/.env.shared]
    volumes:
      - ./:/app
      - ../javascript:/workspace
      - ../tools:/tools
    secrets: [js_key]
    configs: [js_conf]
secrets:
  js_key:
    file: ../javascript/key
configs:
  js_conf:
    file: ../javascript/app.conf
`,
    },
    javascript: { ".env.shared": "A=1\n", key: "k\n", "app.conf": "x\n" },
  });
  const web = (await upOverlay(p)).services.web;
  assert.equal(source(web, "/app")?.source, p.repo("web", true), "the compose repository's own path stays in its tree");
  assert.equal(source(web, "/workspace")?.source, p.repo("javascript", true), "the sibling repository's tree, not <web>/.worktrees/javascript");
  assert.equal(source(web, "/tools")?.source, p.repo("tools"), "a folder in no repository of the manifest: as in the developer's checkout");
  assert.equal(web.build.context, p.repo("javascript", true));
  assert.ok(envPaths(web).includes(path.join(p.repo("javascript", true), ".env.shared")), envPaths(web).join(", "));
  const ov = JSON.parse(fs.readFileSync(path.join(p.home, "environments", "shop.a", "compose.overlay.json"), "utf8"));
  assert.equal(ov.secrets.js_key.file, path.join(p.repo("javascript", true), "key"));
  assert.equal(ov.configs.js_conf.file, path.join(p.repo("javascript", true), "app.conf"));
});

test("2.4 (b) a bind source given by a variable is a bind mount with the environment's value, mapped into the tree", opts, async (t) => {
  const yml = `services:
  web:
    image: nginx:alpine
    volumes:
      - \${JS_PATH:-../javascript}:/workspace
      - \${TOOLS_PATH:-../nowhere}:/tools
`;
  const p = project(t, MANIFEST("compose.yml", "  env:\n    values: { TOOLS_PATH: ../tools }\n"), { web: { "compose.yml": yml } });
  const web = (await upOverlay(p)).services.web;
  assert.equal(source(web, "/workspace")?.type, "bind", JSON.stringify(web.volumes));
  assert.equal(source(web, "/workspace")?.source, p.repo("javascript", true), "the default of the variable, read against the main checkout");
  assert.equal(source(web, "/tools")?.type, "bind");
  assert.equal(source(web, "/tools")?.source, p.repo("tools"), "the environment's value (compose.env) wins over the default");
});

test("2.4 (c) a file named by a variable is the environment's value, without the tree in front of it", opts, async (t) => {
  const yml = `services:
  web:
    image: nginx:alpine
    secrets: [user_ssh_key, rel_key]
secrets:
  user_ssh_key:
    file: \${USER_SSH_KEY_FILE}
  rel_key:
    file: ./secrets/key
`;
  const p = project(t, MANIFEST("compose.yml", "  env:\n    values: { USER_SSH_KEY_FILE: KEYFILE }\n"), { web: { "compose.yml": yml, "secrets/key": "k\n" } });
  const keyFile = path.join(p.root, "keys", "id_ed25519");
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  fs.writeFileSync(keyFile, "k\n");
  const m = path.join(p.main, "agent-environment.yml");
  fs.writeFileSync(m, fs.readFileSync(m, "utf8").replace("KEYFILE", JSON.stringify(keyFile)));
  const ov = await upOverlay(p);
  assert.equal(ov.secrets.user_ssh_key.file, keyFile);
  assert.equal(ov.secrets.rel_key.file, path.join(p.repo("web", true), "secrets", "key"), "a plain relative file stays in the compose repository's tree");
});

test("2.4 (d) a second repository's Compose file resolves its relative paths against its own repository, in its tree", opts, async (t) => {
  const api = `services:
  api:
    image: busybox
    build: .
    env_file: .env
    volumes:
      - ./:/var/www/html
`;
  const web = `services:
  web:
    image: nginx:alpine
    env_file: .env
    volumes:
      - ./:/app
`;
  for (const form of ["relative", "absolute"] as const) {
    await t.test(form, async (t2) => {
      const files = { web: { "compose.yml": web, ".env": "W=1\n" }, api: { "compose.yml": api, ".env": "A=1\n" } };
      const name = form === "relative" ? "../api/compose.yml" : "API_FILE";
      const p = project(t2, MANIFEST(`compose.yml, ${name}`), files);
      if (form === "absolute") {
        const m = path.join(p.main, "agent-environment.yml");
        fs.writeFileSync(m, fs.readFileSync(m, "utf8").replace("API_FILE", JSON.stringify(path.join(p.repo("api"), "compose.yml"))));
      }
      const ov = await upOverlay(p);
      const a = ov.services.api;
      assert.equal(source(a, "/var/www/html")?.source, p.repo("api", true), "the API's code, not the web repository's");
      assert.equal(a.build.context, p.repo("api", true));
      assert.ok(envPaths(a).includes(path.join(p.repo("api", true), ".env")), envPaths(a).join(", "));
      assert.ok(!envPaths(a).includes(path.join(p.repo("web", true), ".env")), "never the web tree's .env");
      assert.equal(source(ov.services.web, "/app")?.source, p.repo("web", true));
      assert.ok(envPaths(ov.services.web).includes(path.join(p.repo("web", true), ".env")));
    });
  }
});

test("2.4 a volume's container path: a variable with a default holds no separator, a drive letter is part of the source", () => {
  assert.equal(volumeTarget("${JS_PATH:-../javascript}:/workspace"), "/workspace");
  assert.equal(volumeTarget("${A:-x}:/w:ro"), "/w");
  assert.equal(volumeTarget("./:/app:cached"), "/app");
  assert.equal(volumeTarget("C:\\src:/app"), "/app");
  assert.equal(volumeTarget("/anonymous"), "/anonymous");
  assert.equal(volumeTarget({ type: "bind", source: ".", target: "/x" }), "/x");
  assert.equal(volumeTarget(3), null);
});

test("2.4 the manifest's Compose files: named from the compose repository's main checkout, owned by the repository that holds them", () => {
  const r = (...xs: string[]): string => path.resolve("/r", ...xs);
  const trees = { web: { main: r("web"), dir: r("web", ".worktrees", "a") }, api: { main: r("api"), dir: r("api", ".worktrees", "a") }, lib: { main: r("web", "lib"), dir: r("web", "lib") } };
  assert.deepEqual(composeFiles(["compose.yml", "../api/compose.yml", "lib/compose.yml", "../elsewhere/c.yml"], r("web"), trees, true), [
    { file: r("web", ".worktrees", "a", "compose.yml"), main: r("web") },
    { file: r("api", ".worktrees", "a", "compose.yml"), main: r("api") },
    { file: r("web", "lib", "compose.yml"), main: r("web", "lib") },
    { file: r("elsewhere", "c.yml"), main: r("web") },
  ]);
  // Without a compose repository the files are read where they are named; their paths still follow their repository.
  assert.deepEqual(composeFiles(["../api/compose.yml"], r("web"), trees, false), [{ file: r("api", "compose.yml"), main: r("api") }]);
});

// Compose merges a service's `build` and a secret's or config's definition key by key: a later file that sets only
// `build.args` or `labels` leaves the earlier file's path, which still resolves against the earlier file's repository.
test("2.4 (d) a later file that changes only build args or a resource's labels does not take the path from the earlier file", opts, async (t) => {
  const api = `services:
  api:
    image: busybox
    build: .
    secrets: [api_key]
    configs: [api_conf]
secrets:
  api_key:
    file: ./key
configs:
  api_conf:
    file: ./app.conf
`;
  const web = `services:
  web:
    image: nginx:alpine
  api:
    build:
      args: { FROM_WEB: "1" }
secrets:
  api_key:
    labels: { from: web }
configs:
  api_conf:
    labels: { from: web }
`;
  const p = project(t, MANIFEST("../api/compose.yml, compose.yml"), { web: { "compose.yml": web }, api: { "compose.yml": api, key: "k\n", "app.conf": "x\n" } });
  const ov = await upOverlay(p);
  assert.equal(ov.services.api.build.context, p.repo("api", true), "the context the API's file set");
  assert.equal(ov.services.api.build.args.FROM_WEB, "1", "the later file's args are kept");
  assert.equal(ov.secrets.api_key.file, path.join(p.repo("api", true), "key"));
  assert.equal(ov.configs.api_conf.file, path.join(p.repo("api", true), "app.conf"));
});

// Compose lets a variable of the calling shell win over --env-file: the environment's own value must decide the path.
test("2.4 (c) the environment's value wins over a variable of the calling process", opts, async (t) => {
  const yml = `services:
  web:
    image: nginx:alpine
    secrets: [user_ssh_key]
secrets:
  user_ssh_key:
    file: \${USER_SSH_KEY_FILE}
`;
  const p = project(t, MANIFEST("compose.yml", "  env:\n    values: { USER_SSH_KEY_FILE: KEYFILE }\n"), { web: { "compose.yml": yml } });
  const keyFile = path.join(p.root, "keys", "project-key");
  const m = path.join(p.main, "agent-environment.yml");
  fs.writeFileSync(m, fs.readFileSync(m, "utf8").replace("KEYFILE", JSON.stringify(keyFile)));
  const before = process.env.USER_SSH_KEY_FILE;
  process.env.USER_SSH_KEY_FILE = path.join(p.root, "other-key");
  t.after(() => {
    if (before === undefined) delete process.env.USER_SSH_KEY_FILE;
    else process.env.USER_SSH_KEY_FILE = before;
  });
  assert.equal((await upOverlay(p)).secrets.user_ssh_key.file, keyFile);
});

// The answer of 2.4 as written: a file's relative paths resolve against the main checkout of the repository whose file
// names them, so a nested repository's own Compose file keeps `./src` in the nested repository (then in its tree),
// not in the outer project's folder.
test("2.4 (d) a nested repository's own Compose file resolves against the nested repository, in its tree", opts, async (t) => {
  const manifest = MANIFEST("compose.yml, lib/compose.yml").replace("  javascript: { path: ../javascript }\n", "  javascript: { path: ../javascript }\n  lib: { path: ./lib }\n");
  const p = project(t, manifest, { web: { "compose.yml": "services:\n  web:\n    image: nginx:alpine\n    volumes: [\"./:/app\"]\n" } });
  const lib = path.join(p.main, "lib");
  for (const dir of [lib, path.join(lib, ".worktrees", "a")]) {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "compose.yml"), "services:\n  lib:\n    image: busybox\n    volumes: [\"./src:/src\"]\n");
  }
  fs.mkdirSync(path.join(lib, ".git"));
  const ov = await upOverlay(p);
  assert.equal(source(ov.services.lib, "/src")?.source, path.join(lib, ".worktrees", "a", "src"));
  assert.equal(source(ov.services.web, "/app")?.source, p.repo("web", true));
});
