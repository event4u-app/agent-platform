// Shared by every test: temp folders, a fixture project, and the CLI run in
// this process against a FakeEngine with a clock the test moves.
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { type Ancestry, callerFrom } from "../src/caller.js";
import { main } from "../src/cli.js";
import type { Deps } from "../src/environment.js";
import { FakeEngine } from "./fake-engine.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The compiled CLI beside the compiled tests (dist-test/src/index.js). */
export const CLI = path.join(here, "..", "src", "index.js");

function walkUp(from: string, found: (dir: string) => boolean): string {
  let dir = from;
  for (;;) {
    if (found(dir)) return dir;
    const up = path.dirname(dir);
    if (up === dir) throw new Error(`not found above ${from}`);
    dir = up;
  }
}

export const APP_DIR = walkUp(here, (d) => {
  const p = path.join(d, "package.json");
  return fs.existsSync(p) && JSON.parse(fs.readFileSync(p, "utf8")).name === "@event4u/agent-environment";
});

export function tempDir(t: { after: (fn: () => void) => void }, prefix = "aenv-"): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A token the secret guard knows, built at run time so no source file holds one. */
export const SECRET = ["ghp", "_", "Zq7X".repeat(9)].join("");

export const COMPOSE_YML = `services:
  web:
    image: nginx:alpine
    container_name: shop-web
    ports: ["8080:80"]
    depends_on: [api]
  api:
    image: busybox
    command: ["httpd", "-f", "-p", "8080"]
    depends_on: [db]
    volumes: ["./api:/app"]
    environment:
      APP_URL: http://localhost:8080
      KEEP_ME: "1"
    networks: [default, shared]
  db:
    image: postgres:16
    volumes: ["data:/var/lib/postgresql/data"]
  redis:
    image: redis:7
volumes:
  data: {}
networks:
  shared:
    external: true
`;

/** What `docker compose config --format json --no-interpolate` gives for COMPOSE_YML in `dir`. */
export function modelFor(dir: string): Record<string, any> {
  return {
    name: "shop",
    networks: { default: { name: "shop_default" }, shared: { external: true, name: "shared" } },
    services: {
      web: { image: "nginx:alpine", container_name: "shop-web", ports: [{ mode: "ingress", target: 80, published: "8080", protocol: "tcp" }], depends_on: { api: { condition: "service_started", required: true } }, networks: { default: null } },
      api: {
        image: "busybox",
        command: ["httpd", "-f", "-p", "8080"],
        depends_on: { db: { condition: "service_started", required: true } },
        volumes: [{ type: "bind", source: path.join(dir, "api"), target: "/app", bind: { create_host_path: true } }],
        environment: { APP_URL: "http://localhost:8080", KEEP_ME: "1" },
        networks: { default: null, shared: null },
      },
      db: { image: "postgres:16", volumes: [{ type: "volume", source: "data", target: "/var/lib/postgresql/data", volume: {} }], networks: { default: null } },
      redis: { image: "redis:7", networks: { default: null } },
    },
    volumes: { data: { name: "shop_data" } },
  };
}

export const MANIFEST = `version: 1
project: shop
compose:
  files: [compose.yml]
gateway:
  routes:
    - { path: /, service: web, port: 80 }
    - { path: /api/, service: api, port: 8080, strip: true }
env:
  api:
    template: .env.example
    values:
      APP_URL: "{{env.url}}"
      DB_HOST: "{{db.main.host}}"
      DB_DATABASE: "{{db.main.name}}"
    secrets: [STRIPE_KEY]
data:
  server: { engine: postgres, container: shared-pg, template: shop_template }
  databases: [ { name: main, replaces: db } ]
  caches: [redis]
links:
  - { from: web, to: api, probe: "wget -q -O- http://api:8080/health", timeout: 2 }
`;

/** Appended to MANIFEST: a switch, a part with its own stack, a dev server, dependencies and the effects. */
export const SWITCHES = `switches:
  worker: { services: [worker] }
  gps:
    services: [gps]
    off: { api: { GPS_URL: "" } }
    shared: { containers: [gps-main], values: { api: { GPS_URL: "http://gps-main:8080" } } }
    own: { api: { GPS_URL: "http://gps:8080" } }
dev_servers:
  assets: { repository: main, paths: [resources/js, package.json], services: [vite] }
dependencies: { vite: { manager: npm, path: /app/node_modules } }
queues: { servers: [redis], prefix: { api: [REDIS_PREFIX] } }
mail: { catcher: { service: mailpit, port: 1025 }, values: { api: { MAIL_HOST: "{{mail.host}}", MAIL_PORT: "{{mail.port}}" } } }
outbound: { catcher: { service: catcher, url: "http://catcher:8080/" }, keys: { api: { PAY_URL: catcher, HOOK_URL: block } } }
`;

/** Goes under data: in MANIFEST: a template built from the seed. */
export const TEMPLATE = `  template:
    inputs: [database]
    build: { service: api, command: [seed, --fresh], database_key: DB_DATABASE }
`;

export interface Fixture {
  root: string;
  main: string;
  home: string;
  engine: FakeEngine;
}

/** A project `shop` with a main checkout, its secrets file and a manifest. */
export function fixture(t: { after: (fn: () => void) => void }, manifest = MANIFEST): Fixture {
  const root = tempDir(t);
  const main = path.join(root, "shop");
  fs.mkdirSync(path.join(main, ".git"), { recursive: true });
  fs.mkdirSync(path.join(main, "api"));
  fs.writeFileSync(path.join(main, "compose.yml"), COMPOSE_YML);
  fs.writeFileSync(path.join(main, ".env.example"), "APP_URL=http://localhost:8080\nLOG_LEVEL=debug\nSTRIPE_KEY=\n");
  fs.writeFileSync(path.join(main, ".env"), `STRIPE_KEY=${SECRET}\n`);
  fs.writeFileSync(path.join(main, "agent-environment.yml"), manifest);
  return { root, main, home: path.join(root, "home"), engine: new FakeEngine(modelFor(main)) };
}

/** `<main>/.worktrees/<name>` for each name: a start of that tree runs from it (a missing tree refuses the start). */
export function mkTree(f: Fixture, ...names: string[]): void {
  for (const n of names) fs.mkdirSync(path.join(f.main, ".worktrees", n, "api"), { recursive: true });
}

export interface Clock {
  t: number;
}

export interface RunOpts {
  cwd?: string;
  /** A terminal: also a person's process (no agent among its parents) unless `ancestry` says otherwise. */
  tty?: boolean;
  /** The process's parents as the caller rule sees them; default: clean with tty, else an unreadable table (an agent). */
  ancestry?: Ancestry;
  env?: Record<string, string>;
  clock?: Clock;
  engine?: FakeEngine;
  http?: Deps["http"];
  /** The project's checks (2.2); default: no answer (a test that names checks names their answers). */
  check?: Deps["check"];
  interfaces?: Deps["interfaces"];
  confirm?: Deps["confirm"];
  host?: Deps["host"];
  platform?: string;
  /** Collects every detached start (`__op <id>`, `__supervise`). */
  spawned?: string[][];
  notifier?: Deps["notifier"];
  /** How another machine is reached (machine.test.ts's stand-in). */
  ssh?: Deps["ssh"];
  /** Tests only: a point inside a start (tree 4.7). */
  step?: Deps["step"];
}

export interface Result {
  code: number;
  stdout: string;
  stderr: string;
  json(): any;
  lines(): any[];
}

export const START = Date.parse("2026-12-12T09:00:00Z");

export function deps(f: Fixture, o: RunOpts = {}): Deps {
  const clock = o.clock ?? { t: START };
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home, ...(o.env ?? {}) };
  return {
    engine: o.engine ?? f.engine,
    now: () => new Date(clock.t),
    sleep: async (ms) => {
      clock.t += ms;
      await new Promise((r) => setImmediate(r));
    },
    http: o.http ?? (async () => ({ ok: true, detail: "HTTP 200" })),
    caller: callerFrom(env, o.ancestry !== undefined ? o.ancestry : o.tty ? { agent: null } : null),
    cwd: o.cwd ?? f.main,
    // A pid no process has, so the "worker" is gone as soon as anyone looks.
    spawnDetached: (args) => {
      o.spawned?.push(args);
      return 2147483646;
    },
    ...(o.notifier ? { notifier: o.notifier } : {}),
    interfaces: o.interfaces ?? (() => ({ lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }], en0: [{ address: "192.168.1.20", family: "IPv4", internal: false }] })),
    ...(o.confirm ? { confirm: o.confirm } : {}),
    ...(o.host ? { host: o.host, platform: o.platform ?? "darwin" } : {}),
    ...(o.ssh ? { ssh: o.ssh } : {}),
    ...(o.step ? { step: o.step } : {}),
    ...(o.check ? { check: o.check } : {}),
  };
}

/** The CLI in this process; `env` is the whole environment the run sees. */
export async function cli(f: Fixture, argv: string[], o: RunOpts = {}): Promise<Result> {
  let stdout = "";
  let stderr = "";
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home, HOME: f.root, ...(o.env ?? {}) };
  const code = await main(argv, { env, tty: o.tty ?? false, out: (s) => (stdout += s), err: (s) => (stderr += s) }, deps(f, { ...o, env }));
  return {
    code,
    stdout,
    stderr,
    json: () => JSON.parse(stdout),
    lines: () => stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)),
  };
}

/** The compiled CLI as a separate process (help, version, real docker). */
export function spawnCli(args: string[], env: Record<string, string>, cwd?: string): { status: number; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, cwd, encoding: "utf8", timeout: 600_000 });
  if (r.error) throw r.error;
  return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

/** Every file below `dir`, folders excluded. */
export function filesBelow(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? filesBelow(p) : [p];
  });
}

export const lf = (text: string): string => text.replace(/\r\n/g, "\n");

/**
 * A real-engine run of its own: a project-name suffix no other run has (so the
 * compose projects, container names and labels of two concurrent runs never
 * meet) and a port base whose `count` ports are free on 127.0.0.1 now.
 */
export async function dockerRun(count = 1): Promise<{ suffix: string; portBase: number }> {
  const { randomBytes } = await import("node:crypto");
  const net = await import("node:net");
  const free = (port: number): Promise<boolean> =>
    new Promise((resolve) => {
      const s = net.createServer();
      s.once("error", () => resolve(false));
      s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
    });
  for (let i = 0; i < 50; i++) {
    const base = 41_000 + Math.floor(Math.random() * 7_000);
    let ok = true;
    for (let p = base; p < base + count && ok; p++) ok = await free(p);
    if (ok) return { suffix: randomBytes(3).toString("hex"), portBase: base };
  }
  throw new Error("no free port range on 127.0.0.1 for a docker test run");
}

/** A path for a home that does not exist yet. */
export function tempHome(t: { after: (fn: () => void) => void }): string {
  return path.join(tempDir(t), "home");
}

export interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** The compiled CLI as its own process with `home` as its home, in `cwd` (default: beside the home). */
export function run(home: string, args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): RunResult {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: opts.cwd ?? path.dirname(home),
    env: { ...process.env, EVENT4U_ENVIRONMENT_HOME: home, ...opts.env },
    input: "",
    encoding: "utf8",
    timeout: 60_000,
  });
  if (r.error) throw r.error;
  return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

/** The parsed JSON answer of a `--json` run. */
export function json(r: RunResult): any {
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new Error(`not JSON (exit ${r.status}): ${r.stdout}\n${r.stderr}`);
  }
}

/** Makes `dir` (a fixture's main checkout) a real Git checkout that ignores `ignored`, with everything else committed. */
export function realGit(dir: string, ignored: readonly string[] = []): void {
  fs.rmSync(path.join(dir, ".git"), { recursive: true, force: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });
  git("init", "-q");
  git("config", "--local", "core.autocrlf", "false");
  fs.writeFileSync(path.join(dir, ".gitignore"), [".env", ...ignored].join("\n") + "\n");
  git("add", "-A");
  git("commit", "-q", "-m", "fixture", "--no-gpg-sign");
}
