// Data per environment (D10): one shared database server, one database per
// environment made from a template, behind a strategy per server engine. The
// server joins each environment's networks, so an environment reaches it by its
// container name while no service of one environment is visible to another.
// Every name that reaches a command is checked against a strict pattern first.
import { refused } from "./errors.js";
import { type Engine, must } from "./engine.js";
import type { DataServer, DbEngine } from "./manifest.js";

const SAFE = /^[a-z][a-z0-9_]{0,62}$/;
const CONTAINER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;

export interface DbContext {
  engine: Engine;
  server: DataServer;
  database: string;
  /** The server password, when the manifest names one; reaches the engine through the environment of the docker process only. */
  password: string | null;
}

export interface DatabaseStrategy {
  readonly engine: DbEngine;
  readonly port: number;
  exists(ctx: DbContext): Promise<boolean>;
  create(ctx: DbContext): Promise<void>;
  drop(ctx: DbContext): Promise<void>;
}

function check(ctx: DbContext): void {
  for (const [what, v, re] of [
    ["database", ctx.database, SAFE],
    ["template", ctx.server.template, SAFE],
    ["user", ctx.server.user, /^[A-Za-z0-9_]+$/],
    ["container", ctx.server.container, CONTAINER],
  ] as const) {
    if (!re.test(v)) throw refused(`data: ${what} ${JSON.stringify(v)} is no safe name`);
  }
}

const PW_VAR = { postgres: "PGPASSWORD", mysql: "MYSQL_PWD" } as const;

function exec(ctx: DbContext, inner: string[]): { args: string[]; env?: Record<string, string> } {
  const name = PW_VAR[ctx.server.engine];
  // `-e NAME` without a value: docker takes it from its own environment, so the password is never in an argument list.
  return ctx.password === null ? { args: ["exec", ctx.server.container, ...inner] } : { args: ["exec", "-e", name, ctx.server.container, ...inner], env: { [name]: ctx.password } };
}

async function run(ctx: DbContext, inner: string[], what: string): Promise<string> {
  const e = exec(ctx, inner);
  return must(ctx.engine, e.args, what, { env: e.env, timeoutMs: 600_000 });
}

export const postgres: DatabaseStrategy = {
  engine: "postgres",
  port: 5432,
  async exists(ctx) {
    check(ctx);
    const out = await run(ctx, ["psql", "-U", ctx.server.user, "-d", "postgres", "-tAc", `SELECT 1 FROM pg_database WHERE datname = '${ctx.database}'`], "looking for the database");
    return out.trim() === "1";
  },
  async create(ctx) {
    check(ctx);
    await run(ctx, ["psql", "-U", ctx.server.user, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", `CREATE DATABASE "${ctx.database}" TEMPLATE "${ctx.server.template}"`], `creating ${ctx.database} from ${ctx.server.template}`);
  },
  async drop(ctx) {
    check(ctx);
    await run(ctx, ["psql", "-U", ctx.server.user, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", `DROP DATABASE IF EXISTS "${ctx.database}" WITH (FORCE)`], `dropping ${ctx.database}`);
  },
};

export const mysql: DatabaseStrategy = {
  engine: "mysql",
  port: 3306,
  async exists(ctx) {
    check(ctx);
    const out = await run(ctx, ["mysql", "-u", ctx.server.user, "-N", "-B", "-e", `SELECT 1 FROM information_schema.schemata WHERE schema_name = '${ctx.database}'`], "looking for the database");
    return out.trim() === "1";
  },
  async create(ctx) {
    check(ctx);
    await run(ctx, ["mysql", "-u", ctx.server.user, "-e", `CREATE DATABASE \`${ctx.database}\``], `creating ${ctx.database}`);
    // The pipe runs inside the server container's own shell; both names passed the SAFE pattern above.
    await run(ctx, ["sh", "-c", `mysqldump -u ${ctx.server.user} --single-transaction --routines --triggers ${ctx.server.template} | mysql -u ${ctx.server.user} ${ctx.database}`], `copying ${ctx.server.template} into ${ctx.database}`);
  },
  async drop(ctx) {
    check(ctx);
    await run(ctx, ["mysql", "-u", ctx.server.user, "-e", `DROP DATABASE IF EXISTS \`${ctx.database}\``], `dropping ${ctx.database}`);
  },
};

export const STRATEGIES: Readonly<Record<DbEngine, DatabaseStrategy>> = { postgres, mysql };

/** `ae_<project>_<slot>_<name>`, the database an environment owns. */
export const databaseName = (project: string, slot: number, name: string): string => `ae_${project.replace(/-/g, "_")}_${slot}_${name}`.slice(0, 63);

/** Joins the server to a network of the environment (idempotent). */
export async function connectServer(engine: Engine, container: string, network: string): Promise<void> {
  const r = await engine.run(["network", "connect", network, container]);
  if (r.code !== 0 && !/already exists|already attached|endpoint with name .* already exists/i.test(r.stderr)) {
    throw refused(`the database server ${container} could not join ${network}: ${r.stderr.trim().split(/\r?\n/).pop() ?? ""}`);
  }
}

export async function disconnectServer(engine: Engine, container: string, network: string): Promise<void> {
  await engine.run(["network", "disconnect", "-f", network, container]);
}
