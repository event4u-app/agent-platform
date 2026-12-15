// A container engine in memory: enough of `docker` and `docker compose` for the
// commands to run end to end, with every call recorded.
import { createHash } from "node:crypto";
import * as fs from "node:fs";

import type { Engine, ExecResult, RunOptions } from "../src/engine.js";

interface Obj {
  labels: Record<string, string>;
  project: string;
}

interface Container extends Obj {
  name: string;
  service: string;
  state: "created" | "running" | "exited";
  ports?: string;
  /** network → the aliases the container has there (`docker inspect` NetworkSettings.Networks). */
  nets?: Record<string, string[]>;
  /** `docker inspect` Config.Env (a one-off seed container is given `<database_key>=<template>`). */
  env?: string[];
  /** `docker inspect` State.StartedAt. */
  startedAt?: string;
}

export interface Call {
  args: string[];
  env?: Record<string, string>;
}

const ok = (stdout = ""): ExecResult => ({ code: 0, stdout, stderr: "" });
const fail = (stderr: string, code = 1): ExecResult => ({ code, stdout: "", stderr });

export class FakeEngine implements Engine {
  calls: Call[] = [];
  /** service → a marker that changes the image `inspect` names (a rebuilt image). */
  imageMarks = new Map<string, string>();
  containers = new Map<string, Container>();
  volumes = new Map<string, Obj>();
  networks = new Map<string, Obj>();
  databases = new Set<string>();
  /** The project's model `compose config --no-interpolate` answers with. */
  model: Record<string, any>;
  /** Services whose link probe (`compose exec <from>`) fails. */
  probeFails = new Set<string>();
  /** Awaited inside `compose up -d`, so a test can hold an operation open. */
  holdUp: Promise<void> | null = null;
  /** Answers for `docker <args>` the fake does not know: null keeps the default. */
  down = false;
  /** Existing containers an `up` named again (compose recreates them: the gateway after a lifetime change, a part `switch` restarts). */
  recreated: string[] = [];
  /** `docker info` MemTotal in bytes; undefined: the call fails (no engine reading). */
  memTotal: number | undefined;
  /** `docker stats` MemUsage per container name (`512MiB`); a running container without one reads 0B. */
  memUsage = new Map<string, string>();
  /** What a named action answers (`compose exec -T` past a link probe, `compose run --rm` without -e); default: exit 0, "ok". */
  actionAnswer: ExecResult = { code: 0, stdout: "ok", stderr: "" };
  /** Calls made on the terminal (`attach`): a shell, or an action a person follows. */
  attached: string[][] = [];
  /** The exit code `attach` answers. */
  attachCode = 0;

  async attach(args: readonly string[], opts: Pick<RunOptions, "started"> = {}): Promise<number> {
    opts.started?.(this.pidOf(args));
    const c = this.cutOff;
    if (c && !this.cut && c.at(args)) {
      this.cut = true;
      this.attached.push([...args]);
      return new Promise<number>(() => {});
    }
    this.attached.push([...args]);
    return this.attachCode;
  }

  constructor(model: Record<string, any>) {
    this.model = model;
  }

  /** A container, volume and network no environment owns (the machine's own). */
  foreign(): this {
    this.containers.set("someone-else", { name: "someone-else", service: "x", state: "running", labels: { "com.docker.compose.project": "other" }, project: "other" });
    this.volumes.set("other_data", { labels: {}, project: "other" });
    this.networks.set("other_default", { labels: {}, project: "other" });
    this.networks.set("bridge", { labels: {}, project: "" });
    return this;
  }

  owned(): { containers: string[]; volumes: string[]; networks: string[] } {
    const has = (o: Obj): boolean => "dev.event4u.environment.id" in o.labels;
    return {
      containers: [...this.containers.values()].filter(has).map((c) => c.name),
      volumes: [...this.volumes].filter(([, v]) => has(v)).map(([k]) => k),
      networks: [...this.networks].filter(([, v]) => has(v)).map(([k]) => k),
    };
  }

  count(pred: (a: string[]) => boolean): number {
    return this.calls.filter((c) => pred(c.args)).length;
  }

  /**
   * Fault injection (road-to-two-environments-side-by-side 1.2): the first call `at` matches never answers — before it
   * takes effect, or with `after` once it did — as a process cut off there leaves it. `cut` says it happened.
   */
  cutOff: { at: (args: readonly string[]) => boolean; after?: boolean } | null = null;
  cut = false;

  /**
   * Two-environments 1.5: the pid a call's process gets (told through `started` as a real spawn tells it). Default: a
   * pid no process has, so a command a cut-off start left behind is gone as soon as anyone looks.
   */
  pidOf: (args: readonly string[]) => number = () => 2147483646;
  /** The server container's processes (`<pid> <command line>`), as its /proc reads; a client a cut-off copy left behind. */
  serverProcs: string[] | null = [];

  async run(argsIn: readonly string[], opts: RunOptions = {}): Promise<ExecResult> {
    opts.started?.(this.pidOf(argsIn));
    const c = this.cutOff;
    if (c && !this.cut && c.at(argsIn)) {
      this.cut = true;
      // Two-environments 1.6: a template build's client cut off before it answered leaves its one-off seed container
      // running (the engine runs it, not the client), until the test ends it with `endSeeds`.
      if (!c.after && this.isBuild(argsIn)) this.seedContainer([...argsIn]);
      if (c.after) await this.answer(argsIn, opts);
      return new Promise<ExecResult>(() => {});
    }
    return this.answer(argsIn, opts);
  }

  /** The clock a one-off container's State.StartedAt is read by (the run's START by default). */
  seedNow: () => number = () => Date.parse("2026-12-12T09:00:00Z");
  private seeds = 0;

  private isBuild(args: readonly string[]): boolean {
    return args[0] === "compose" && args.includes("run") && args.includes("-e");
  }

  /** The one-off container `compose run` makes for a template build: Compose's labels, the env it was given, running. */
  private seedContainer(args: string[]): Container {
    const project = args[args.indexOf("-p") + 1] as string;
    const e = args[args.indexOf("-e") + 1] as string;
    const service = args[args.indexOf(e) + 1] as string;
    const name = `${project}-${service}-run-${(++this.seeds).toString(16).padStart(12, "0")}`;
    const c: Container = { name, service, state: "running", project, env: [e], startedAt: new Date(this.seedNow()).toISOString(), labels: { "com.docker.compose.project": project, "com.docker.compose.service": service, "com.docker.compose.oneoff": "True" } };
    this.containers.set(name, c);
    return c;
  }

  /** The seed containers left running finish: each writes the seed into the database it was given and is removed (--rm). */
  endSeeds(): void {
    for (const c of [...this.containers.values()]) {
      if (c.labels["com.docker.compose.oneoff"] !== "True" || c.state !== "running") continue;
      const db = (c.env?.[0] ?? "").replace(/^[^=]*=/, "");
      if (this.databases.has(db)) this.tables.set(db, new Map(this.seed));
      this.containers.delete(c.name);
    }
  }

  private async answer(argsIn: readonly string[], opts: RunOptions = {}): Promise<ExecResult> {
    const args = [...argsIn];
    this.calls.push({ args, ...(opts.env ? { env: opts.env } : {}) });
    if (this.down) return fail("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?");
    if (args[0] === "compose") return this.compose(args.slice(1));
    switch (args[0]) {
      case "ps": {
        // Without -a, docker ps lists running containers only; a one-off seed is the only kind that is ever not running here.
        const listed = [...this.containers.values()].filter((c) => this.match(args, c.labels) && (args.includes("-a") || c.labels["com.docker.compose.oneoff"] !== "True" || c.state === "running"));
        if (args.includes("-q")) return ok(listed.map((c) => `id-${c.name}\n`).join(""));
        return ok(this.lines(listed.map((c) => ({ ID: `id-${c.name}`, Names: c.name, State: c.state, Labels: labelText(c.labels), Ports: c.ports ?? "" }))));
      }
      case "volume":
        if (args[1] === "ls") return ok(this.lines([...this.volumes].filter(([, v]) => this.match(args, v.labels)).map(([k, v]) => ({ Name: k, Labels: labelText(v.labels) }))));
        if (args[1] === "rm") {
          for (const n of args.slice(2)) this.volumes.delete(n);
          return ok();
        }
        if (args[1] === "create") {
          const li = args.indexOf("--label");
          const [k, v] = (args[li + 1] as string).split("=");
          this.volumes.set(args.at(-1) as string, { labels: { [k as string]: v as string }, project: "" });
          return ok();
        }
        break;
      case "network":
        if (args[1] === "ls") return ok(this.lines([...this.networks].filter(([, v]) => this.match(args, v.labels)).map(([k, v]) => ({ ID: `id-${k}`, Name: k, Labels: labelText(v.labels) }))));
        if (args[1] === "inspect" && args.at(-1) === "{{json .Labels}}") {
          const n = this.networks.get(args[2] as string);
          return n ? ok(`${JSON.stringify(n.labels)}\n`) : fail(`Error response from daemon: network ${args[2]} not found`);
        }
        if (args[1] === "rm") {
          for (const n of args.slice(2)) this.networks.delete(n);
          return ok();
        }
        if (args[1] === "inspect") {
          const names = args.slice(2).filter((a) => !a.startsWith("-"));
          return ok(JSON.stringify(names.map((n) => ({ Name: n, Containers: Object.fromEntries([...this.containers.values()].filter((c) => c.nets && n in c.nets).map((c) => [`id-${c.name}`, { Name: c.name }])) }))));
        }
        if (args[1] === "connect" || args[1] === "disconnect") return ok();
        break;
      case "inspect": {
        if (args[1] === "--format" && args[2] === "{{.Image}}") {
          // The image a container was created from: a stable digest of its name and build marker.
          const c = this.containers.get((args.at(-1) as string).replace(/^id-/, ""));
          return c ? ok(`sha256:${createHash("sha256").update(`${c.name}:${this.imageMarks.get(c.service) ?? ""}`).digest("hex")}\n`) : fail("Error: No such object");
        }
        const ids = args.slice(1).filter((a) => !a.startsWith("-"));
        const rows = ids.flatMap((id) => {
          const c = this.containers.get(id.replace(/^id-/, ""));
          if (!c) return [];
          return [{ Id: id, Name: `/${c.name}`, Config: { Labels: c.labels, Env: c.env ?? [] }, State: { Running: c.state === "running", StartedAt: c.startedAt ?? "0001-01-01T00:00:00Z" }, NetworkSettings: { Networks: Object.fromEntries(Object.entries(c.nets ?? {}).map(([n, a]) => [n, { Aliases: a, DNSNames: a }])) } }];
        });
        return ok(JSON.stringify(rows));
      }
      case "rm":
        for (const id of args.slice(2)) this.containers.delete(id.replace(/^id-/, ""));
        return ok();
      case "stop":
        for (const id of args.slice(1)) {
          const c = this.containers.get(id.replace(/^id-/, ""));
          if (c) c.state = "exited";
        }
        return ok();
      case "exec":
        return this.db(args, opts);
      case "info":
        return this.memTotal === undefined ? fail("fake engine: no info") : ok(`${this.memTotal}\n`);
      case "stats":
        return ok(this.lines(args.slice(4).map((id) => ({ ID: id, MemUsage: `${this.memUsage.get(id.replace(/^id-/, "")) ?? "0B"} / 8GiB` }))));
    }
    return fail(`fake engine: unknown call docker ${args.join(" ")}`);
  }

  /** Every `--filter label=…` holds (docker joins filters of one kind on different keys with AND). */
  private match(args: string[], labels: Record<string, string>): boolean {
    return args.every((a, i) => {
      if (args[i - 1] !== "--filter") return true;
      const f = a.replace(/^label=/, "");
      const eq = f.indexOf("=");
      return eq < 0 ? f in labels : labels[f.slice(0, eq)] === f.slice(eq + 1);
    });
  }

  private lines(rows: object[]): string {
    return rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
  }

  /** database → table → rows, so copies and resets can be checked. */
  tables = new Map<string, Map<string, number>>();
  /** `<database>.<table>` → rows other than the ones copied (a damaged copy); CHECKSUM TABLE tells them apart, a count does not. */
  contents = new Map<string, string>();
  /** database → views, routines and triggers it holds (the server-side copy falls back to the dump). */
  extras = new Map<string, number>();
  /** What a template build (`compose run`) writes into the database it is given. */
  seed = new Map<string, number>([["users", 2], ["plans", 5]]);
  /** A template build fails (exit 1). */
  buildFails = false;
  /** `compose run` calls: the database each one was given. */
  builds: string[] = [];

  private copyTables(from: string, to: string, only?: string): void {
    const src = this.tables.get(from) ?? new Map<string, number>();
    const dst = this.tables.get(to) ?? new Map<string, number>();
    for (const [t, n] of src)
      if (only === undefined || t === only) {
        dst.set(t, n);
        this.contents.delete(`${to}.${t}`);
      }
    this.tables.set(to, dst);
  }

  private db(args: string[], opts: RunOptions): ExecResult {
    void opts;
    const sql = args[args.length - 1] as string;
    if (sql.startsWith("for p in /proc/[0-9]*;")) return this.serverProcs === null ? fail("sh: not found", 127) : ok(this.serverProcs.map((l) => `${l}\n`).join(""));
    let m = /datname = '([^']+)'|schema_name = '([^']+)'/.exec(sql);
    if (m) return ok(this.databases.has((m[1] ?? m[2]) as string) ? "1\n" : "");
    if (/information_schema\.views/.test(sql)) {
      const db = /table_schema = '([^']+)'/.exec(sql)?.[1] as string;
      return ok(`${this.extras.get(db) ?? 0}\n`);
    }
    if (/information_schema\.tables/.test(sql)) {
      const db = /table_schema = '([^']+)'/.exec(sql)?.[1] as string;
      return ok([...(this.tables.get(db)?.keys() ?? [])].sort().map((t) => `${t}\n`).join(""));
    }
    if (sql.startsWith("CHECKSUM TABLE ")) {
      const rows = [...sql.matchAll(/`([^`]+)`\.`([^`]+)`/g)].map((x) => `${x[1]}.${x[2]}\t${createHash("sha256").update(`${this.tables.get(x[1] as string)?.get(x[2] as string) ?? 0}:${this.contents.get(`${x[1]}.${x[2]}`) ?? ""}`).digest("hex").slice(0, 9)}\n`);
      return ok(rows.join(""));
    }
    if (/^SELECT '[^']+', COUNT\(\*\) FROM /.test(sql)) {
      const rows = [...sql.matchAll(/SELECT '([^']+)', COUNT\(\*\) FROM `([^`]+)`\.`([^`]+)`/g)].map((x) => `${x[1]}\t${this.tables.get(x[2] as string)?.get(x[3] as string) ?? 0}\n`);
      return ok(rows.join(""));
    }
    if (sql.startsWith("SET FOREIGN_KEY_CHECKS=0;")) {
      for (const x of sql.matchAll(/CREATE TABLE `([^`]+)`\.`([^`]+)` LIKE `([^`]+)`\.`([^`]+)`/g)) this.copyTables(x[3] as string, x[1] as string, x[2] as string);
      return ok();
    }
    m = /CREATE DATABASE ["`]([^"`]+)["`](?: TEMPLATE "([^"]+)")?/.exec(sql);
    if (m) {
      this.databases.add(m[1] as string);
      this.tables.set(m[1] as string, new Map());
      if (m[2]) this.copyTables(m[2], m[1] as string);
      return ok();
    }
    m = /DROP DATABASE IF EXISTS ["`]([^"`]+)["`]/.exec(sql);
    if (m) {
      this.databases.delete(m[1] as string);
      this.tables.delete(m[1] as string);
      for (const k of [...this.contents.keys()]) if (k.startsWith(`${m[1]}.`)) this.contents.delete(k);
      return ok();
    }
    m = /(?:mysqldump|mariadb-dump) .* (\S+) \| \S+ -u \S+ (\S+)$/.exec(sql);
    if (m) {
      this.copyTables(m[1] as string, m[2] as string);
      return ok();
    }
    return fail(`fake engine: unknown exec ${args.join(" ")}`);
  }

  private async compose(args: string[]): Promise<ExecResult> {
    const opt = (name: string): string | undefined => {
      const i = args.indexOf(name);
      return i >= 0 ? args[i + 1] : undefined;
    };
    const files = args.flatMap((a, i) => (a === "-f" ? [args[i + 1] as string] : []));
    const project = opt("-p");
    const sub = args.find((a) => ["config", "up", "stop", "start", "down", "ps", "exec", "logs", "run", "rm"].includes(a));
    if (!project) {
      if (sub === "config") return ok(JSON.stringify(this.model));
      return fail("fake engine: compose without -p");
    }
    const model = JSON.parse(fs.readFileSync(files[0] as string, "utf8")) as Record<string, any>;
    const mine = (): Container[] => [...this.containers.values()].filter((c) => c.project === project);
    switch (sub) {
      case "config":
        return ok(JSON.stringify(model));
      case "up": {
        for (const [k, n] of Object.entries((model.networks ?? {}) as Record<string, any>)) if (!n?.external) this.networks.set(`${project}_${k}`, { labels: n?.labels ?? {}, project });
        for (const [k, v] of Object.entries((model.volumes ?? {}) as Record<string, any>)) if (!v?.external) this.volumes.set(`${project}_${k}`, { labels: v?.labels ?? {}, project });
        const start = !args.includes("--no-start");
        if (start && this.holdUp) await this.holdUp;
        const named = args.slice(args.indexOf("up") + 1).filter((a) => !a.startsWith("-"));
        for (const [svc, s] of Object.entries(model.services as Record<string, any>)) {
          if (named.length && !named.includes(svc)) continue;
          const name = `${project}-${svc}-1`;
          const existed = this.containers.has(name);
          const c: Container = this.containers.get(name) ?? { name, service: svc, state: "created", labels: s.labels ?? {}, project };
          c.labels = s.labels ?? {};
          // docker ps lists every published port: `127.0.0.1:47100->80/tcp, 192.168.1.20:47100->81/tcp`.
          const ps = Array.isArray(s.ports) ? (s.ports as { host_ip?: string; published: string; target: number }[]) : [];
          if (ps.length) c.ports = ps.map((p) => `${p.host_ip ?? "0.0.0.0"}:${p.published}->${p.target}/tcp`).join(", ");
          if (start) c.state = "running";
          this.containers.set(name, c);
          if (named.length && existed) this.recreated.push(name);
        }
        return ok();
      }
      case "stop":
        for (const c of mine()) c.state = "exited";
        return ok();
      case "start":
        for (const c of mine()) c.state = "running";
        return ok();
      case "down":
        for (const c of mine()) this.containers.delete(c.name);
        for (const [k, n] of [...this.networks]) if (n.project === project) this.networks.delete(k);
        if (args.includes("-v")) for (const [k, v] of [...this.volumes]) if (v.project === project) this.volumes.delete(k);
        return ok();
      case "ps":
        return ok(this.lines(mine().map((c) => ({ ID: `id-${c.name}`, Service: c.service, State: c.state, Health: "" }))));
      case "exec": {
        const i = args.indexOf("-T");
        const from = args[i + 1] as string;
        if (this.probeFails.has(from)) return fail("wget: can't connect to remote host", 1);
        // A link probe runs wget; anything else is a named action.
        return args[i + 2] === "wget" ? ok("ok") : this.actionAnswer;
      }
      case "logs":
        return ok("web-1  | GET / 200\n");
      case "run": {
        if (!args.includes("-e")) return this.actionAnswer;
        const e = args[args.indexOf("-e") + 1] as string;
        const db = e.slice(e.indexOf("=") + 1);
        this.builds.push(db);
        const oneOff = this.seedContainer(["compose", ...args]);
        this.containers.delete(oneOff.name);
        if (this.buildFails) return fail("seeding failed: table users already exists", 1);
        this.tables.set(db, new Map(this.seed));
        return ok();
      }
      case "rm": {
        const named = args.slice(args.indexOf("rm") + 1).filter((a) => !a.startsWith("-"));
        for (const svc of named) this.containers.delete(`${project}-${svc}-1`);
        return ok();
      }
    }
    return fail(`fake engine: unknown compose call ${args.join(" ")}`);
  }
}

const labelText = (l: Record<string, string>): string =>
  Object.entries(l)
    .map(([k, v]) => `${k}=${v}`)
    .join(",");
