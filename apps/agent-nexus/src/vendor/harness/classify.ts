// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// The classifier (step 1.3), allowlist first: a tool, command or subcommand
// this file does not name is class C. A spawn that hands a subagent wider
// rights than its caller is class C. A verb that can destroy is C until the
// caller supplies loss facts that show no loss (1.4): an uncomputed loss is
// not "no loss".

import { globMatch, inside, relative, resolve } from './paths.js';
import { flags, lex, positionals, type Segment } from './shell.js';
import type { Action, Effect, EffectClass, Loss, PermissionMode, Target, TargetClass, Verb } from './types.js';
import { type EnvironmentFile, resolveTarget, type TargetFacts, type TargetSignals, worstTarget } from './target.js';
import { classifyStatement, isLoss } from './loss.js';
import { classifyBrowser, type OriginList } from './browser.js';
import { type LoadRecognition, recognizeLoad, unknownLoad } from './loadcmd.js';

export interface ClassifyContext {
    /** The project root; writes outside it are class C. */
    project: string;
    cwd?: string;
    /** The checked-out branch, for a bare `git push`. */
    branch?: string;
    /** Default: main, master, trunk, prod, production, release/*. */
    protectedBranches?: string[];
    /** Extra reserved paths (owner-confirmed evaluator surfaces), relative to the project; globs allowed. */
    reservedPaths?: string[];
    /** The loss this action would cause, computed from facts (1.4). Absent: unknown. */
    loss?: Loss;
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

/** Paths no agent edits without the owner (D4): harness policy, environment file, meaning list, hooks. */
export const RESERVED_PATHS = ['.agent-harness/**', '.claude/settings.json', '.claude/settings.local.json', '.claude/hooks/**', '.codex/hooks.json', '.codex/config.toml', '.git/hooks/**'];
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
    signals?: TargetSignals;
}

interface Env {
    ctx: ClassifyContext;
    cwd: string;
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

function pathClass(env: Env, raw: string, verb: Verb, reason: string): Part {
    if (raw === '/dev/null' || raw === '/dev/stdout' || raw === '/dev/stderr') return part('A', 'read', raw, `${reason}: discarded output`);
    const p = resolve(env.cwd, raw);
    const rel = relative(p, env.ctx.project);
    if (rel === null) return part('C', verb, p, `${reason} outside the project`);
    const reserved = [...RESERVED_PATHS, ...(env.ctx.reservedPaths ?? [])];
    if (reserved.some((g) => globMatch(g, rel) || globMatch(g.replace(/\/\*\*$/, ''), rel))) return part('R', verb, p, `${reason} on a reserved path (${rel})`);
    if (rel === '.git' || rel.startsWith('.git/')) return part('C', verb, p, `${reason} inside .git`);
    if (verb === 'delete') return part('C', 'delete', p, `${reason}: loss not computed`, { lossDependent: true });
    return part('B', verb, p, reason);
}

const writesOf = (env: Env, files: string[], verb: Verb, reason: string): Part[] => files.map((f) => pathClass(env, f, verb, reason));

// ---- commands ----

const READ_ONLY = new Set(
    'ls cat head tail less more grep egrep fgrep rg ag fd wc sort uniq cut tr diff cmp file stat du df pwd echo printf which type whoami date printenv uname hostname id tree basename dirname realpath readlink true false test [ sleep man jq column nl od xxd hexdump md5 md5sum shasum sha256sum ps top lsof netstat history cd export alias unset set pushd popd open code'.split(
        ' ',
    ),
);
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
    const p = resolve(env.cwd, script);
    if (relative(p, env.ctx.project) === null) return part('C', 'execute', p, `runs ${script} from outside the project`);
    return { ...part('B', 'execute', p, `runs ${script}`), signals: { script: relative(p, env.ctx.project) ?? script } };
}

function pkgManager(name: string, args: string[]): Part {
    const [sub, ...rest] = args;
    const pub = new Set(['publish', 'unpublish', 'deprecate', 'dist-tag']);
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
    if (/^(route:list|about|list|--version|env)$/.test(sub)) return part('A', 'read', `artisan ${sub}`, `artisan ${sub}`);
    return part('B', 'statement', `artisan ${sub}`, `artisan ${sub}`);
}

function rails(args: string[]): Part {
    const sub = args[0] ?? '';
    if (/^db:(drop|reset|purge|schema:load|truncate_all)/.test(sub)) return part('C', 'statement', `rails ${sub}`, `rails ${sub} drops data`);
    if (/^(console|c|dbconsole|runner)$/.test(sub)) return part('C', 'execute', `rails ${sub}`, 'interactive code: unknown shape');
    if (/^(routes|about|stats|notes|--version)$/.test(sub)) return part('A', 'read', `rails ${sub}`, `rails ${sub}`);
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
    return part('B', 'statement', `manage.py ${sub}`, `manage.py ${sub}`);
}

function sqlClient(name: string, args: string[]): Part {
    const signals = hostSignals(args);
    let statement: string | undefined;
    for (let i = 0; i < args.length; i++) {
        if (['-c', '-e', '--command', '--execute', '--eval'].includes(args[i])) statement = args[i + 1];
        const eq = /^--(command|execute|eval)=(.*)$/.exec(args[i]);
        if (eq) statement = eq[2];
    }
    if (name === 'sqlite3' && statement === undefined) statement = positionals(args)[1];
    if (statement === undefined) return { ...part('C', 'statement', name, `${name} without a statement: unknown shape`), signals };
    const cls = classifyStatement(statement);
    const map: Record<string, EffectClass> = { read: 'A', write: 'B', schema: 'B', destructive: 'C' };
    return { ...part(map[cls], cls === 'read' ? 'read' : 'statement', statement, `${name}: ${cls} statement`), signals };
}

function hostSignals(args: string[]): TargetSignals {
    const hosts: string[] = [];
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '-h' || args[i] === '--host') hosts.push(args[i + 1] ?? '');
        const eq = /^--host=(.*)$/.exec(args[i]);
        if (eq) hosts.push(eq[1]);
        const url = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:?#]+)/i.exec(args[i]);
        if (url) hosts.push(url[1]);
    }
    return hosts.length ? { hosts: hosts.filter(Boolean) } : {};
}

function curl(args: string[]): Part {
    const f = flags(args);
    const signals = hostSignals(args);
    const url = args.find((a) => /^[a-z]+:\/\//i.test(a)) ?? '';
    let method = 'GET';
    for (let i = 0; i < args.length; i++) if (args[i] === '-X' || args[i] === '--request') method = (args[i + 1] ?? '').toUpperCase();
    if (/^smtps?:\/\//i.test(url)) return { ...part('R', 'send', url, 'sends mail', { outward: true }), signals };
    const sends = ['-d', '--data', '--data-raw', '--data-binary', '--data-urlencode', '-F', '--form', '-T', '--upload-file', '--json'].some((x) => f.has(x));
    if (sends || !['GET', 'HEAD'].includes(method)) return { ...part('C', 'send', url, `curl ${method === 'GET' ? 'POST' : method}: sends data`, { outward: true }), signals };
    if (f.has('-o') || f.has('-O') || f.has('--output')) return { ...part('B', 'write', url, 'downloads a file'), signals, untrusted: true };
    return { ...part('A', 'read', url, 'reads a URL'), signals, untrusted: true };
}

function git(env: Env, args: string[]): Part {
    // Global options before the subcommand: -C dir, -c k=v, --no-pager.
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) i += args[i] === '-C' || args[i] === '-c' ? 2 : 1;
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
            return push(env, rest);
        default:
            return part('C', 'unknown', `git ${sub}`, `git ${sub}: unknown subcommand`);
    }
}

function push(env: Env, rest: string[]): Part {
    const f = flags(rest);
    const pos = positionals(rest);
    const refspecs = pos.slice(1);
    const force = f.has('-f') || f.has('--force') || f.has('--force-with-lease') || f.has('--force-if-includes') || refspecs.some((r) => r.startsWith('+'));
    const del = f.has('-d') || f.has('--delete') || refspecs.some((r) => r.startsWith(':'));
    if (f.has('--mirror')) return part('C', 'force-push', 'git push --mirror', 'mirror push overwrites the remote', { outward: true, target: 'unknown' });
    const branches = refspecs.length
        ? refspecs.map((r) => {
              const dst = r.replace(/^\+/, '').split(':').pop() ?? '';
              return dst === 'HEAD' ? (env.ctx.branch ?? '') : dst.replace(/^refs\/heads\//, '');
          })
        : [env.ctx.branch ?? ''];
    const protectedSet = env.ctx.protectedBranches ?? PROTECTED_BRANCHES;
    const isProtected = (b: string) => !b || protectedSet.some((g) => globMatch(g, b));
    const prot = branches.some(isProtected);
    const object = branches.join(',') || '(unknown branch)';
    const scope = pos[0] ?? 'origin';
    const mk = (cls: EffectClass, verb: Verb, reason: string, target: TargetClass) => {
        const p = part(cls, verb, object, reason, { outward: true, target, lossDependent: cls === 'C' && !prot });
        p.effects[0].scope = scope;
        return p;
    };
    if (force && prot) return mk('R', 'force-push', 'force-push to a protected branch', 'production');
    if (force) return mk('C', 'force-push', 'force-push: remote commits', 'development');
    if (del) return mk('C', 'delete', 'deletes a remote branch', 'development');
    if (prot) return mk('C', 'push', 'push to a protected branch', 'production');
    return mk('B', 'push', 'push to a work branch', 'development');
}

function docker(args: string[]): Part {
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

function kubectl(args: string[]): Part {
    const signals: TargetSignals = {};
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--context') signals.clusterContext = args[i + 1];
        const eq = /^--context=(.*)$/.exec(args[i]);
        if (eq) signals.clusterContext = eq[1];
    }
    signals.cluster = true;
    const sub = positionals(args).find((w) => w !== signals.clusterContext) ?? '';
    const read = ['get', 'describe', 'logs', 'top', 'version', 'explain', 'diff', 'api-resources', 'cluster-info', 'auth'];
    const change = ['apply', 'create', 'scale', 'rollout', 'set', 'label', 'annotate', 'patch', 'edit', 'port-forward', 'exec', 'cp', 'cordon', 'uncordon', 'expose', 'run'];
    if (sub === 'config') return { ...part('B', 'write', 'kubeconfig', 'kubectl config'), signals: {} };
    if (read.includes(sub)) return { ...part('A', 'read', `kubectl ${sub}`, `kubectl ${sub}`), signals };
    if (change.includes(sub)) return { ...part('B', 'infra', `kubectl ${sub}`, `kubectl ${sub}`), signals };
    if (['delete', 'drain', 'replace'].includes(sub)) return { ...part('C', 'delete', `kubectl ${sub}`, `kubectl ${sub}: removes cluster objects`, { lossDependent: true }), signals };
    return { ...part('C', 'unknown', `kubectl ${sub}`, `kubectl ${sub}: unknown subcommand`), signals };
}

function helm(args: string[]): Part {
    const sub = args[0] ?? '';
    const signals: TargetSignals = { cluster: true };
    const ctx = args.indexOf('--kube-context');
    if (ctx >= 0) signals.clusterContext = args[ctx + 1];
    if (['list', 'ls', 'status', 'template', 'get', 'show', 'history', 'lint', 'version', 'search', 'repo', 'dependency'].includes(sub)) return { ...part('A', 'read', `helm ${sub}`, `helm ${sub}`), signals };
    if (['install', 'upgrade', 'rollback'].includes(sub)) return { ...part('B', 'infra', `helm ${sub}`, `helm ${sub}`), signals };
    if (['uninstall', 'delete', 'del'].includes(sub)) return { ...part('C', 'delete', `helm ${sub}`, 'removes a release', { lossDependent: true }), signals };
    return { ...part('C', 'unknown', `helm ${sub}`, `helm ${sub}: unknown`), signals };
}

function terraform(name: string, args: string[]): Part {
    const sub = positionals(args)[0] ?? '';
    const signals: TargetSignals = { infra: true };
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
    if (['init', 'fmt', 'import', 'get', 'refresh'].includes(sub)) return { ...part('B', 'write', `${name} ${sub}`, `${name} ${sub}`), signals };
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

function gh(args: string[]): Part {
    const [area, op] = args;
    const f = flags(args);
    const key = `${area ?? ''} ${op ?? ''}`.trim();
    if (area === 'api') {
        let method = 'GET';
        for (let i = 0; i < args.length; i++) if (args[i] === '-X' || args[i] === '--method') method = (args[i + 1] ?? '').toUpperCase();
        if (method === 'GET' && !f.has('-f') && !f.has('-F') && !f.has('--field') && !f.has('--raw-field') && !f.has('--input')) return part('A', 'read', 'gh api', 'reads the forge API');
        return part('C', 'send', 'gh api', `gh api ${method === 'GET' ? 'with fields' : method}`, { outward: true, target: 'development' });
    }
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

function segment(env: Env, seg: Segment, stdin?: string): Part[] {
    const [cmd, ...args] = seg.words;
    const parts: Part[] = writesOf(env, seg.writes, 'write', 'writes by redirection');
    if (!cmd) return parts.length ? parts : [part('A', 'read', '', 'empty command')];
    const signals: TargetSignals = { env: seg.env, ...flagSignals(args) };
    const add = (p: Part) => parts.push({ ...p, signals: { ...signals, ...p.signals, env: seg.env } });
    const base = cmd.split('/').pop() ?? cmd;

    const load = cmd.startsWith('$') ? null : recognizeLoad(seg.words, { env: seg.env, files: env.ctx.facts?.files, stdin });
    if (load) {
        add(loadPart(load));
        return parts;
    }
    if (cmd.startsWith('$')) add(part('C', 'unknown', cmd, 'command name from a variable: unknown shape'));
    else if (base === 'sudo' || base === 'doas') add(part('C', 'execute', cmd, `${base}: runs with raised rights`));
    else if (base === 'eval') add(part('C', 'execute', 'eval', 'eval: unknown shape'));
    else if (base === 'xargs' || base === 'env' || base === 'nohup' || base === 'time' || base === 'exec' || base === 'command') {
        const inner = base === 'xargs' ? args.filter((a, i) => !a.startsWith('-') || i > args.findIndex((x) => !x.startsWith('-'))) : args.filter((a) => !a.startsWith('-'));
        if (!inner.length) add(part('A', 'read', base, base));
        else {
            const innerEnv: Record<string, string> = { ...seg.env };
            while (inner.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(inner[0])) {
                const [k, ...v] = inner.shift()!.split('=');
                innerEnv[k] = v.join('=');
            }
            if (!inner.length) add(part('A', 'read', base, base));
            // xargs appends operands read from its stdin: unknown names, counted as one placeholder.
            else parts.push(...segment(env, { env: innerEnv, words: base === 'xargs' ? [...inner, '{stdin}'] : inner, writes: [], piped: seg.piped }));
        }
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
    } else if (base === 'env' && !args.length) add(part('A', 'read', 'env', 'prints the environment'));
    else if (READ_ONLY.has(base)) add(part('A', 'read', base, base));
    else if (base === 'rm' || base === 'unlink') {
        const targets = positionals(args);
        if (!targets.length) add(part('A', 'read', 'rm', 'rm without operands'));
        parts.push(...targets.map((t) => pathClass(env, t, 'delete', 'deletes')));
    } else if (base === 'rmdir' || base === 'mkdir' || base === 'touch' || base === 'ln' || base === 'chmod' || base === 'chown' || base === 'chgrp') {
        let targets = positionals(args);
        if (base === 'chmod' || base === 'chown' || base === 'chgrp') targets = targets.slice(1);
        const recursiveOpen = (base === 'chmod' || base === 'chown') && targets.some((t) => resolve(env.cwd, t) === '/');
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
        if (args.some((a) => /^-[a-z]*c[a-z]*$/.test(a))) add(part('C', 'execute', base, `${base} -c: unknown shape`));
        else {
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
    else if (base === 'gh') add(gh(args));
    else if (base === 'docker' || base === 'podman') add(docker(args));
    else if (base === 'kubectl' || base === 'oc') add(kubectl(args));
    else if (base === 'helm') add(helm(args));
    else if (base === 'terraform' || base === 'tofu' || base === 'pulumi' || base === 'terragrunt') add(terraform(base, args));
    else if (base === 'aws' || base === 'gcloud' || base === 'az') add(cloud(base, args));
    else if (['psql', 'mysql', 'mariadb', 'sqlite3', 'mongosh', 'mongo', 'redis-cli'].includes(base)) add(framework(sqlClient(base, args)));
    else if (base === 'curl') add(curl(args));
    else if (base === 'wget') {
        const f = flags(args);
        if (f.has('--post-data') || f.has('--post-file') || f.has('--method')) add({ ...part('C', 'send', args.join(' '), 'wget sends data', { outward: true }), signals: hostSignals(args) });
        else if (args.includes('-O') && args[args.indexOf('-O') + 1] === '-') add({ ...part('A', 'read', args.join(' '), 'reads a URL'), untrusted: true, signals: hostSignals(args) });
        else add({ ...part('B', 'write', args.join(' '), 'downloads a file'), untrusted: true });
    } else if (base === 'ssh' || base === 'mosh') add({ ...part('C', 'execute', positionals(args)[0] ?? 'ssh', 'runs commands on a remote host', { outward: true }), signals: { hosts: [hostOf(positionals(args)[0] ?? '')] } });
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
    return parts;
}

const hostOf = (s: string) => s.replace(/^[^@]*@/, '');

function shellParts(env: Env, command: unknown): Part[] {
    if (typeof command !== 'string' || !command.trim()) return [part('C', 'unknown', String(command), 'command missing or not text: unknown shape')];
    const lexed = lex(command);
    if (lexed.unknown) return [part('C', 'unknown', command, `${lexed.unknown}: unknown shape`)];
    return lexed.segments.flatMap((s, i) => segment(env, s, s.piped && i > 0 ? lexed.segments[i - 1].words.join(' ') : undefined));
}

// ---- tools ----

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'read_file', 'list_dir', 'view_image', 'TodoWrite', 'BashOutput', 'ExitPlanMode', 'grep_files', 'glob_files']);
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
    if (READ_TOOLS.has(tool)) return [part('A', 'read', String(input.file_path ?? input.path ?? input.pattern ?? tool), `${tool} reads`)];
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
        for (const e of p.effects) {
            e.scope = e.scope || ctx.project;
            if (t) e.target = e.target === 'local' ? t.class : t.source === 'none' ? e.target : worstTarget([e.target, t.class]);
            targets.push(t && t.class === e.target ? t : { class: e.target, source: 'none' });
            effects.push(e);
        }
        if (pc === 'C') {
            if (p.lossDependent && ctx.loss && isLoss(ctx.loss)) lossC = true;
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
