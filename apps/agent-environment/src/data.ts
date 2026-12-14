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

/** The time a database command is given; a client of a cut-off copy still working past it is not waited for. */
export const DATA_TIMEOUT_MS = 600_000;

export interface DbContext {
  engine: Engine;
  server: DataServer;
  database: string;
  /** The database copied from: the server's template, or a built one (roadmap 7.1). Default: server.template. */
  template?: string;
  /** The server password, when the manifest names one; reaches the engine through the environment of the docker process only. */
  password: string | null;
}

export interface DatabaseStrategy {
  readonly engine: DbEngine;
  readonly port: number;
  exists(ctx: DbContext): Promise<boolean>;
  /** Makes `database` as a copy of the template; returns how it was copied. */
  create(ctx: DbContext): Promise<string>;
  /**
   * Two-environments 1.2: whether `database`, a copy of the template that was cut off, is whole. Read only; a copy the
   * check cannot vouch for is not whole.
   */
  whole(ctx: DbContext): Promise<{ whole: boolean; detail: string }>;
  /** Makes `database` empty (a template about to be built). */
  createEmpty(ctx: DbContext): Promise<void>;
  drop(ctx: DbContext): Promise<void>;
}

const source = (ctx: DbContext): string => ctx.template ?? ctx.server.template;

function check(ctx: DbContext): void {
  for (const [what, v, re] of [
    ["database", ctx.database, SAFE],
    ["template", source(ctx), SAFE],
    ["user", ctx.server.user, /^[A-Za-z0-9_]+$/],
    ["container", ctx.server.container, CONTAINER],
  ] as const) {
    if (!re.test(v)) throw refused(`data: ${what} ${JSON.stringify(v)} is no safe name`);
  }
}

const PW_VAR: Readonly<Record<DbEngine, string>> = { postgres: "PGPASSWORD", mysql: "MYSQL_PWD", mariadb: "MYSQL_PWD" };

function exec(ctx: DbContext, inner: string[]): { args: string[]; env?: Record<string, string> } {
  const name = PW_VAR[ctx.server.engine];
  // `-e NAME` without a value: docker takes it from its own environment, so the password is never in an argument list.
  return ctx.password === null ? { args: ["exec", ctx.server.container, ...inner] } : { args: ["exec", "-e", name, ctx.server.container, ...inner], env: { [name]: ctx.password } };
}

async function run(ctx: DbContext, inner: string[], what: string): Promise<string> {
  const e = exec(ctx, inner);
  return must(ctx.engine, e.args, what, { env: e.env, timeoutMs: DATA_TIMEOUT_MS });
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
    await run(ctx, ["psql", "-U", ctx.server.user, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", `CREATE DATABASE "${ctx.database}" TEMPLATE "${source(ctx)}"`], `creating ${ctx.database} from ${source(ctx)}`);
    return "template";
  },
  async whole(ctx) {
    // CREATE DATABASE … TEMPLATE is one statement: the database exists whole or not at all.
    return { whole: await postgres.exists(ctx), detail: "a copy by CREATE DATABASE … TEMPLATE exists whole or not at all" };
  },
  async createEmpty(ctx) {
    check(ctx);
    await run(ctx, ["psql", "-U", ctx.server.user, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", `CREATE DATABASE "${ctx.database}"`], `creating ${ctx.database}`);
  },
  async drop(ctx) {
    check(ctx);
    await run(ctx, ["psql", "-U", ctx.server.user, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", `DROP DATABASE IF EXISTS "${ctx.database}" WITH (FORCE)`], `dropping ${ctx.database}`);
  },
};

/** A table name the server-side copy quotes with backticks; anything else falls back to the dump. */
const TABLE = /^[A-Za-z0-9_$]{1,64}$/;

/**
 * MySQL and MariaDB have no CREATE DATABASE … TEMPLATE. The default copy is
 * server-side per table (CREATE TABLE … LIKE, then INSERT … SELECT), the
 * fastest simple copy measured in roadmap 0.5; a template holding views,
 * routines or triggers (which LIKE does not carry), or a table name outside
 * TABLE, is copied by dump into restore instead, as is copy: dump.
 */
function mysqlFamily(engine: "mysql" | "mariadb"): DatabaseStrategy {
  const client = engine === "mariadb" ? "mariadb" : "mysql";
  const dump = engine === "mariadb" ? "mariadb-dump" : "mysqldump";
  const sql = (ctx: DbContext, q: string, what: string): Promise<string> => run(ctx, [client, "-u", ctx.server.user, "-N", "-B", "-e", q], what);
  return {
    engine,
    port: 3306,
    async exists(ctx) {
      check(ctx);
      return (await sql(ctx, `SELECT 1 FROM information_schema.schemata WHERE schema_name = '${ctx.database}'`, "looking for the database")).trim() === "1";
    },
    async create(ctx) {
      check(ctx);
      const tpl = source(ctx);
      await run(ctx, [client, "-u", ctx.server.user, "-e", `CREATE DATABASE \`${ctx.database}\``], `creating ${ctx.database}`);
      if (ctx.server.copy === "server-side") {
        const others = await sql(
          ctx,
          `SELECT (SELECT COUNT(*) FROM information_schema.views WHERE table_schema = '${tpl}') + (SELECT COUNT(*) FROM information_schema.routines WHERE routine_schema = '${tpl}') + (SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema = '${tpl}')`,
          `reading what ${tpl} holds`,
        );
        const tables = (await sql(ctx, `SELECT table_name FROM information_schema.tables WHERE table_schema = '${tpl}' AND table_type = 'BASE TABLE' ORDER BY table_name`, `listing the tables of ${tpl}`))
          .split(/\r?\n/)
          .map((x) => x.trim())
          .filter(Boolean);
        if (Number(others.trim() || "0") === 0 && tables.every((t) => TABLE.test(t))) {
          if (tables.length) {
            const batch = ["SET FOREIGN_KEY_CHECKS=0;", ...tables.map((t) => `CREATE TABLE \`${ctx.database}\`.\`${t}\` LIKE \`${tpl}\`.\`${t}\`; INSERT INTO \`${ctx.database}\`.\`${t}\` SELECT * FROM \`${tpl}\`.\`${t}\`;`)].join(" ");
            await run(ctx, [client, "-u", ctx.server.user, "-e", batch], `copying ${tpl} into ${ctx.database}`);
          }
          return "server-side";
        }
      }
      // The pipe runs inside the server container's own shell; both names passed the SAFE pattern above.
      await run(ctx, ["sh", "-c", `${dump} -u ${ctx.server.user} --single-transaction --routines --triggers ${tpl} | ${client} -u ${ctx.server.user} ${ctx.database}`], `copying ${tpl} into ${ctx.database}`);
      return "dump";
    },
    async whole(ctx) {
      check(ctx);
      const tpl = source(ctx);
      const tablesOf = async (db: string): Promise<string[]> =>
        (await sql(ctx, `SELECT table_name FROM information_schema.tables WHERE table_schema = '${db}' AND table_type = 'BASE TABLE' ORDER BY table_name`, `listing the tables of ${db}`))
          .split(/\r?\n/)
          .map((x) => x.trim())
          .filter(Boolean);
      const othersOf = async (db: string): Promise<number> =>
        Number(
          (
            await sql(
              ctx,
              `SELECT (SELECT COUNT(*) FROM information_schema.views WHERE table_schema = '${db}') + (SELECT COUNT(*) FROM information_schema.routines WHERE routine_schema = '${db}') + (SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema = '${db}')`,
              `reading what ${db} holds`,
            )
          ).trim() || "0",
        );
      const want = await tablesOf(tpl);
      const have = await tablesOf(ctx.database);
      if (want.join("\n") !== have.join("\n")) return { whole: false, detail: `${have.length} of ${want.length} table(s) of ${tpl}` };
      if (!want.every((t) => TABLE.test(t))) return { whole: false, detail: `a table name of ${tpl} the check does not read` };
      if ((await othersOf(tpl)) !== (await othersOf(ctx.database))) return { whole: false, detail: `its views, routines and triggers differ from ${tpl}'s` };
      const rowsOf = async (db: string): Promise<Map<string, string>> =>
        new Map(
          want.length
            ? (await sql(ctx, want.map((t) => `SELECT '${t}', COUNT(*) FROM \`${db}\`.\`${t}\``).join(" UNION ALL "), `counting the rows of ${db}`))
                .split(/\r?\n/)
                .map((l) => l.trim().split(/\s+/))
                .filter((p) => p.length === 2)
                .map((p) => [p[0] as string, p[1] as string] as const)
            : [],
        );
      const a = await rowsOf(tpl);
      const b = await rowsOf(ctx.database);
      const off = want.filter((t) => a.get(t) === undefined || a.get(t) !== b.get(t));
      if (off.length) return { whole: false, detail: `rows differ from ${tpl} in ${off.join(", ")}` };
      // The contents too, not only the counts: CHECKSUM TABLE reads every row of both (a rare path, after a cut-off copy).
      const sumsOf = async (db: string): Promise<Map<string, string>> =>
        new Map(
          want.length
            ? (await sql(ctx, `CHECKSUM TABLE ${want.map((t) => `\`${db}\`.\`${t}\``).join(", ")}`, `reading the checksums of ${db}`))
                .split(/\r?\n/)
                .map((l) => l.trim().split(/\s+/))
                .filter((p) => p.length === 2)
                .map((p) => [(p[0] as string).slice((p[0] as string).indexOf(".") + 1), p[1] as string] as const)
            : [],
        );
      const sa = await sumsOf(tpl);
      const sb = await sumsOf(ctx.database);
      const changed = want.filter((t) => sa.get(t) === undefined || sa.get(t) === "NULL" || sa.get(t) !== sb.get(t));
      if (changed.length) return { whole: false, detail: `contents differ from ${tpl} in ${changed.join(", ")}` };
      const rows = [...a.values()].reduce((n, v) => n + Number(v), 0);
      return { whole: true, detail: `${want.length} table(s), ${rows} row(s)` };
    },
    async createEmpty(ctx) {
      check(ctx);
      await run(ctx, [client, "-u", ctx.server.user, "-e", `CREATE DATABASE \`${ctx.database}\``], `creating ${ctx.database}`);
    },
    async drop(ctx) {
      check(ctx);
      await run(ctx, [client, "-u", ctx.server.user, "-e", `DROP DATABASE IF EXISTS \`${ctx.database}\``], `dropping ${ctx.database}`);
    },
  };
}

export const mysql = mysqlFamily("mysql");
export const mariadb = mysqlFamily("mariadb");

export const STRATEGIES: Readonly<Record<DbEngine, DatabaseStrategy>> = { postgres, mysql, mariadb };

/** `ae_<project>_<slot>_<name>`, the database an environment owns. */
export const databaseName = (project: string, slot: number, name: string): string => `ae_${project.replace(/-/g, "_")}_${slot}_${name}`.slice(0, 63);

/**
 * Two-environments 1.5: the processes in the server container whose command line names `database` — a copy's client
 * that outlived the `docker exec` that began it (its process in the container runs on when that client dies). Read
 * from /proc by the container's own shell; the script holds no name, so it never finds itself. Null when the
 * container cannot be read that way (no shell, no /proc): the caller says so, nothing is claimed.
 */
export async function clientsOn(ctx: DbContext): Promise<{ pid: number; command: string }[] | null> {
  check(ctx);
  const script = 'for p in /proc/[0-9]*; do n=${p#/proc/}; [ "$n" = "$$" ] && continue; c=$(tr "\\000" " " < "$p/cmdline" 2>/dev/null) || continue; [ -n "$c" ] && printf "%s %s\\n" "$n" "$c"; done';
  const r = await ctx.engine.run(["exec", ctx.server.container, "sh", "-c", script]);
  if (r.code !== 0) return null;
  const word = new RegExp(`(^|[^A-Za-z0-9_$])${ctx.database}([^A-Za-z0-9_$]|$)`);
  return r.stdout
    .split(/\r?\n/)
    .map((l) => /^(\d+) (.*)$/.exec(l.trim()))
    .filter((m): m is RegExpExecArray => m !== null && word.test(m[2] as string))
    .map((m) => ({ pid: Number(m[1]), command: (m[2] as string).trim() }));
}

/** Joins the server to a network of the environment (idempotent). */
export async function connectServer(engine: Engine, container: string, network: string): Promise<void> {
  const r = await engine.run(["network", "connect", network, container]);
  if (r.code !== 0 && !/already exists|already attached|endpoint with name .* already exists/i.test(r.stderr)) {
    throw refused(`the database server ${container} could not join ${network}: ${r.stderr.trim().split(/\r?\n/).pop() ?? ""}`);
  }
}

/** Takes the server off a network of the environment; true when it was on it (the engine refuses otherwise). */
export async function disconnectServer(engine: Engine, container: string, network: string): Promise<boolean> {
  return (await engine.run(["network", "disconnect", "-f", network, container])).code === 0;
}
