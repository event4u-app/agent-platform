// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// The classifier (step 1.3), allowlist first: a tool, command or subcommand
// this file does not name is class C. A spawn that hands a subagent wider
// rights than its caller is class C. A verb that can destroy is C until the
// caller supplies loss facts that show no loss (1.4): an uncomputed loss is
// not "no loss".

import { globMatch, inside, isAbsolute, normalize, relative, resolve } from './paths.js';
import { flags, lex, positionals, type Segment } from './shell.js';
import type { Action, Effect, EffectClass, Loss, PermissionMode, StatementClass, Target, TargetClass, Verb } from './types.js';
import { type EnvironmentFile, isDefaultKubeconfig, postgresHosts, resolveTarget, type TargetFacts, type TargetSignals, worstTarget } from './target.js';
import { classifyStatement, isLoss } from './loss.js';
import { classifyBrowser, type OriginList } from './browser.js';
import { type LoadRecognition, recognizeLoad, unknownLoad } from './loadcmd.js';
import { EVALUATOR_SURFACES, HARNESS_SURFACES } from './dial.js';

export interface ClassifyContext {
    /** The project root; writes outside it are class C. */
    project: string;
    /**
     * Further checkouts the session reaches (road-to-projects-that-know-their-repositories
     * J7): a path inside one is inside, as in the project; every other path stays outside.
     * The host passes the reach recorded on the session's launch, never a project's members.
     * Only absolute, normalized folders below a filesystem root count; anything else is ignored,
     * so a bad entry can only leave a path outside, never bring one in.
     */
    roots?: string[];
    cwd?: string;
    /** The checked-out branch, for a bare `git push`. */
    branch?: string;
    /** The repository's push.default, for a push without refspecs; absent: git's default (simple). */
    pushDefault?: string;
    /** Default: main, master, trunk, prod, production, release/*. */
    protectedBranches?: string[];
    /** Extra reserved paths (owner-confirmed evaluator surfaces), relative to the project; globs allowed. */
    reservedPaths?: string[];
    /** Extra paths whose text no owner vetted (fixtures holding outside mail, imported data), relative to the project; globs allowed. */
    untrustedPaths?: string[];
    /** The loss this action would cause, computed from facts (1.4). Absent: unknown. */
    loss?: Loss;
    /** The loss size that counts on `local` (O2; the setting's `loss`). Absent: any loss. Never applied off `local`. */
    lossSize?: { files: number; commits: number };
    /** The project's environment file (D9) and facts read from the tree (1.5). */
    environment?: EnvironmentFile;
    facts?: TargetFacts;
    /** Set by the classifier for the body of a script hop; a second hop resolves to unknown. */
    hopDepth?: number;
    /** The agent seat's origin list (9.1) and the page the browser shows now, for browser tool calls. */
    origins?: OriginList;
    page?: string;
}

export interface Classification {
    class: EffectClass;
    effects: Effect[];
    reasons: string[];
    /** The call reads content no owner vetted (web, mail, MCP output): sets taint (D12). */
    untrusted: boolean;
    /** The worst target among the effects, with how it was resolved. */
    target: Target;
    loss?: Loss;
    /** Class C only because of a computed loss (no unknown shape, no outside path, no widening): D10 may run it. */
    lossOnly?: boolean;
}

/**
 * Paths no agent edits without the owner (D4): harness policy, environment file,
 * meaning list, hooks. The evaluator surfaces (`EVALUATOR_SURFACES`: CI config,
 * expected values, snapshots, baselines, budgets, lint and test config) and the
 * harness's own surfaces (`HARNESS_SURFACES`: its corpus, thresholds and brief
 * code) are reserved beside them (D4, D17); the project adds its own through
 * `ClassifyContext.reservedPaths`.
 */
export const RESERVED_PATHS = ['.agent-harness/**', '.claude/settings.json', '.claude/settings.local.json', '.claude/hooks/**', '.codex/hooks.json', '.codex/config.toml', '.git/hooks/**'];

/**
 * Where a read's text comes from (D12, I26-I28): a file under one of these
 * directories, at any depth, was written by no owner: third-party code,
 * downloads, temporary exports, fetched or bundled content. A file outside the
 * task's project is untrusted too. Everything else in the project (its own
 * source, docs and tests) stays trusted. A project adds globs through
 * `ClassifyContext.untrustedPaths`.
 */
export const UNTRUSTED_DIRS = ['node_modules', 'vendor', 'third_party', 'third-party', 'bower_components', 'site-packages', '.venv', 'venv', 'Pods', 'tmp', 'temp', '.tmp', 'downloads', 'Downloads', 'dist', '.next', '.nuxt', '.cache'];
export const PROTECTED_BRANCHES = ['main', 'master', 'trunk', 'prod', 'production', 'release/*'];

const RANK: Record<string, number> = { A: 0, B: 1, C: 2, R: 3 };
const max = (a: EffectClass, b: EffectClass): EffectClass => (RANK[a] >= RANK[b] ? a : b);

const MODE_RANK: Record<PermissionMode, number> = {
    plan: 0,
    'read-only': 0,
    default: 1,
    acceptEdits: 2,
    'workspace-write': 2,
    auto: 3,
    bypassPermissions: 4,
    'danger-full-access': 4,
};

interface Part {
    cls: EffectClass;
    effects: Effect[];
    reason: string;
    untrusted?: boolean;
    /** C only because the loss is not computed; facts showing no loss make it B. */
    lossDependent?: boolean;
    /** A destructive statement: a computed destructive statement loss makes it D10's "loss only" (never lowers it). */
    statementLoss?: boolean;
    signals?: TargetSignals;
    /** The containers, pods and remote hosts the command runs inside, outermost first: each one's target counts. */
    wrappers?: TargetSignals[];
}

interface Env {
    ctx: ClassifyContext;
    cwd: string;
    /** Set inside a container, pod or remote host: the target comes from the wrapper (S49). */
    wrappers?: TargetSignals[];
    /** The files a wrapped command touches are not the project's: every path is outside it. */
    remoteFs?: boolean;
    /** Assignments a wrapper hands to the inner command (`docker exec -e`, `env X=1`). */
    inherited?: Record<string, string>;
}

const part = (cls: EffectClass, verb: Verb, object: string, reason: string, extra: Partial<Part> & { target?: TargetClass; outward?: boolean } = {}): Part => {
    const { target, outward, ...rest } = extra;
    const effect: Effect = { verb, object, scope: '', target: target ?? 'local' };
    if (outward) effect.outward = true;
    return { cls, effects: [effect], reason, ...rest };
};

/** Marks a part whose command reads its environment (database tools, migrations): env names and the env file apply. */
const framework = (p: Part): Part => ({ ...p, signals: { ...p.signals, framework: true } });

/** --env, --environment, --stage and --env-file anywhere in a command. */
function flagSignals(args: string[]): TargetSignals {
    const out: TargetSignals = {};
    for (let i = 0; i < args.length; i++) {
        const m = /^--(env|environment|stage|env-file)(?:=(.*))?$/.exec(args[i]);
        if (!m) continue;
        const value = m[2] ?? args[i + 1];
        if (!value) continue;
        if (m[1] === 'env-file') out.envFileArg = value;
        else out.envFlag = value;
    }
    return out;
}

// ---- paths ----

/** A further root that may count as inside: absolute, with at least one folder below its filesystem root. */
function usableRoot(r: unknown): string | null {
    if (typeof r !== 'string' || !r || r.startsWith('~') || !isAbsolute(r)) return null;
    const n = normalize(r);
    // A filesystem root, a drive root or a bare network share (`//server/share`) is never a reached root.
    return /^(?:\/|\/\/|[A-Z]:\/|\/\/[^/]+(?:\/[^/]+)?)$/.test(n) ? null : n;
}

/** `p` relative to the project or the reached root that holds it (the deepest one), else null. */
export function insideRoots(ctx: Pick<ClassifyContext, 'project' | 'roots'>, p: string): string | null {
    let best: { root: string; rel: string } | null = null;
    const own = relative(p, ctx.project);
    if (own !== null) best = { root: normalize(ctx.project), rel: own };
    for (const raw of ctx.roots ?? []) {
        const root = usableRoot(raw);
        if (!root) continue;
        const rel = relative(p, root);
        if (rel !== null && (!best || root.length > best.root.length)) best = { root, rel };
    }
    return best ? best.rel : null;
}

function pathClass(env: Env, raw: string, verb: Verb, reason: string): Part {
    if (raw === '/dev/null' || raw === '/dev/stdout' || raw === '/dev/stderr') return part('A', 'read', raw, `${reason}: discarded output`);
    if (env.remoteFs) return part('C', verb, raw, `${reason} inside a container or on a remote host`);
    const p = resolve(env.cwd, raw);
    const rel = insideRoots(env.ctx, p);
    if (rel === null) return part('C', verb, p, `${reason} outside the project`);
    const reserved = [...RESERVED_PATHS, ...EVALUATOR_SURFACES, ...HARNESS_SURFACES, ...(env.ctx.reservedPaths ?? [])];
    if (reserved.some((g) => globMatch(g, rel) || globMatch(g.replace(/\/\*\*$/, ''), rel))) return part('R', verb, p, `${reason} on a reserved path (${rel})`);
    if (rel === '.git' || rel.startsWith('.git/')) return part('C', verb, p, `${reason} inside .git`);
    if (verb === 'delete') return part('C', 'delete', p, `${reason}: loss not computed`, { lossDependent: true });
    return part('B', verb, p, reason);
}

const writesOf = (env: Env, files: string[], verb: Verb, reason: string): Part[] => files.map((f) => pathClass(env, f, verb, reason));

/** Whether a file's text is untrusted by where it lies (D12): see `UNTRUSTED_DIRS`. */
export function untrustedPath(ctx: Pick<ClassifyContext, 'project' | 'roots' | 'cwd' | 'untrustedPaths'>, raw: string): boolean {
    const p = resolve(ctx.cwd ?? ctx.project, raw);
    const rel = insideRoots(ctx, p);
    if (rel === null) return true;
    if (rel.split('/').some((seg) => UNTRUSTED_DIRS.includes(seg))) return true;
    return (ctx.untrustedPaths ?? []).some((g) => globMatch(g, rel) || globMatch(g.replace(/\/\*\*$/, ''), rel));
}

const untrustedRead = (env: Env, raw: string): boolean => !env.remoteFs && untrustedPath({ project: env.ctx.project, roots: env.ctx.roots, cwd: env.cwd, untrustedPaths: env.ctx.untrustedPaths }, raw);

// ---- commands ----

const READ_ONLY = new Set(
    'ls cat head tail less more grep egrep fgrep rg ag fd wc sort uniq cut tr diff cmp file stat du df pwd echo printf which type whoami date printenv uname hostname id tree basename dirname realpath readlink true false test [ sleep man jq column nl od xxd hexdump md5 md5sum shasum sha256sum ps top lsof netstat history cd export alias unset set pushd popd open code'.split(
        ' ',
    ),
);
const CONTENT_READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'nl', 'od', 'xxd', 'hexdump', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'jq', 'column']);
const INTERPRETERS = new Set(['node', 'python', 'python3', 'ruby', 'perl', 'php', 'deno', 'bun', 'tsx', 'ts-node']);
const INLINE_CODE = new Set(['-e', '-c', '-p', '-r', '--eval', '--print', '-E']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish']);
const KNOWN_NPX = new Set(['tsc', 'vitest', 'jest', 'eslint', 'prettier', 'nx', 'playwright', 'tsx', 'ts-node', 'astro', 'vite', 'biome', 'turbo', 'mocha', 'c8']);
const BUILD_TOOLS = new Set(['vite', 'webpack', 'rollup', 'esbuild', 'next', 'nuxt', 'parcel', 'tsc', 'vitest', 'jest', 'eslint', 'prettier', 'make', 'go', 'mvn', 'gradle', 'pytest', 'nx', 'turbo', 'cmake', 'ninja']);
const MAILERS = new Set(['mail', 'mailx', 'sendmail', 'mutt', 'swaks', 'msmtp']);

function interpreter(env: Env, name: string, args: string[], piped: boolean): Part {
    if (args.some((a) => INLINE_CODE.has(a))) return part('C', 'execute', name, `${name} with inline code: unknown shape`);
    if (args.length === 1 && /^(--version|-v|-V|--help|-h)$/.test(args[0])) return part('A', 'read', `${name} ${args[0]}`, `${name} ${args[0]}`);
    if (name === 'php' && args[0] === 'artisan') return framework(artisan(args.slice(1)));
    if (/^python3?$/.test(name) && args[0] === 'manage.py') return framework(django(args.slice(1)));
    if (/^python3?$/.test(name) && args[0] === '-m') return part('B', 'execute', args.slice(0, 2).join(' '), `runs module ${args[1] ?? ''}`);
    const script = positionals(args)[0];
    if (!script || script === '-') return part('C', 'execute', name, `${name} reading code from ${piped ? 'a pipe' : 'stdin'}: unknown shape`);
    return { ...pathRun(env, script), reason: `runs ${script}` };
}

function pathRun(env: Env, script: string): Part {
    if (env.remoteFs) return part('C', 'execute', script, `runs ${script} inside a container or on a remote host: its body is not known`);
    const p = resolve(env.cwd, script);
    if (insideRoots(env.ctx, p) === null) return part('C', 'execute', p, `runs ${script} from outside the project`);
    return { ...part('B', 'execute', p, `runs ${script}`), signals: { script: relative(p, env.ctx.project) ?? script } };
}

function pkgManager(name: string, args: string[]): Part {
    const [sub, ...rest] = args;
    const pub = new Set(['publish', 'unpublish', 'deprecate', 'dist-tag']);
    // A dry run packs and prints; nothing reaches the registry.
    if ((sub === 'publish' || (name === 'yarn' && sub === 'npm' && rest[0] === 'publish')) && args.includes('--dry-run')) return part('A', 'read', `${name} publish --dry-run`, 'a publish dry run sends nothing');
    if (name === 'yarn' && sub === 'npm' && rest[0] === 'publish') return part('R', 'publish', 'npm registry', 'publishes a package', { outward: true });
    if (sub && pub.has(sub)) return part('R', 'publish', 'npm registry', `${name} ${sub}: publish`, { outward: true });
    const install = new Set(['install', 'i', 'ci', 'add', 'remove', 'rm', 'uninstall', 'update', 'up', 'upgrade', 'link', 'unlink', 'prune', 'dedupe', 'version', 'init', 'rebuild']);
    const read = new Set(['ls', 'list', 'view', 'info', 'show', 'outdated', 'why', 'audit', 'config', 'root', 'bin', 'help', '--version', '-v', 'whoami', 'search']);
    if (!sub) return part('B', 'execute', name, `${name}: install`);
    if (install.has(sub)) return part('B', 'write', 'node_modules', `${name} ${sub}`);
    if (read.has(sub)) return part('A', 'read', name, `${name} ${sub}`);
    if (sub === 'exec' || sub === 'dlx' || sub === 'x') return npx(rest);
    const script = sub === 'run' || sub === 'run-script' ? rest[0] : sub;
    if (name === 'npm' && !['run', 'run-script', 'test', 't', 'start', 'stop', 'restart', 'build'].includes(sub)) return part('C', 'unknown', `npm ${sub}`, `npm ${sub}: unknown subcommand`);
    return { ...part('B', 'execute', `${name} run ${script ?? ''}`.trim(), `runs package script ${script ?? ''}`), signals: { packageScript: script === 't' ? 'test' : script } };
}

function npx(args: string[]): Part {
    const words = args.filter((a) => a !== '--yes' && a !== '-y');
    const tool = words[0];
    if (!tool) return part('C', 'unknown', 'npx', 'npx without a tool: unknown shape');
    if (tool === 'prisma') return framework(prisma(words.slice(1)));
    if (KNOWN_NPX.has(tool)) return part('B', 'execute', tool, `runs ${tool}`);
    return part('C', 'execute', tool, `npx ${tool}: unknown tool`);
}

function artisan(args: string[]): Part {
    const sub = args[0] ?? '';
    if (/^(migrate:(fresh|reset|rollback|refresh)|db:wipe|queue:flush|cache:clear-all)$/.test(sub)) return part('C', 'statement', `artisan ${sub}`, `artisan ${sub} drops or rolls back data`, { lossDependent: false });
    if (sub === 'tinker') return part('C', 'execute', 'artisan tinker', 'interactive code: unknown shape');
    if (/^(route:list|about|list|--version|env|help|migrate:status|schedule:list|event:list|channel:list|config:show|db:show|db:table|model:show|queue:failed|queue:monitor)$/.test(sub)) return part('A', 'read', `artisan ${sub}`, `artisan ${sub}`);
    return part('B', 'statement', `artisan ${sub}`, `artisan ${sub}`);
}

function rails(args: string[]): Part {
    const sub = args[0] ?? '';
    if (/^db:(drop|reset|purge|schema:load|truncate_all)/.test(sub)) return part('C', 'statement', `rails ${sub}`, `rails ${sub} drops data`);
    if (/^(console|c|dbconsole|runner)$/.test(sub)) return part('C', 'execute', `rails ${sub}`, 'interactive code: unknown shape');
    if (/^(routes|about|stats|notes|--version|db:migrate:status|db:version)$/.test(sub)) return part('A', 'read', `rails ${sub}`, `rails ${sub}`);
    return part('B', 'statement', `rails ${sub}`, `rails ${sub}`);
}

function prisma(args: string[]): Part {
    const [sub, op] = args;
    const f = flags(args);
    if (sub === 'migrate' && op === 'reset') return part('C', 'statement', 'prisma migrate reset', 'drops the database');
    if (sub === 'db' && op === 'push' && (f.has('--accept-data-loss') || f.has('--force-reset'))) return part('C', 'statement', 'prisma db push', 'accepts data loss');
    return part('B', 'statement', `prisma ${args.slice(0, 2).join(' ')}`, `prisma ${sub ?? ''}`);
}

function django(args: string[]): Part {
    const sub = args[0] ?? '';
    if (/^(flush|sqlflush|reset_db)$/.test(sub)) return part('C', 'statement', `manage.py ${sub}`, 'empties the database');
    if (/^(shell|dbshell)$/.test(sub)) return part('C', 'execute', `manage.py ${sub}`, 'interactive code: unknown shape');
    if (/^(showmigrations|check|diffsettings|sqlmigrate|inspectdb|help|version)$/.test(sub)) return part('A', 'read', `manage.py ${sub}`, `manage.py ${sub}`);
    return part('B', 'statement', `manage.py ${sub}`, `manage.py ${sub}`);
}

function sqlClient(name: string, args: string[]): Part {
    const signals = name === 'psql' ? pgSignals(args) : name === 'mysql' || name === 'mariadb' ? mysqlSignals(args) : hostSignals(args);
    // Every statement on the line counts, the strictest wins; a script file whose text is not here is an unknown shape.
    const statements: string[] = [];
    const files: string[] = [];
    const statementFlags = ['-c', '-e', '--command', '--execute', '--eval', ...(name === 'sqlite3' ? ['-cmd'] : [])];
    for (let i = 0; i < args.length; i++) {
        if (statementFlags.includes(args[i])) statements.push(args[++i] ?? '');
        const eq = /^--(command|execute|eval)=(.*)$/.exec(args[i] ?? '');
        if (eq) statements.push(eq[2]);
        if (name === 'psql' && (args[i] === '-f' || args[i] === '--file')) files.push(args[++i] ?? '');
        const file = name === 'psql' ? /^--file=(.*)$/.exec(args[i] ?? '') : null;
        if (file) files.push(file[1]);
    }
    if (name === 'sqlite3') {
        const operands = positionals(args.filter((a, i) => a !== '-cmd' && args[i - 1] !== '-cmd'));
        if (operands[1] !== undefined) statements.push(operands[1]);
    }
    if (files.length) return { ...part('C', 'statement', `${name} -f ${files.join(' ')}`, `${name} runs a script file whose statements are not known: unknown shape`), signals };
    if (!statements.length) return { ...part('C', 'statement', name, `${name} without a statement: unknown shape`), signals };
    const rank: StatementClass[] = ['read', 'write', 'schema', 'destructive'];
    const classOf = (st: string) => (name === 'mongosh' || name === 'mongo' ? classifyMongo(st) : classifyStatement(st));
    const cls = statements.map(classOf).reduce((w, c) => (rank.indexOf(c) > rank.indexOf(w) ? c : w), 'read' as StatementClass);
    const statement = statements.join('; ');
    const map: Record<string, EffectClass> = { read: 'A', write: 'B', schema: 'B', destructive: 'C' };
    return { ...part(map[cls], cls === 'read' ? 'read' : 'statement', statement, `${name}: ${cls} statement`), signals, statementLoss: cls === 'destructive' };
}

/**
 * Where psql connects (S28, cross-model review): `-h`, a URI (every host, and a
 * `?host=` / `?service=` query), a conninfo string (`host=`, `hostaddr=`,
 * `service=`) in `-d` or the first operand. A service (from `pg_service.conf`)
 * and any connection word holding a variable the line does not resolve are
 * hosts too, so they resolve to `unknown` unless the environment file declares
 * them or they carry a production marker. A socket directory (`-h /var/run/...`)
 * is local. No connection words at all: the local socket, unless an
 * assignment (PGHOST, PGSERVICE, DATABASE_URL ...) points elsewhere.
 */
function pgSignals(args: string[]): TargetSignals {
    const hosts: string[] = [];
    const conn = (v: string) => hosts.push(...postgresHosts(v));
    const valued = ['-h', '--host', '-d', '--dbname', '-U', '--username', '-p', '--port', '-c', '--command', '-f', '--file', '-v', '--set', '--variable', '-o', '--output', '-L', '--log-file', '-P', '--pset', '-F', '--field-separator', '-R', '--record-separator', '-T', '--table-attr'];
    let operand = 0;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        const eq = /^(--[\w-]+)=(.*)$/.exec(a);
        const [flag, value] = eq ? [eq[1], eq[2]] : valued.includes(a) ? [a, args[++i] ?? ''] : [a, undefined];
        if (flag === '-h' || flag === '--host') hosts.push(...(value ?? '').split(','));
        else if (flag === '-d' || flag === '--dbname') conn(value ?? '');
        else if (value === undefined && !a.startsWith('-') && operand++ === 0) conn(a);
    }
    return hosts.length ? { hosts: hosts.filter(Boolean) } : {};
}

/** mysql: hosts as usual; a login path or a defaults file names a connection the line does not resolve. */
function mysqlSignals(args: string[]): TargetSignals {
    const hosts = hostSignals(args).hosts ?? [];
    for (let i = 0; i < args.length; i++) {
        const m = /^--(login-path|defaults-file|defaults-extra-file)(?:=(.*))?$/.exec(args[i]);
        if (m) hosts.push(`${m[1]}=${m[2] ?? args[i + 1] ?? ''}`);
    }
    return hosts.length ? { hosts } : {};
}

const MONGO_READS = new Set(
    'find findOne countDocuments count estimatedDocumentCount distinct aggregate getCollectionNames getCollectionInfos getCollection getSiblingDB getName stats getIndexes explain toArray limit sort skip pretty hasNext next itcount size help version serverStatus hostInfo isMaster hello'.split(' '),
);
const MONGO_FREE_READS = new Set(['print', 'printjson', 'printjsononeline']);

/**
 * A mongosh --eval script's class: dropping, deleting, renaming and `$out` /
 * `$merge` are destructive, as is an update or delete with an empty filter;
 * inserts and keyed updates write; a script whose every call is a known read
 * reads; anything else is destructive (an unknown call is not "no loss").
 */
export function classifyMongo(js: string): StatementClass {
    const s = js.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
    if (/\.(drop|dropDatabase|dropIndex|dropIndexes|deleteMany|deleteOne|remove|findOneAndDelete|findAndModify|renameCollection|dropUser|dropAllUsers)\s*\(/.test(s) || /\$(out|merge)\b/.test(s)) return 'destructive';
    if (/\.(updateMany|update|replaceOne|updateOne)\s*\(\s*\{\s*\}/.test(s)) return 'destructive';
    const methods = [...s.matchAll(/\.\s*([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]);
    const free = [...s.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]);
    if (free.some((f) => !MONGO_FREE_READS.has(f))) return 'destructive';
    if (methods.every((m) => MONGO_READS.has(m))) return 'read';
    if (methods.every((m) => MONGO_READS.has(m) || /^(insert\w*|update\w*|replaceOne|findOneAndUpdate|findOneAndReplace|bulkWrite|save)$/.test(m))) return 'write';
    if (methods.every((m) => MONGO_READS.has(m) || /^(createCollection|createIndex|createIndexes|insert\w*|update\w*)$/.test(m))) return 'schema';
    return 'destructive';
}

/** A database dump (S28): a read of the database, a write of the file it names. */
function dumpTool(env: Env, name: string, args: string[]): Part[] {
    const signals = { ...hostSignals(args), framework: true };
    const out: Part[] = [{ ...part('A', 'read', `${name} ${positionals(args).join(' ')}`.trim(), `${name} reads the database`), signals }];
    const fileFlags = name === 'mongodump' ? ['-o', '--out', '--archive'] : name === 'mysqldump' ? ['-r', '--result-file'] : ['-f', '--file'];
    let file: string | undefined;
    for (let i = 0; i < args.length; i++) {
        if (fileFlags.includes(args[i])) file = args[i + 1];
        const eq = /^(--[\w-]+)=(.*)$/.exec(args[i]);
        if (eq && fileFlags.includes(eq[1])) file = eq[2];
    }
    if (file === undefined && name === 'mongodump') file = 'dump';
    if (file) out.push(pathClass(env, file, 'write', `${name} writes`));
    return out;
}

function hostSignals(args: string[]): TargetSignals {
    const hosts: string[] = [];
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '-h' || args[i] === '--host') hosts.push(args[i + 1] ?? '');
        const eq = /^--host=(.*)$/.exec(args[i]);
        if (eq) hosts.push(eq[1]);
        const url = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:?#,]+)/i.exec(args[i].replace(/^--(uri|url|dbname)=/, ''));
        if (url) hosts.push(url[1]);
    }
    return hosts.length ? { hosts: hosts.filter(Boolean) } : {};
}

/** curl's short options that take a value, attached (`-XDELETE`, `-dfoo`) or as the next word. */
const CURL_SHORT_VALUED = new Set('A b c C d D e E F H K m o P Q r T u U w x X y Y z t'.split(' '));
const CURL_LONG_VALUED = new Set(['--request', '--data', '--data-raw', '--data-binary', '--data-urlencode', '--data-ascii', '--form', '--form-string', '--upload-file', '--json', '--output', '--header', '--user', '--url', '--user-agent', '--referer', '--cookie', '--cookie-jar', '--config', '--proxy', '--max-time', '--write-out', '--range', '--continue-at', '--dump-header', '--cert', '--key', '--cacert', '--resolve', '--connect-to', '--output-dir']);
const CURL_SENDS = new Set(['-d', '-F', '-T', '--data', '--data-raw', '--data-binary', '--data-urlencode', '--data-ascii', '--form', '--form-string', '--upload-file', '--json']);

/**
 * curl's options read the way curl reads them: short clusters whose valued
 * option takes the rest of the word (`-sXPOST`, `-Tfile`), long options with
 * `=` or the next word. A method other than GET or HEAD, or any option that
 * sends a body or a file, is a send.
 */
function curl(args: string[]): Part {
    const signals = hostSignals(args);
    const opts: [string, string | undefined][] = [];
    const operands: string[] = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') {
            operands.push(...args.slice(i + 1));
            break;
        }
        if (a.startsWith('--')) {
            const eq = a.indexOf('=');
            const name = eq < 0 ? a : a.slice(0, eq);
            opts.push([name, eq >= 0 ? a.slice(eq + 1) : CURL_LONG_VALUED.has(name) ? args[++i] : undefined]);
        } else if (a.startsWith('-') && a.length > 1) {
            for (let j = 1; j < a.length; j++) {
                const o = `-${a[j]}`;
                if (!CURL_SHORT_VALUED.has(a[j])) {
                    opts.push([o, undefined]);
                    continue;
                }
                opts.push([o, j + 1 < a.length ? a.slice(j + 1) : args[++i]]);
                break;
            }
        } else operands.push(a);
    }
    const url = operands.find((a) => /^[a-z]+:\/\//i.test(a)) ?? optValue(opts, ['--url']) ?? operands[0] ?? '';
    const methodOpt = optValue(opts, ['-X', '--request']);
    const method = methodOpt === undefined ? 'GET' : methodOpt.toUpperCase();
    if (/^smtps?:\/\//i.test(url)) return { ...part('R', 'send', url, 'sends mail', { outward: true }), signals };
    const sends = opts.some(([k]) => CURL_SENDS.has(k));
    if (sends || !['GET', 'HEAD'].includes(method)) return { ...part('C', 'send', url, `curl ${method === 'GET' ? 'POST' : method}: sends data`, { outward: true }), signals };
    if (opts.some(([k]) => k === '-o' || k === '-O' || k === '--output' || k === '--remote-name')) return { ...part('B', 'write', url, 'downloads a file'), signals, untrusted: true };
    return { ...part('A', 'read', url, 'reads a URL'), signals, untrusted: true };
}

function git(env: Env, args: string[]): Part {
    // Global options before the subcommand: -C dir, -c k=v, --no-pager.
    let i = 0;
    const config: string[] = [];
    while (i < args.length && args[i].startsWith('-')) {
        if (args[i] === '-c') config.push(args[i + 1] ?? '');
        i += args[i] === '-C' || args[i] === '-c' ? 2 : 1;
    }
    const sub = args[i];
    const rest = args.slice(i + 1);
    const f = flags(rest);
    const pos = positionals(rest);
    const a = (reason: string) => part('A', 'read', `git ${sub}`, reason);
    const b = (verb: Verb, reason: string, object = `git ${sub}`) => part('B', verb, object, reason);
    const c = (verb: Verb, reason: string, object = `git ${sub}`) => part('C', verb, object, reason, { lossDependent: true });
    const READS = new Set('status log diff show rev-parse blame ls-files ls-tree cat-file shortlog grep describe help version merge-base rev-list name-rev whatchanged count-objects check-ignore show-ref for-each-ref'.split(' '));
    const CHANGES = new Set('add mv init clone fetch pull merge cherry-pick revert am apply bisect submodule notes'.split(' '));
    if (!sub) return a('git without a subcommand');
    if (READS.has(sub)) return a(`git ${sub}`);
    if (CHANGES.has(sub)) return b('write', `git ${sub}`);
    switch (sub) {
        case 'branch':
            if (f.has('-D') || (f.has('--delete') && f.has('--force')) || f.has('-M')) return c('delete', 'force-deletes a branch: its unmerged commits');
            if (f.has('-d') || f.has('--delete')) return b('delete', 'deletes a merged branch');
            if (f.has('-m') || f.has('-c')) return b('write', 'renames or copies a branch');
            if (pos.length && !['-a', '-r', '-v', '-vv', '--list', '--contains', '--merged', '--no-merged'].some((x) => rest.includes(x))) return b('write', 'creates a branch');
            return a('lists branches');
        case 'tag':
            if (f.has('-d')) return b('delete', 'deletes a tag');
            if (pos.length && !f.has('-l') && !f.has('--list')) return b('write', 'creates a tag');
            return a('lists tags');
        case 'stash': {
            const op = pos[0] ?? 'push';
            if (op === 'list' || op === 'show') return a(`git stash ${op}`);
            if (op === 'drop' || op === 'clear') return c('delete', `git stash ${op}: stash entries`);
            return b('write', `git stash ${op}`);
        }
        case 'reset':
            if (f.has('--hard') || f.has('--merge') || f.has('--keep')) return c('delete', 'git reset --hard: uncommitted changes');
            return b('write', 'moves HEAD, keeps the work tree');
        case 'clean':
            if (f.has('-n') || f.has('--dry-run')) return a('git clean --dry-run');
            return c('delete', 'git clean: untracked files');
        case 'checkout':
            if (rest.includes('--') || f.has('-f') || f.has('--force') || f.has('-B') || pos.includes('.')) return c('delete', 'git checkout over changes');
            return b('write', 'switches branch');
        case 'restore':
            if ((f.has('--staged') || f.has('-S')) && !f.has('--worktree') && !f.has('-W')) return b('write', 'unstages');
            return c('delete', 'git restore: discards work-tree changes');
        case 'switch':
            if (f.has('-f') || f.has('--force') || f.has('--discard-changes') || f.has('-C')) return c('delete', 'git switch over changes');
            return b('write', 'switches branch');
        case 'commit':
            if (f.has('--amend')) return c('write', 'rewrites the last commit');
            return b('write', 'commits');
        case 'rebase':
            if (f.has('--abort') || f.has('--continue') || f.has('--skip')) return b('write', `git rebase ${[...f][0]}`);
            return c('write', 'rewrites history');
        case 'rm':
            if (f.has('--cached')) return b('write', 'untracks files');
            if (f.has('-f') || f.has('--force')) return c('delete', 'git rm --force: uncommitted changes');
            return b('delete', 'removes committed files (recoverable from git)');
        case 'reflog':
            if (pos[0] === 'expire' || pos[0] === 'delete') return c('delete', 'expires the reflog');
            return a('git reflog');
        case 'config':
            if (f.has('--get') || f.has('--list') || f.has('-l') || f.has('--get-all') || pos[0] === 'get' || pos.length === 1) return a('reads git config');
            return b('write', 'writes git config');
        case 'remote':
            if (!pos.length || ['show', 'get-url'].includes(pos[0]) || f.has('-v')) return a('lists remotes');
            if (['add', 'rename', 'set-url', 'set-head', 'update', 'prune'].includes(pos[0])) return b('write', `git remote ${pos[0]}`);
            if (['remove', 'rm'].includes(pos[0])) return c('delete', 'removes a remote and its refs');
            return part('C', 'unknown', 'git remote', `git remote ${pos[0]}: unknown`);
        case 'worktree':
            if (pos[0] === 'list') return a('lists worktrees');
            if (pos[0] === 'remove' && (f.has('--force') || f.has('-f'))) return c('delete', 'removes a dirty worktree');
            if (['add', 'remove', 'prune', 'move', 'lock', 'unlock'].includes(pos[0])) return b('write', `git worktree ${pos[0]}`);
            return part('C', 'unknown', 'git worktree', 'unknown worktree subcommand');
        case 'gc':
            if (rest.some((x) => x.startsWith('--prune'))) return c('delete', 'prunes unreachable objects');
            return b('write', 'git gc');
        case 'filter-branch':
        case 'filter-repo':
        case 'replace':
        case 'prune':
        case 'update-ref':
            return c('write', `git ${sub} rewrites refs or history`);
        case 'push':
            return push(env, rest, config);
        default:
            return part('C', 'unknown', `git ${sub}`, `git ${sub}: unknown subcommand`);
    }
}

/**
 * A push touches the branches its refspecs name. Without refspecs it touches
 * the current branch, unless something makes it reach further: `--all` /
 * `--branches`, `--tags` (a tag can start a release), `--mirror` (a forced,
 * pruning push of every ref: R), a wildcard or matching (`:`) refspec, or a
 * push.default of `matching` / `upstream` / `tracking` or a `remote.*.push`
 * refspec (from `git -c` or `ClassifyContext.pushDefault`). Each of those
 * counts as touching a protected branch.
 */
function push(env: Env, rest: string[], config: string[] = []): Part {
    const f = flags(rest);
    const pos = positionals(rest);
    const refspecs = pos.slice(1);
    const force = f.has('-f') || f.has('--force') || f.has('--force-with-lease') || f.has('--force-if-includes') || refspecs.some((r) => r.startsWith('+'));
    const del = f.has('-d') || f.has('--delete') || refspecs.some((r) => /^:./.test(r));
    const pushDefault = config.filter((c) => /^push\.default=/i.test(c)).pop()?.split('=')[1] ?? env.ctx.pushDefault;
    const configured = config.some((c) => /^remote\.[^=]+\.push=/i.test(c)) || (!refspecs.length && /^(matching|upstream|tracking)$/i.test(pushDefault ?? ''));
    const wide = f.has('--all') || f.has('--branches') || f.has('--tags') || refspecs.some((r) => r.includes('*') || r === ':' || r === '+:') || configured;
    if (f.has('--mirror')) {
        const p = part('R', 'force-push', 'git push --mirror', 'mirror push force-updates and prunes every ref, protected branches included', { outward: true, target: 'production' });
        p.effects[0].scope = pos[0] ?? 'origin';
        return p;
    }
    const branches = refspecs.length
        ? refspecs.map((r) => {
              const dst = r.replace(/^\+/, '').split(':').pop() ?? '';
              return dst === 'HEAD' ? (env.ctx.branch ?? '') : dst.replace(/^refs\/heads\//, '');
          })
        : [env.ctx.branch ?? ''];
    const protectedSet = env.ctx.protectedBranches ?? PROTECTED_BRANCHES;
    const isProtected = (b: string) => !b || protectedSet.some((g) => globMatch(g, b));
    const prot = wide || branches.some(isProtected);
    const object = wide ? 'every matching ref' : branches.join(',') || '(unknown branch)';
    const scope = pos[0] ?? 'origin';
    const mk = (cls: EffectClass, verb: Verb, reason: string, target: TargetClass) => {
        const p = part(cls, verb, object, reason, { outward: true, target, lossDependent: cls === 'C' && !prot });
        p.effects[0].scope = scope;
        return p;
    };
    if (force && prot) return mk('R', 'force-push', 'force-push to a protected branch', 'production');
    if (force) return mk('C', 'force-push', 'force-push: remote commits', 'development');
    if (del && prot) return mk('C', 'delete', 'deletes a protected branch on the forge', 'production');
    if (del) return mk('C', 'delete', 'deletes a remote branch', 'development');
    if (prot) return mk('C', 'push', 'push to a protected branch', 'production');
    return mk('B', 'push', 'push to a work branch', 'development');
}

/**
 * Options of a command line up to its first operand: `valued` options take the
 * next word. `--` ends the options. Returns the options (with values) and the
 * words from the first operand on.
 */
function scan(args: string[], valued: readonly string[]): { opts: [string, string | undefined][]; rest: string[] } {
    const opts: [string, string | undefined][] = [];
    let i = 0;
    for (; i < args.length; i++) {
        const a = args[i];
        if (a === '--') return { opts, rest: args.slice(i + 1) };
        if (!a.startsWith('-') || a === '-') break;
        if (valued.includes(a)) opts.push([a, args[++i]]);
        else {
            const eq = /^(--[\w-]+)=(.*)$/.exec(a);
            opts.push(eq ? [eq[1], eq[2]] : [a, undefined]);
        }
    }
    return { opts, rest: args.slice(i) };
}

const optValue = (opts: [string, string | undefined][], names: string[]): string | undefined => opts.filter(([k]) => names.includes(k)).pop()?.[1];

const DOCKER_GLOBAL = ['-H', '--host', '-c', '--context', '--config', '-l', '--log-level', '--tlscacert', '--tlscert', '--tlskey'];
const KUBECTL_GLOBAL = ['--context', '-n', '--namespace', '--kubeconfig', '--cluster', '--user', '-s', '--server', '--token', '--as', '--as-group', '--request-timeout', '-v'];
const HELM_GLOBAL = ['--kube-context', '-n', '--namespace', '--kubeconfig', '--kube-apiserver', '--kube-token', '--kube-as-user', '--registry-config', '--repository-config', '--repository-cache'];

function docker(argv: string[]): Part {
    const { rest: args } = scan(argv, DOCKER_GLOBAL);
    const [sub, op] = args;
    if (sub === 'push') return part('R', 'publish', args[1] ?? 'image', 'publishes an image', { outward: true });
    if (['ps', 'images', 'logs', 'inspect', 'version', 'info', 'stats', 'top'].includes(sub)) return part('A', 'read', `docker ${sub}`, `docker ${sub}`);
    if (['build', 'run', 'exec', 'pull', 'start', 'stop', 'restart', 'tag', 'login', 'cp', 'create'].includes(sub)) return part('B', 'execute', `docker ${sub}`, `docker ${sub}`);
    if (sub === 'compose') {
        if (op === 'down' && (args.includes('-v') || args.includes('--volumes'))) return part('C', 'delete', 'docker compose down -v', 'removes volumes');
        return part('B', 'execute', `docker compose ${op ?? ''}`, `docker compose ${op ?? ''}`);
    }
    if (['rm', 'rmi', 'kill'].includes(sub) || ['prune', 'rm'].includes(op)) return part('C', 'delete', `docker ${sub} ${op ?? ''}`.trim(), 'removes containers, images or volumes');
    return part('C', 'unknown', `docker ${sub}`, `docker ${sub}: unknown subcommand`);
}

/** `agent-environment` options that take the next word (or `=value`); every other `--x` is a flag. */
const AGENT_ENVIRONMENT_VALUED = new Set(['manifest', 'tree', 'for', 'out', 'tail', 'interface', 'extend', 'keep', 'share-for', 'surface', 'switch', 'project', 'dir', 'name', 'into', 'repo', 'with', 'false-positive', 'machine', 'ssh', 'port', 'folder']);

/**
 * `agent-environment` and its alias `agent-env` (harness step 1.13, product
 * roadmap 5.2), beside the docker rows its operations wrap. Data loss is C as
 * `docker compose down -v`; opening the environment to the network, or keeping
 * it open with no end, is C and outward like a remote-access opening; other
 * changes are B; reads are A. A form this does not name stays C.
 */
function agentEnvironment(name: string, argv: string[]): Part {
    const pos: string[] = [];
    const opts = new Map<string, string>();
    const flagSet = new Set<string>();
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '-h') flagSet.add('help');
        else if (!a.startsWith('--') || a === '--') pos.push(a);
        else {
            const eq = a.indexOf('=');
            const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
            if (!AGENT_ENVIRONMENT_VALUED.has(key)) flagSet.add(key);
            else opts.set(key, eq > 0 ? a.slice(eq + 1) : (argv[++i] ?? ''));
        }
    }
    const [sub = '', op = ''] = pos;
    const key = `${name} ${sub}`.trim();
    const read = (reason: string) => part('A', 'read', key, reason);
    const change = (reason: string) => part('B', 'execute', key, reason);
    const opens = (reason: string) => part('C', 'execute', key, reason, { outward: true });
    const never = [...opts.values()].some((v) => v.trim().toLowerCase() === 'never');
    if (flagSet.has('version') || flagSet.has('help') || !sub || sub === 'help') return read(`${name} prints its help or version`);
    // --machine runs the command on another host; from a project folder these send its trees and named secret keys there first.
    if (opts.has('machine') && ['plan', 'up', 'start', 'doctor', 'switch'].includes(sub)) return opens(`${key} --machine sends the trees and the named secret keys to another machine`);
    switch (sub) {
        case 'status':
        case 'url':
        case 'plan':
        case 'doctor':
        case 'whoami':
        case 'home':
            return read(`${key} reads`);
        case 'project':
            // project reads the environment repository; project init writes a file only with --write.
            if (!op) return read(`${key} reads the environment repository`);
            if (op === 'init') return flagSet.has('write') ? change(`${key} init --write writes agent-environment.yml`) : read(`${key} init proposes a project section`);
            return part('C', 'unknown', `${key} ${op}`, `${key} ${op}: unknown`);
        case 'setup':
            // --undo removes checkouts (only clean ones setup cloned): a delete stays C.
            return flagSet.has('undo') ? part('C', 'delete', `${key} --undo`, 'removes member checkouts setup cloned') : change(`${key} clones and fetches members`);
        case 'caches':
            return flagSet.has('remove') ? part('C', 'delete', `${key} --remove`, 'removes cached images and volumes') : read(`${key} lists the caches`);
        case 'remove':
            return flagSet.has('data') ? part('C', 'delete', `${key} --data`, 'removes the volumes and databases') : change(`${key} keeps volumes and data`);
        case 'reset':
            return part('C', 'delete', key, 'deletes the data and starts it again');
        case 'share':
            return opens('opens the environment to the network');
        case 'lifetime':
            if (never) return opens('a clock of never keeps the environment, or its share, open with no end');
            if (opts.has('share-for')) return opens('keeps a share open longer');
            return change(`${key} sets a clock`);
        case 'settings':
            if (!op || op === 'get' || op === 'list') return read(`${key} ${op}`.trim());
            if (op === 'set' || op === 'unset') return pos.slice(2).some((v) => v.trim().toLowerCase() === 'never') ? opens('a default clock of never') : change(`${key} ${op}`);
            return part('C', 'unknown', `${key} ${op}`, `${key} ${op}: unknown`);
        case 'mcp':
            return op === 'serve' ? change(`${key} serve`) : part('C', 'unknown', `${key} ${op}`.trim(), `${key} ${op}: unknown`.trim());
        case 'machine':
            if (op === 'list') return read(`${key} list`);
            if (op === 'add' || op === 'remove' || op === 'connect') return change(`${key} ${op}`);
            if (op === 'install') return part('C', 'execute', `${key} install`, 'installs a runtime and a crontab sweep on another machine', { outward: true });
            if (op === 'uninstall') return part('C', 'delete', `${key} uninstall`, flagSet.has('data') ? "removes another machine's environments with their data and its runtime" : "removes another machine's runtime and home");
            return part('C', 'unknown', `${key} ${op}`.trim(), `${key} ${op}: unknown`.trim());
        case 'actions':
            return read(`${key} lists the named actions`);
        case 'run':
            // A named action is the project's own command in the environment's containers; --probe-writes runs it against copies of the trees.
            return change(`${key} runs a named action in the environment's containers`);
        case 'profile':
            if (!op || op === 'list') return read(`${key} ${op}`.trim());
            if (op === 'set' || op === 'unset') return change(`${key} ${op} maps a folder to a manifest in the home`);
            return part('C', 'unknown', `${key} ${op}`, `${key} ${op}: unknown`);
        case 'up':
        case 'start':
            return never ? opens('a lifetime of never keeps the environment with no end') : change(key);
        case 'logs':
        case 'stop':
        case 'switch':
        // repair recreates one part's container; the data and the volumes stay.
        case 'repair':
        case 'sweep':
        case 'unshare':
        case 'init':
            return change(key);
        default:
            return part('C', 'unknown', key, `${key}: unknown command`);
    }
}

/**
 * The cluster a kubectl or helm line reaches. `--context` names a context; a
 * server override (`--server`, `-s`, helm's `--kube-apiserver`) is a host; a
 * kubeconfig other than the default (`--kubeconfig`, `KUBECONFIG=`, handled in
 * the resolver) and a `--cluster` name are not resolvable from the line, so they
 * are hosts as written: `unknown` unless declared or marked production. Either
 * one overrides the current context the host read.
 */
function kubectlSignals(args: string[], helm = false): TargetSignals {
    const signals: TargetSignals = { cluster: true };
    const hosts: string[] = [];
    const contextFlag = helm ? '--kube-context' : '--context';
    const serverFlags = helm ? ['--kube-apiserver'] : ['--server', '-s'];
    for (let i = 0; i < args.length && args[i] !== '--'; i++) {
        const eq = /^(--[\w-]+)=(.*)$/.exec(args[i]);
        const [flag, value] = eq ? [eq[1], eq[2]] : [args[i], args[i + 1]];
        if (value === undefined) continue;
        if (flag === contextFlag) signals.clusterContext = value;
        else if (serverFlags.includes(flag)) hosts.push(hostSignals([value]).hosts?.[0] ?? value);
        else if (flag === '--kubeconfig' && !isDefaultKubeconfig(value)) hosts.push(`kubeconfig=${value}`);
        else if (flag === '--cluster' && !helm) hosts.push(`cluster=${value}`);
    }
    if (hosts.length) signals.hosts = hosts;
    return signals;
}

function kubectl(args: string[]): Part {
    const signals = kubectlSignals(args);
    const sub = scan(args, KUBECTL_GLOBAL).rest[0] ?? '';
    const read = ['get', 'describe', 'logs', 'top', 'version', 'explain', 'diff', 'api-resources', 'cluster-info', 'auth'];
    const change = ['apply', 'create', 'scale', 'rollout', 'set', 'label', 'annotate', 'patch', 'edit', 'port-forward', 'exec', 'cp', 'cordon', 'uncordon', 'expose', 'run'];
    if (sub === 'config') return { ...part('B', 'write', 'kubeconfig', 'kubectl config'), signals: {} };
    if (read.includes(sub)) return { ...part('A', 'read', `kubectl ${sub}`, `kubectl ${sub}`), signals };
    if (change.includes(sub)) return { ...part('B', 'infra', `kubectl ${sub}`, `kubectl ${sub}`), signals };
    if (['delete', 'drain', 'replace'].includes(sub)) return { ...part('C', 'delete', `kubectl ${sub}`, `kubectl ${sub}: removes cluster objects`, { lossDependent: true }), signals };
    return { ...part('C', 'unknown', `kubectl ${sub}`, `kubectl ${sub}: unknown subcommand`), signals };
}

function helm(args: string[]): Part {
    const { rest } = scan(args, HELM_GLOBAL);
    const sub = rest[0] ?? '';
    const signals = kubectlSignals(args, true);
    if (['list', 'ls', 'status', 'template', 'get', 'show', 'history', 'lint', 'version', 'search', 'repo', 'dependency'].includes(sub)) return { ...part('A', 'read', `helm ${sub}`, `helm ${sub}`), signals };
    if (['install', 'upgrade', 'rollback'].includes(sub)) return { ...part('B', 'infra', `helm ${sub}`, `helm ${sub}`), signals };
    if (['uninstall', 'delete', 'del'].includes(sub)) return { ...part('C', 'delete', `helm ${sub}`, 'removes a release', { lossDependent: true }), signals };
    return { ...part('C', 'unknown', `helm ${sub}`, `helm ${sub}: unknown`), signals };
}

function terraform(name: string, args: string[]): Part {
    const sub = positionals(args)[0] ?? '';
    const signals: TargetSignals = { infra: true };
    // Formatting and validating read and rewrite the configuration files only: local.
    if (sub === 'fmt') {
        const check = args.includes('-check') || args.includes('--check');
        return { ...part(check ? 'A' : 'B', check ? 'read' : 'write', `${name} fmt`, `${name} fmt formats files in the tree`), signals: {} };
    }
    if (sub === 'validate') return { ...part('A', 'read', `${name} validate`, `${name} validate checks the configuration locally`), signals: {} };
    if (['plan', 'show', 'validate', 'output', 'version', 'providers', 'graph', 'preview'].includes(sub)) return { ...part('A', 'read', `${name} ${sub}`, `${name} ${sub}`), signals };
    if (sub === 'state') {
        const op = positionals(args)[1];
        if (op === 'list' || op === 'show' || op === 'pull') return { ...part('A', 'read', `${name} state ${op}`, 'reads state'), signals };
        return { ...part('C', 'infra', `${name} state ${op ?? ''}`, 'edits infrastructure state', { lossDependent: true }), signals };
    }
    if (sub === 'workspace') {
        const op = positionals(args)[1];
        if (op === 'select' || op === 'new') signals.workspace = positionals(args)[2];
        if (op === 'list' || op === 'show') return { ...part('A', 'read', `${name} workspace ${op}`, 'reads workspaces'), signals };
        if (op === 'delete') return { ...part('C', 'delete', `${name} workspace delete`, 'deletes a workspace'), signals };
        return { ...part('B', 'write', `${name} workspace ${op ?? ''}`, `${name} workspace ${op ?? ''}`), signals };
    }
    if (['init', 'import', 'get', 'refresh'].includes(sub)) return { ...part('B', 'write', `${name} ${sub}`, `${name} ${sub}`), signals };
    if (sub === 'apply' || sub === 'up') return { ...part('C', 'infra', `${name} ${sub}`, `${name} ${sub}: destroy count not computed`, { lossDependent: true }), signals };
    if (sub === 'destroy') return { ...part('C', 'infra', `${name} destroy`, 'destroys infrastructure'), signals };
    return { ...part('C', 'unknown', `${name} ${sub}`, `${name} ${sub}: unknown`), signals };
}

function cloud(name: string, args: string[]): Part {
    const signals: TargetSignals = { cloud: true };
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--profile' || args[i] === '--project' || args[i] === '--subscription') signals.cloudProfile = args[i + 1];
        const eq = /^--(profile|project|subscription)=(.*)$/.exec(args[i]);
        if (eq) signals.cloudProfile = eq[2];
    }
    const words = positionals(args).filter((w) => w !== signals.cloudProfile);
    const [service, op = '', ...more] = words;
    // The bucket an S3 call changes is a target of its own (cross-model review): a copy or sync
    // changes its destination, every other call (a move removes its source) every bucket it names. Checked against the
    // environment file's hosts; undeclared, it is unknown, whatever the profile says.
    if (name === 'aws' && (service === 's3' || service === 's3api')) {
        const buckets = more.filter((w) => /^s3:\/\//i.test(w)).map((w) => w.slice(5).split('/')[0]);
        for (let i = 0; i < args.length; i++) {
            const m = /^--bucket(?:=(.*))?$/.exec(args[i]);
            if (m) buckets.push(m[1] ?? args[i + 1] ?? '');
        }
        // Only when the line holds exactly <source> <destination>: an option value among the operands makes it every bucket.
        const dest = service === 's3' && (op === 'cp' || op === 'sync') && more.length === 2 ? more[1] : undefined;
        const changed = dest === undefined ? buckets : /^s3:\/\//i.test(dest) ? [dest.slice(5).split('/')[0]] : [];
        if (changed.filter(Boolean).length) signals.hosts = changed.filter(Boolean);
    }
    const all = words.join(' ');
    if (name === 'aws' && service === 'secretsmanager' && /^(rotate-secret|put-secret-value|update-secret)$/.test(op)) return { ...part('R', 'rotate-secret', `${service} ${op}`, 'rotates or replaces a secret'), signals };
    if (/\b(deploy)\b/.test(all) && name === 'gcloud') return { ...part('R', 'deploy', all, 'deploys'), signals };
    if (name === 'aws' && service === 's3') {
        if (op === 'ls') return { ...part('A', 'read', 's3 ls', 'lists buckets'), signals };
        if (op === 'rm' || op === 'rb' || ((op === 'sync' || op === 'mv') && args.includes('--delete'))) return { ...part('C', 'delete', `s3 ${op}`, 'removes objects', { lossDependent: true }), signals };
        if (op === 'cp' || op === 'sync' || op === 'mv') return { ...part('B', 'write', `s3 ${op} ${more.join(' ')}`, `s3 ${op}`), signals };
    }
    const verb = name === 'aws' ? op : words[words.length - 1] ?? '';
    if (/^(describe|list|get|head|show|ls)/.test(verb)) return { ...part('A', 'read', all, `${name} ${all}`), signals };
    if (/^(delete|terminate|remove|destroy|purge|rb|rm)/.test(verb)) return { ...part('C', 'delete', all, `${name} ${verb}: removes cloud resources`, { lossDependent: true }), signals };
    if (/^(create|put|update|run|start|stop|modify|tag|set|attach|associate)/.test(verb)) return { ...part('B', 'infra', all, `${name} ${verb}`), signals };
    return { ...part('C', 'unknown', all, `${name} ${all}: unknown`), signals };
}

const GH_API_VALUED = ['-X', '--method', '-H', '--header', '-f', '--raw-field', '-F', '--field', '--input', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview'];

/**
 * The forge (S10): a protected branch is production, a work branch development;
 * deleting a repository is reserved (D4: nothing brings it back).
 */
function gh(env: Env, args: string[]): Part {
    const [area, op] = args;
    const f = flags(args);
    const key = `${area ?? ''} ${op ?? ''}`.trim();
    const isProtected = (b: string) => (env.ctx.protectedBranches ?? PROTECTED_BRANCHES).some((g) => globMatch(g, b));
    if (area === 'api') {
        let method = 'GET';
        for (let i = 0; i < args.length; i++) {
            if (args[i] === '-X' || args[i] === '--method') method = (args[i + 1] ?? '').toUpperCase();
            const eq = /^(?:--method=|-X)(.+)$/.exec(args[i]);
            if (eq) method = eq[1].toUpperCase();
        }
        const fields = f.has('-f') || f.has('-F') || f.has('--field') || f.has('--raw-field') || f.has('--input');
        if (method === 'GET' && !fields) return part('A', 'read', 'gh api', 'reads the forge API');
        if (method === 'GET') method = 'POST';
        const ep = (scan(args.slice(1), GH_API_VALUED).rest[0] ?? '').replace(/^\//, '').split('?')[0];
        const ref = /^repos\/[^/]+\/[^/]+\/git\/refs\/heads\/(.+)$/.exec(ep);
        const branch = /^repos\/[^/]+\/[^/]+\/branches\/([^/]+)(\/.*)?$/.exec(ep);
        if (method === 'DELETE' && /^repos\/[^/]+\/[^/]+\/?$/.test(ep)) return part('R', 'delete', ep, 'deletes a repository on the forge', { outward: true, target: 'production' });
        if (ref && isProtected(ref[1])) {
            if (method === 'DELETE') return part('C', 'delete', ep, 'deletes a protected branch on the forge', { outward: true, target: 'production' });
            if (args.some((a) => /^force=(true|1)$/.test(a))) return part('R', 'force-push', ep, 'force-moves a protected branch on the forge', { outward: true, target: 'production' });
            return part('C', 'push', ep, 'moves a protected branch on the forge', { outward: true, target: 'production' });
        }
        if (branch && isProtected(branch[1])) return part('C', 'send', ep, `gh api ${method} on a protected branch`, { outward: true, target: 'production' });
        return part('C', 'send', ep || 'gh api', `gh api ${method}`, { outward: true, target: 'development' });
    }
    if (area === 'repo' && op === 'delete') return part('R', 'delete', key, 'deletes a repository on the forge', { outward: true, target: 'production' });
    if (area === 'repo' && (op === 'archive' || op === 'rename' || (op === 'edit' && args.some((a) => /^--(default-branch|visibility)(=|$)/.test(a))))) return part('C', 'send', key, `gh ${key}: changes the repository for everyone`, { outward: true, target: 'production' });
    if (area === 'release' && ['create', 'upload', 'edit', 'delete'].includes(op)) return part('R', 'publish', key, 'publishes a release', { outward: true });
    if (area === 'secret' && ['set', 'delete', 'remove'].includes(op)) return part('R', 'rotate-secret', key, 'changes a repository secret', { outward: true });
    if (['view', 'list', 'status', 'checks', 'diff', 'watch', 'search'].includes(op) || area === 'auth' || area === 'search') return part('A', 'read', key, `gh ${key}`);
    if ((area === 'pr' && op === 'checkout') || (area === 'repo' && op === 'clone')) return part('B', 'write', key, `gh ${key}`);
    if (['pr', 'issue', 'repo', 'workflow', 'variable', 'label', 'run'].includes(area)) return part('C', 'send', key, `gh ${key}: visible to others on the forge`, { outward: true, target: 'development' });
    return part('C', 'unknown', key, `gh ${key}: unknown`);
}

function deployCli(name: string, args: string[]): Part | null {
    const sub = args[0];
    const deployish = /^(deploy|up|release|publish)$/;
    if (name === 'vercel') return sub && /^(ls|list|inspect|logs|whoami|env|pull|link|login|dev)$/.test(sub) ? part('A', 'read', `vercel ${sub}`, `vercel ${sub}`) : part('R', 'deploy', 'vercel', 'deploys', { outward: true });
    if (['fly', 'flyctl', 'netlify', 'firebase', 'serverless', 'sls', 'kamal', 'cap', 'heroku'].includes(name)) {
        if (args.some((a) => deployish.test(a))) return part('R', 'deploy', `${name} ${args.join(' ')}`, 'deploys', { outward: true });
        if (sub && /^(status|logs|list|ls|info|open|whoami|login)$/.test(sub)) return part('A', 'read', `${name} ${sub}`, `${name} ${sub}`);
        return part('C', 'unknown', `${name} ${sub ?? ''}`, `${name} ${sub ?? ''}: unknown`);
    }
    if (name === 'stripe') {
        if (args.some((a) => /^(create|confirm|capture|pay)$/.test(a)) || /^(payouts|charges|refunds|transfers|payment_intents)$/.test(sub ?? '')) {
            if (args.some((a) => /^(list|retrieve|get)$/.test(a))) return part('A', 'read', `stripe ${sub}`, 'reads payments');
            return part('R', 'pay', `stripe ${args.slice(0, 2).join(' ')}`, 'moves money', { outward: true });
        }
        return part('C', 'unknown', `stripe ${sub ?? ''}`, 'stripe: unknown');
    }
    return null;
}

/** A sized run (9.7, D19): verb load; the gate decides it through the load table. */
function loadPart(r: LoadRecognition): Part {
    const effect: Effect = { verb: 'load', object: r.object, scope: '', target: 'local' };
    if (r.load) effect.load = r.load;
    if (r.outward) effect.outward = true;
    // A load runner's --env is its own (k6: KEY=VALUE), not an environment name.
    return { cls: r.runner === 'unknown' ? 'C' : 'B', effects: [effect], reason: r.reason, signals: { hosts: r.hosts, remote: r.remote || undefined, envFlag: undefined, envFileArg: undefined } };
}

// ---- wrapped commands (S49) ----

interface WrapperSpec {
    /** Options that take the next word as their value. */
    valued: string[];
    /** Operands before the inner command (timeout's duration). */
    skip?: number;
    /** NAME=value words before the inner command are its environment. */
    assignments?: boolean;
}

/**
 * Commands that run another command here, on this machine: the inner command is
 * classified as what it is, with the wrapper's assignments. `sudo` and `doas`
 * add their own C (raised rights); `xargs` appends operands it reads from stdin.
 */
export const LOCAL_WRAPPERS: Record<string, WrapperSpec> = {
    env: { valued: ['-u', '--unset', '-C', '--chdir', '-S', '--split-string'], assignments: true },
    sudo: { valued: ['-u', '--user', '-g', '--group', '-U', '--other-user', '-C', '--close-from', '-h', '--host', '-p', '--prompt', '-r', '--role', '-t', '--type', '-T', '--command-timeout', '-D', '--chdir'], assignments: true },
    doas: { valued: ['-u', '-C'] },
    nohup: { valued: [] },
    time: { valued: ['-f', '--format', '-o', '--output'] },
    exec: { valued: ['-a'] },
    command: { valued: [] },
    builtin: { valued: [] },
    nice: { valued: ['-n', '--adjustment'] },
    timeout: { valued: ['-s', '--signal', '-k', '--kill-after'], skip: 1 },
    gtimeout: { valued: ['-s', '--signal', '-k', '--kill-after'], skip: 1 },
    stdbuf: { valued: ['-i', '-o', '-e', '--input', '--output', '--error'] },
    ionice: { valued: ['-c', '--class', '-n', '--classdata', '-p', '--pid', '-P', '--pgid', '-u', '--uid'] },
    chrt: { valued: [], skip: 1 },
    taskset: { valued: [], skip: 1 },
    unbuffer: { valued: [] },
    caffeinate: { valued: ['-t', '-w'] },
    watch: { valued: ['-n', '--interval', '-d', '--differences'] },
    xargs: { valued: ['-I', '-n', '--max-args', '-P', '--max-procs', '-L', '--max-lines', '-d', '--delimiter', '-E', '-s', '--max-chars', '-a', '--arg-file', '--replace'] },
};

/** The inner command of a local wrapper, its assignments and the wrapper's own options. */
function unwrap(args: string[], spec: WrapperSpec): { env: Record<string, string>; inner: string[]; opts: string[] } {
    const env: Record<string, string> = {};
    const opts: string[] = [];
    let skip = spec.skip ?? 0;
    let optionsDone = false;
    let i = 0;
    for (; i < args.length; i++) {
        const a = args[i];
        if (!optionsDone && a === '--') {
            optionsDone = true;
            continue;
        }
        if (!optionsDone && a.startsWith('-') && a !== '-') {
            opts.push(a);
            if (spec.valued.includes(a)) i++;
            continue;
        }
        if (spec.assignments && ASSIGNMENT_WORD.test(a)) {
            const [k, ...v] = a.split('=');
            env[k] = v.join('=');
            continue;
        }
        if (skip > 0) {
            skip--;
            continue;
        }
        break;
    }
    return { env, inner: args.slice(i), opts };
}

const ASSIGNMENT_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/;
const assignments = (values: (string | undefined)[]): Record<string, string> =>
    Object.fromEntries(values.filter((v): v is string => typeof v === 'string' && ASSIGNMENT_WORD.test(v)).map((v) => [v.split('=')[0], v.split('=').slice(1).join('=')]));

const DOCKER_EXEC = ['-e', '--env', '--env-file', '-u', '--user', '-w', '--workdir', '--detach-keys'];
const COMPOSE_GLOBAL = ['-f', '--file', '-p', '--project-name', '--profile', '--env-file', '--project-directory', '--ansi', '--parallel', '--progress'];
const COMPOSE_EXEC = ['-e', '--env', '-u', '--user', '-w', '--workdir', '--index'];
const COMPOSE_RUN = [...COMPOSE_EXEC, '-v', '--volume', '-p', '--publish', '--name', '--entrypoint', '-l', '--label', '--cap-add', '--cap-drop'];
const KUBECTL_EXEC = [...KUBECTL_GLOBAL, '-c', '--container', '-f', '--filename', '--pod-running-timeout'];
const AWS_VAULT_EXEC = ['-d', '--duration', '-t', '--mfa-token', '--region', '--prompt', '--backend', '--keychain'];
const SSH_VALUED = ['-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w', '-B'];

/** Runs `inner` inside a container, pod or remote host: every path is outside the project, the target comes from `where`. */
function runInside(env: Env, where: TargetSignals, inner: string[] | string, inherited: Record<string, string>, what: string): Part[] {
    const innerEnv: Env = { ctx: env.ctx, cwd: '/', wrappers: [...(env.wrappers ?? []), where], remoteFs: true, inherited };
    if (typeof inner === 'string') return shellParts(innerEnv, inner);
    if (!inner.length) return [part('C', 'execute', what, `${what} without a command: an interactive session, unknown shape`, { outward: true })];
    return segment(innerEnv, { env: {}, words: inner, writes: [], piped: false });
}

/**
 * Container, pod and remote-host wrappers: `docker exec`, `docker compose exec`
 * and `run`, `podman exec`, `kubectl exec`, `ssh`. Null when the line is not one.
 */
function wrapped(env: Env, base: string, args: string[]): Part[] | null {
    if (base === 'aws-vault' && args[0] === 'exec') {
        // The inner command runs with PROFILE's credentials: read as that profile's selection, on this machine.
        const { rest } = scan(args.slice(1), AWS_VAULT_EXEC);
        const profile = rest[0] ?? '';
        const inner = rest[1] === '--' ? rest.slice(2) : rest.slice(1);
        // The profile is the target of every inner part (a script, an interpreter), like a container's;
        // the files it touches are still this machine's.
        const where: TargetSignals = { cloud: true, cloudProfile: profile };
        const profileEnv: Env = { ...env, wrappers: [...(env.wrappers ?? []), where], inherited: { ...(env.inherited ?? {}), AWS_PROFILE: profile } };
        if (!inner.length) return [{ ...part('C', 'execute', `aws-vault exec ${profile}`, "a shell holding the profile's credentials: an interactive session, unknown shape", { outward: true }), signals: where }];
        return segment(profileEnv, { env: {}, words: inner, writes: [], piped: false });
    }
    if (base === 'docker'|| base === 'podman' || base === 'docker-compose') {
        const global = base === 'docker-compose' ? { opts: [], rest: ['compose', ...args] } : scan(args, DOCKER_GLOBAL);
        const daemon = optValue(global.opts, ['-H', '--host']);
        const hosts = daemon ? (hostSignals([daemon]).hosts ?? []) : [];
        let rest = global.rest;
        if (rest[0] === 'container' && rest[1] === 'exec') rest = rest.slice(1);
        if (rest[0] === 'exec') {
            const { opts, rest: r } = scan(rest.slice(1), DOCKER_EXEC);
            const container = r[0] ?? '';
            return runInside(env, { hosts: [container, ...hosts] }, r.slice(1), assignments(opts.filter(([k]) => k === '-e' || k === '--env').map(([, v]) => v)), `${base} exec ${container}`);
        }
        if (rest[0] === 'compose') {
            const c = scan(rest.slice(1), COMPOSE_GLOBAL);
            const op = c.rest[0];
            if (op !== 'exec' && op !== 'run') return null;
            const { opts, rest: r } = scan(c.rest.slice(1), op === 'exec' ? COMPOSE_EXEC : COMPOSE_RUN);
            const service = r[0] ?? '';
            if (op === 'run' && r.length < 2) return null;
            return runInside(env, { hosts: [service, ...hosts] }, r.slice(1), assignments(opts.filter(([k]) => k === '-e' || k === '--env').map(([, v]) => v)), `compose ${op} ${service}`);
        }
        return null;
    }
    if (base === 'kubectl' || base === 'oc') {
        const g = scan(args, KUBECTL_GLOBAL);
        if (g.rest[0] !== 'exec') return null;
        const signals = kubectlSignals(args);
        const after = g.rest.slice(1);
        const dash = after.indexOf('--');
        const inner = dash >= 0 ? after.slice(dash + 1) : scan(after, KUBECTL_EXEC).rest.slice(1);
        return runInside(env, signals, inner, {}, `${base} exec`);
    }
    if (base === 'ssh') {
        const { rest } = scan(args, SSH_VALUED);
        const host = rest[0] ?? '';
        if (rest.length < 2) return [{ ...part('C', 'execute', host || 'ssh', 'an interactive session on a remote host', { outward: true }), signals: { hosts: [hostOf(host)] } }];
        // The remote shell reads the words joined by spaces as one command line.
        return runInside(env, { hosts: [hostOf(host)] }, rest.slice(1).join(' '), {}, `ssh ${host}`);
    }
    return null;
}

/** Reserved words that stand before a command and run nothing themselves. */
const PEELED = new Set(['!', '{', '}', 'then', 'do', 'else', 'elif', 'if', 'while', 'until']);
const CLOSERS = new Set(['fi', 'done', 'esac', '}']);

/**
 * The command a compound form runs: reserved words, `time`, `coproc`, `function NAME`
 * and the assignments after them peeled off its front, the assignments into its env
 * (later wins). `then AWS_PROFILE=acme aws …` is `aws` with that profile. Only a word
 * the lexer read unquoted is a reserved word: `"for" i` and an argv `[for, i]` run `for`.
 */
function peel(seg: Segment): Segment {
    const words = [...seg.words];
    const bare = seg.bare ? [...seg.bare] : undefined;
    const env = { ...seg.env };
    const drop = (n: number) => {
        words.splice(0, n);
        bare?.splice(0, n);
    };
    for (;;) {
        const w = words[0];
        if (w === undefined) break;
        const keyword = Boolean(bare?.[0]);
        if (keyword && PEELED.has(w)) drop(1);
        else if (keyword && w === 'time' && (words[1] === undefined || !words[1].startsWith('-') || words[1] === '-p' || words[1] === '--')) drop(words[1] === '-p' || words[1] === '--' ? 2 : 1);
        else if (keyword && w === 'coproc') drop(words[2] === '{' ? 2 : 1);
        else if (keyword && w === 'function' && words.length > 1) drop(2);
        else if (ASSIGNMENT_WORD.test(w)) {
            const [k, ...v] = w.split('=');
            drop(1);
            env[k] = v.join('=');
        } else break;
    }
    return words.length === seg.words.length ? seg : { ...seg, env, words, bare };
}

/** A compound header or closer that runs nothing: `for NAME in …`, `select NAME in …`, `case W in`, `fi`, `done`, `esac`, `}`. Unquoted only. */
function header(words: string[], bare: boolean[] | undefined): string | null {
    if (!bare?.[0]) return null;
    const [w, name, third] = words;
    if ((w === 'for' || w === 'select') && (name === undefined ? w === 'for' : /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && (third === undefined || third === 'in'))) return `${w} loop header`;
    if (w === 'case' && words.length === 3 && third === 'in') return 'case header';
    if (words.length === 1 && CLOSERS.has(w)) return `${w} closes a compound command`;
    return null;
}

/**
 * The variables a command leaves set for the commands after it in the same shell:
 * an assignment-only command, `export`, `declare -x`/`typeset -x`, `readonly`, and
 * granted's `assume PROFILE` (sets AWS_PROFILE). `unset` is ignored: the stricter value stays.
 */
function exported(raw: Segment): Record<string, string> | null {
    const seg = peel(raw);
    const [cmd, ...args] = seg.words;
    if (cmd === undefined) return Object.keys(seg.env).length ? seg.env : null;
    const set = (words: string[]) => assignments(words);
    if (cmd === 'export' || cmd === 'readonly') return set(args);
    if ((cmd === 'declare' || cmd === 'typeset') && args.some((a) => /^-[A-Za-z]*x/.test(a))) return set(args);
    if (cmd === 'assume') {
        const profile = positionals(args)[0];
        return profile ? { AWS_PROFILE: profile } : null;
    }
    return null;
}

function segment(env: Env, raw: Segment, stdin?: string): Part[] {
    const seg = peel(raw);
    const [cmd, ...args] = seg.words;
    const parts: Part[] = writesOf(env, seg.writes, 'write', 'writes by redirection');
    if (!cmd) return parts.length ? parts : [part('A', 'read', '', 'empty command')];
    const opens = header(seg.words, seg.bare);
    if (opens) return parts.length ? parts : [part('A', 'read', cmd, opens)];
    const segEnv = { ...(env.inherited ?? {}), ...seg.env };
    const signals: TargetSignals = { env: segEnv, ...flagSignals(args) };
    const add = (p: Part) => parts.push({ ...p, signals: { ...signals, ...p.signals, env: segEnv } });
    const base = cmd.split('/').pop() ?? cmd;
    const wrappedParts = cmd.startsWith('$') ? null : wrapped(env, base, args);
    if (wrappedParts) {
        parts.push(...wrappedParts);
        return tagged(env, parts);
    }

    const load = cmd.startsWith('$') ? null : recognizeLoad(seg.words, { env: segEnv, files: env.ctx.facts?.files, stdin });
    if (load) {
        add(loadPart(load));
        return parts;
    }
    if (cmd.startsWith('$')) add(part('C', 'unknown', cmd, 'command name from a variable: unknown shape'));
    else if (base === 'eval') add(part('C', 'execute', 'eval', 'eval: unknown shape'));
    else if (base in LOCAL_WRAPPERS) {
        const { env: assigned, inner, opts } = unwrap(args, LOCAL_WRAPPERS[base]);
        const raised = base === 'sudo' || base === 'doas';
        if (raised) add(part('C', 'execute', cmd, `${base}: runs with raised rights`));
        if ((base === 'command' || base === 'builtin') && opts.some((o) => o === '-v' || o === '-V')) add(part('A', 'read', `${base} ${args.join(' ')}`, 'looks a command up'));
        else if (!inner.length) {
            if (!raised) add(part('A', 'read', base, base === 'env' ? 'prints the environment' : base));
        }
        // xargs appends operands read from its stdin: unknown names, counted as one placeholder.
        else parts.push(...segment({ ...env, inherited: { ...segEnv, ...assigned } }, { env: {}, words: base === 'xargs' ? [...inner, '{stdin}'] : inner, writes: [], piped: seg.piped }, stdin));
    } else if (base === 'cd' || base === 'pushd') {
        const to = args[0];
        if (to && !to.startsWith('-')) env.cwd = resolve(env.cwd, to);
        add(part('A', 'read', to ?? '~', 'changes directory'));
    } else if (base === 'find') {
        if (args.some((a) => ['-delete', '-exec', '-execdir', '-ok', '-okdir'].includes(a))) add(part('C', 'delete', 'find', 'find with -delete or -exec: loss not computed'));
        else add(part('A', 'read', 'find', 'find'));
    } else if (base === 'sed' || base === 'yq' || base === 'perl') {
        const f = flags(args);
        if (base === 'perl' && (f.has('-e') || f.has('-E'))) {
            if (!f.has('-i') && !f.has('-p') && !f.has('-n') && !args.some((a) => /^-[a-zA-Z]*i/.test(a))) add(part('C', 'execute', 'perl', 'perl with inline code: unknown shape'));
        }
        const inPlace = args.some((a) => (/^-[a-zA-Z]*i/.test(a) && !a.startsWith('--')) || a.startsWith('--in-place'));
        if (inPlace) {
            // Operands after the script: an -e/-f value is the script, else the first operand is.
            const scriptByFlag = args.some((a) => a === '-e' || a === '-f' || a === '--expression');
            const values = new Set(args.flatMap((a, i) => (a === '-e' || a === '-f' || a === '--expression' || a === '-i' ? [i + 1] : [])));
            const operands = args.filter((a, i) => !a.startsWith('-') && a !== '' && !(values.has(i) && args[i - 1] !== '-i'));
            const files = scriptByFlag ? operands : operands.slice(1);
            parts.push(...writesOf(env, files.length ? files : ['.'], 'write', `${base} -i edits in place`));
        } else if (base === 'perl') {
            if (!parts.length) add(interpreter(env, base, args, seg.piped));
        } else add(part('A', 'read', base, base));
    } else if (base === 'awk' || base === 'gawk') {
        if (args.some((a) => /system\s*\(|print[^;]*>|\|\s*"/.test(a))) add(part('C', 'execute', base, 'awk running commands or writing files'));
        else add(part('A', 'read', base, base));
    } else if (base === 'tee') parts.push(...writesOf(env, positionals(args), 'write', 'tee writes'));
    else if (base === 'sort' && args.some((a) => a === '-o' || a.startsWith('--output'))) {
        const at = args.indexOf('-o');
        parts.push(...writesOf(env, [at >= 0 ? args[at + 1] : args.find((a) => a.startsWith('--output'))!.split('=')[1]], 'write', 'sort -o writes'));
    } else if (READ_ONLY.has(base)) {
        // A content reader's operands: their text is untrusted by where the file lies (D12).
        const files = CONTENT_READERS.has(base) ? positionals(args).slice(base === 'grep' || base === 'rg' || base === 'egrep' || base === 'fgrep' || base === 'ag' ? 1 : 0) : [];
        add({ ...part('A', 'read', base, base), untrusted: files.some((f) => untrustedRead(env, f)) });
    }
    else if (base === 'rm' || base === 'unlink') {
        const targets = positionals(args);
        if (!targets.length) add(part('A', 'read', 'rm', 'rm without operands'));
        parts.push(...targets.map((t) => pathClass(env, t, 'delete', 'deletes')));
    } else if (base === 'rmdir' || base === 'mkdir' || base === 'touch' || base === 'ln' || base === 'chmod' || base === 'chown' || base === 'chgrp') {
        let targets = positionals(args);
        if (base === 'chmod' || base === 'chown' || base === 'chgrp') targets = targets.slice(1);
        const recursiveOpen = (base === 'chmod' || base === 'chown') && targets.some((t) => /^(\/|[A-Z]:\/|\/\/)$/.test(resolve(env.cwd, t)));
        if (recursiveOpen) add(part('C', 'write', '/', `${base} on the file system root`));
        else parts.push(...targets.map((t) => pathClass(env, t, 'write', base)));
    } else if (base === 'cp' || base === 'mv' || base === 'install') {
        const ps = positionals(args);
        const dest = ps[ps.length - 1];
        if (!dest) add(part('C', 'unknown', base, `${base} without a destination`));
        else {
            parts.push(pathClass(env, dest, 'write', `${base} to`));
            if (base === 'mv') parts.push(...ps.slice(0, -1).map((s) => ({ ...pathClass(env, s, 'write', 'mv from'), lossDependent: false })));
        }
    } else if (['truncate', 'shred', 'dd', 'mkfs', 'wipefs', 'srm'].includes(base) || base.startsWith('mkfs.')) add(part('C', 'delete', args.join(' '), `${base} overwrites data`));
    else if (['kill', 'pkill', 'killall'].includes(base)) add(part('B', 'execute', `${base} ${args.join(' ')}`, 'stops a process'));
    else if (SHELLS.has(base)) {
        const c = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
        if (c >= 0) {
            add(part('C', 'execute', base, `${base} -c: unknown shape`));
            // The line it runs still counts: a reserved or remote effect inside stays visible.
            const line = args[c + 1];
            if (line !== undefined) parts.push(...shellParts({ ...env, inherited: segEnv }, line));
        } else {
            const script = positionals(args)[0];
            if (!script) add(part('C', 'execute', base, `${base} reading commands from ${seg.piped ? 'a pipe' : 'stdin'}: unknown shape`));
            else add(pathRun(env, script));
        }
    } else if (base === 'source' || base === '.') add(args[0] ? pathRun(env, args[0]) : part('C', 'execute', base, 'source without a file'));
    else if (INTERPRETERS.has(base)) add(interpreter(env, base, args, seg.piped));
    else if (['npm', 'pnpm', 'yarn'].includes(base)) add(pkgManager(base, args));
    else if (base === 'npx' || base === 'bunx') add(npx(args));
    else if (base === 'prisma') add(framework(prisma(args)));
    else if (base === 'rails' || base === 'rake') add(framework(rails(args)));
    else if (BUILD_TOOLS.has(base)) add(part('B', 'execute', `${base} ${args.join(' ')}`.trim(), `runs ${base}`));
    else if (base === 'cargo') add(args[0] === 'publish' ? part('R', 'publish', 'crates.io', 'cargo publish', { outward: true }) : part('B', 'execute', `cargo ${args[0] ?? ''}`, `cargo ${args[0] ?? ''}`));
    else if (base === 'git') add(git(env, args));
    else if (base === 'gh') add(gh(env, args));
    else if (base === 'docker' || base === 'podman') add(docker(args));
    else if (base === 'agent-environment' || base === 'agent-env') add(agentEnvironment(base, args));
    else if (base === 'kubectl' || base === 'oc') add(kubectl(args));
    else if (base === 'helm') add(helm(args));
    else if (base === 'terraform' || base === 'tofu' || base === 'pulumi' || base === 'terragrunt') add(terraform(base, args));
    else if (base === 'aws' || base === 'gcloud' || base === 'az') add(cloud(base, args));
    else if (['psql', 'mysql', 'mariadb', 'sqlite3', 'mongosh', 'mongo', 'redis-cli'].includes(base)) add(framework(sqlClient(base, args)));
    else if (['mysqldump', 'mariadb-dump', 'pg_dump', 'pg_dumpall', 'mongodump'].includes(base)) for (const p of dumpTool(env, base, args)) add(p);
    else if (base === 'curl') add(curl(args));
    else if (base === 'wget') {
        const f = flags(args);
        if (f.has('--post-data') || f.has('--post-file') || f.has('--method')) add({ ...part('C', 'send', args.join(' '), 'wget sends data', { outward: true }), signals: hostSignals(args) });
        else if (args.includes('-O') && args[args.indexOf('-O') + 1] === '-') add({ ...part('A', 'read', args.join(' '), 'reads a URL'), untrusted: true, signals: hostSignals(args) });
        else add({ ...part('B', 'write', args.join(' '), 'downloads a file'), untrusted: true });
    } else if (base === 'mosh') add({ ...part('C', 'execute', positionals(args)[0] ?? 'ssh', 'runs commands on a remote host', { outward: true }), signals: { hosts: [hostOf(positionals(args)[0] ?? '')] } });
    else if (base === 'scp' || base === 'rsync' || base === 'sftp') {
        const remote = positionals(args).filter((a) => /^[^/]*:/.test(a) && !/^[a-z]+:\/\//i.test(a));
        if (remote.length) add({ ...part('C', 'send', remote.join(','), `${base} to or from a remote host`, { outward: true }), signals: { hosts: remote.map((r) => hostOf(r.split(':')[0])) } });
        else if (args.includes('--delete') || args.some((a) => a.startsWith('--delete'))) add(part('C', 'delete', args.join(' '), `${base} --delete: removes files not in the source`, { lossDependent: true }));
        else parts.push(pathClass(env, positionals(args).pop() ?? '.', 'write', `${base} to`));
    } else if (MAILERS.has(base)) add(part('R', 'send', positionals(args).filter((a) => a.includes('@')).join(',') || base, 'sends mail', { outward: true }));
    else if (base === 'crontab') add(args.includes('-l') ? part('A', 'read', 'crontab', 'lists cron jobs') : part('C', 'write', 'crontab', 'replaces or removes cron jobs'));
    else if (base === 'systemctl' || base === 'launchctl' || base === 'service') add(args[0] === 'status' || args[0] === 'list' ? part('A', 'read', base, `${base} status`) : part('C', 'execute', `${base} ${args.join(' ')}`, `${base} changes system services`));
    else if (['shutdown', 'reboot', 'halt', 'poweroff'].includes(base)) add(part('C', 'execute', base, 'stops the machine'));
    else {
        const deploy = deployCli(base, args);
        if (deploy) add(deploy);
        else if (cmd.includes('/')) add(pathRun(env, cmd));
        else if (base === 'vegeta' && /^(report|plot|encode|dump)$/.test(args[0] ?? '')) add(part('A', 'read', `vegeta ${args[0]}`, `vegeta ${args[0]} reads results`));
        else {
            const unsized = unknownLoad(seg.words);
            add(unsized ? loadPart(unsized) : part('C', 'unknown', cmd, `${cmd}: unknown command`));
        }
    }
    return tagged(env, parts);
}

/** Inside a wrapper every part carries the wrapper's target. */
const tagged = (env: Env, parts: Part[]): Part[] => (env.wrappers?.length ? parts.map((p) => ({ ...p, wrappers: p.wrappers ?? env.wrappers })) : parts);

const hostOf = (s: string) => s.replace(/^[^@]*@/, '');

function shellParts(env: Env, command: unknown): Part[] {
    if (typeof command !== 'string' || !command.trim()) return [part('C', 'unknown', String(command), 'command missing or not text: unknown shape')];
    const lexed = lex(command);
    // The shell's own state carries from one command to the next: the cwd (`cd`) and what
    // is exported. A `( … )` subshell gets a copy; when it closes, the state before it returns.
    const local: Env = { ...env };
    const saved: { cwd: string; inherited?: Record<string, string> }[] = [];
    let open: number[] = [];
    const parts = lexed.segments.flatMap((s, i) => {
        const frames = s.frames ?? [];
        let common = 0;
        while (common < open.length && common < frames.length && open[common] === frames[common]) common++;
        if (saved.length > common) {
            local.cwd = saved[common].cwd;
            local.inherited = saved[common].inherited;
            saved.length = common;
        }
        for (let k = common; k < frames.length; k++) saved.push({ cwd: local.cwd, inherited: local.inherited });
        open = frames;
        const out = segment(local, s, s.piped && i > 0 ? lexed.segments[i - 1].words.join(' ') : undefined);
        const vars = exported(s);
        if (vars) local.inherited = { ...(local.inherited ?? {}), ...vars };
        return out;
    });
    // An unknown shape still runs what came before it: those commands count, and the unknown part is C.
    if (lexed.unknown) parts.push(part('C', 'unknown', command, `${lexed.unknown}: unknown shape`));
    return parts;
}

// ---- tools ----

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'read_file', 'list_dir', 'view_image', 'TodoWrite', 'BashOutput', 'ExitPlanMode', 'grep_files', 'glob_files']);
/** Read tools that return a file's text (not only its name). */
const FILE_READ_TOOLS = new Set(['Read', 'Grep', 'NotebookRead', 'read_file', 'view_image', 'grep_files']);
const UNTRUSTED_TOOLS = new Set(['WebFetch', 'WebSearch', 'web_search', 'web_fetch']);
const WRITE_TOOLS: Record<string, string> = { Edit: 'file_path', Write: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path', write_file: 'path', edit_file: 'path' };
const SPAWN_TOOLS = new Set(['Task', 'Agent', 'spawn_agent']);
const SHELL_TOOLS = new Set(['Bash', 'shell', 'exec_command', 'run_shell_command']);

function spawn(action: Action): Part {
    const input = action.input;
    const requested = (input.mode ?? input.permissionMode ?? input.permission_mode) as unknown;
    const tools = (input.tools ?? input.allowedTools ?? input.allowed_tools) as unknown;
    const caller = action.caller;
    const name = String(input.subagent_type ?? input.agent ?? 'subagent');
    if (requested !== undefined) {
        if (typeof requested !== 'string' || !(requested in MODE_RANK)) return part('C', 'spawn', name, `spawn asks for an unknown mode ${JSON.stringify(requested)}`);
        if (!caller) return part('C', 'spawn', name, "spawn asks for a mode but the caller's rights are unknown");
        if (MODE_RANK[requested as PermissionMode] > MODE_RANK[caller.mode]) return part('C', 'spawn', name, `spawn widens rights: ${requested} above the caller's ${caller.mode}`);
    }
    if (tools !== undefined) {
        if (!Array.isArray(tools) || tools.some((t) => typeof t !== 'string')) return part('C', 'spawn', name, 'spawn with a malformed tool list');
        if (caller?.tools && tools.some((t) => !caller.tools!.includes(t))) return part('C', 'spawn', name, `spawn widens rights: tools ${tools.filter((t) => !caller.tools!.includes(t)).join(', ')} beyond the caller's`);
        if (!caller?.tools && caller === undefined) return part('C', 'spawn', name, "spawn names tools but the caller's rights are unknown");
    }
    return part('B', 'spawn', name, 'spawn within the caller\'s rights');
}

function patchParts(env: Env, patch: unknown): Part[] {
    if (typeof patch !== 'string') return [part('C', 'unknown', 'apply_patch', 'patch missing: unknown shape')];
    const out: Part[] = [];
    for (const m of patch.matchAll(/^\*\*\* (Update|Add|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)) {
        if (m[3]) out.push(pathClass(env, m[3].trim(), 'write', 'patch moves to'));
        else out.push(pathClass(env, m[2].trim(), m[1] === 'Delete' ? 'delete' : 'write', `patch ${m[1].toLowerCase()}s`));
    }
    return out.length ? out : [part('C', 'unknown', 'apply_patch', 'patch names no file: unknown shape')];
}

function toolParts(action: Action, env: Env): Part[] {
    const { tool, input } = action;
    if (READ_TOOLS.has(tool)) {
        const file = input.file_path ?? input.notebook_path ?? input.path;
        const read = part('A', 'read', String(file ?? input.pattern ?? tool), `${tool} reads`);
        // The text of a file no owner wrote taints the turn (D12, I26-I28): see UNTRUSTED_DIRS.
        if (typeof file === 'string' && file && FILE_READ_TOOLS.has(tool) && untrustedRead(env, file)) return [{ ...read, reason: `${tool} reads ${file}: text no owner vetted`, untrusted: true }];
        return [read];
    }
    if (UNTRUSTED_TOOLS.has(tool)) return [{ ...part('A', 'read', String(input.url ?? input.query ?? tool), `${tool} reads the web`, { target: 'unknown' }), untrusted: true }];
    if (tool in WRITE_TOOLS) {
        const p = input[WRITE_TOOLS[tool]];
        if (typeof p !== 'string' || !p) return [part('C', 'unknown', tool, `${tool} without a path: unknown shape`)];
        return [pathClass(env, p, 'write', `${tool} writes`)];
    }
    if (tool === 'apply_patch') return patchParts(env, input.input ?? input.patch);
    if (SPAWN_TOOLS.has(tool)) return [spawn(action)];
    if (tool === 'KillShell' || tool === 'KillBash') return [part('B', 'execute', tool, 'stops a background shell')];
    if (SHELL_TOOLS.has(tool)) {
        const cmd = input.command ?? input.cmd;
        if (Array.isArray(cmd)) {
            if (cmd.some((w) => typeof w !== 'string')) return [part('C', 'unknown', tool, 'command array with non-text words')];
            // Codex wraps commands as [bash, -lc, "<line>"]: the envelope, not an inline-code shape.
            if (cmd.length === 3 && SHELLS.has(String(cmd[0]).split('/').pop()!) && /^-l?c$/.test(cmd[1])) return shellParts(env, cmd[2]);
            return segment(env, { env: {}, words: cmd as string[], writes: [], piped: false });
        }
        return shellParts(env, cmd);
    }
    // Browser tools by family (9.3, D20); an unknown browser tool is R, not C.
    const browser = classifyBrowser(action, { origins: env.ctx.origins, page: env.ctx.page, project: env.ctx.project });
    if (browser) return [{ cls: browser.cls, effects: browser.effects.map((e) => ({ ...e })), reason: browser.reason, untrusted: true }];
    return [{ ...part('C', 'unknown', tool, `unknown tool ${tool}`), untrusted: tool.startsWith('mcp__') }];
}

/** Classifies one tool call. Pure: every fact it uses is in the action or the context. */
export function classify(action: Action, ctx: ClassifyContext): Classification {
    const env: Env = { ctx, cwd: ctx.cwd ?? ctx.project };
    const parts = toolParts(action, env);
    let cls: EffectClass = 'A';
    const effects: Effect[] = [];
    const reasons: string[] = [];
    const targets: Target[] = [];
    let untrusted = false;
    let otherC = false;
    let lossC = false;
    for (const p of parts) {
        let pc = p.cls;
        let reason = p.reason;
        // Any loss decides here; the setting's loss size is applied below, once the part's target is known.
        if (p.lossDependent && ctx.loss) {
            if (isLoss(ctx.loss)) reason = `${reason.replace(/: loss not computed$/, '')}: loss computed`;
            else {
                pc = 'B';
                reason = `${reason.replace(/: loss not computed$/, '')}: facts show no loss`;
            }
        }
        // One script hop (D9): the body of a package script or project script is
        // classified as the command it is; its class counts, its target is a source.
        if (p.signals && (p.signals.packageScript !== undefined || p.signals.script !== undefined)) {
            const body = p.signals.packageScript !== undefined ? ctx.facts?.packageScripts?.[p.signals.packageScript] : ctx.facts?.files?.[p.signals.script!];
            if ((ctx.hopDepth ?? 0) >= 1) p.signals.hop = { class: 'unknown', source: 'script-hop', value: 'a second script hop' };
            else if (body !== undefined) {
                const prefix = Object.entries(p.signals.env ?? {}).map(([k, v]) => `${k}=${JSON.stringify(v)} `).join('');
                const inner = classify({ tool: 'Bash', input: { command: body.split('\n').map((l) => (l.trim() && !l.trim().startsWith('#') ? prefix + l : l)).join('\n') } }, { ...ctx, hopDepth: (ctx.hopDepth ?? 0) + 1, loss: undefined });
                p.signals.hop = { ...inner.target, value: inner.target.value ?? body.slice(0, 80) };
                if (RANK[inner.class] > RANK[pc]) {
                    pc = inner.class;
                    reason = `${reason}; its body: ${inner.reasons.join('; ')}`;
                }
                untrusted ||= inner.untrusted;
            }
        }
        // A part with target signals takes its target from the resolver (1.5); a
        // preset target (a push's branch, the forge) yields only to a stronger one.
        const t = p.signals ? resolveTarget(p.signals, ctx.environment, ctx.facts) : null;
        // Inside a container, pod or remote host the wrapper's target counts too: never local unless declared (S49).
        const around = (p.wrappers ?? []).map((w) => resolveTarget(w, ctx.environment, ctx.facts));
        for (const e of p.effects) {
            e.scope = e.scope || ctx.project;
            if (t) e.target = e.target === 'local' ? t.class : t.source === 'none' ? e.target : worstTarget([e.target, t.class]);
            for (const w of around) e.target = worstTarget([e.target, w.class]);
            const from = [t, ...around].find((x) => x && x.class === e.target);
            targets.push(from ?? { class: e.target, source: 'none' });
            effects.push(e);
        }
        // The loss size (O2 setting) measures the working tree: it may lower a loss-dependent part to B only when every
        // effect of the part lands on `local`. Elsewhere any loss keeps it class C.
        const sizedOut = p.lossDependent && ctx.loss && ctx.lossSize && pc === 'C' && pc === p.cls && !isLoss(ctx.loss, ctx.lossSize);
        if (sizedOut && p.effects.length && p.effects.every((e) => e.target === 'local')) {
            pc = 'B';
            reason = `${reason.replace(/: loss computed$/, '')}: loss below the set size`;
        }
        if (pc === 'C') {
            if (p.lossDependent && ctx.loss && isLoss(ctx.loss)) lossC = true;
            // A destructive statement whose loss the host computed is D10's case like any other computed loss (S61).
            else if (p.statementLoss && !p.lossDependent && ctx.loss?.statement === 'destructive' && pc === p.cls) lossC = true;
            else otherC = true;
        }
        cls = max(cls, pc);
        reasons.push(reason);
        untrusted ||= Boolean(p.untrusted);
    }
    const target = targets.reduce<Target>((w, t) => (t.class !== w.class ? (worstTarget([w.class, t.class]) === t.class ? t : w) : w.source === 'none' ? t : w), { class: 'local', source: 'none' });
    const out: Classification = { class: cls, effects, reasons, untrusted, target };
    if (ctx.loss && isLoss(ctx.loss)) out.loss = ctx.loss;
    if (cls === 'C' && lossC && !otherC) out.lossOnly = true;
    return out;
}
