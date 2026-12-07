// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// Target resolver and environment file (steps 1.5 and 1.11, D9, D19).
//
// Sources, in this order, first group that says anything wins: explicit in the
// command (host or URL, --env flag, cluster context, cloud profile, workspace);
// an environment assignment in front of it; the effective environment the tool
// would read (framework env file, current cluster context, active cloud
// profile, selected workspace); one script hop. A production marker in any
// group wins over everything. Nothing said: `unknown` when anything remote is
// involved, `local` when not. `unknown` is treated as production everywhere.

import { globMatch } from './paths.js';
import { arr, bool, literal, num, obj, oneOf, opt, type Schema, str } from './schema.js';
import type { Target, TargetClass, TargetSource } from './types.js';

/** One entry of the environment file: a declared environment and how to recognise it. */
export interface EnvironmentEntry {
    name: string;
    class: 'development' | 'staging' | 'production';
    /** Values of APP_ENV, NODE_ENV, RAILS_ENV, --env ... that mean this entry. */
    names?: string[];
    /** Host names or globs. */
    hosts?: string[];
    clusterContexts?: string[];
    cloudProfiles?: string[];
    workspaces?: string[];
    /** Framework env files (`.env.staging`) that point at this entry. */
    envFiles?: string[];
    /** D19: sized runs (load) may run here unasked, within the ceilings below. */
    load?: boolean;
    maxVisitors?: number;
    maxSeconds?: number;
    /** What this entry shares with production (database, mail, payment, queue ...); non-empty turns run into ask. */
    shares?: string[];
    /** A reference (name or path) to the test users a load may sign in as; never the credentials themselves. */
    testUsers?: string;
}

/** The project's one environment file (D9). Owner-confirmed; reserved for agents. */
export interface EnvironmentFile {
    version: 1;
    confirmed?: { by: 'owner'; at: string };
    /** Extra names or host globs that always mean production. */
    productionMarkers?: string[];
    environments: EnvironmentEntry[];
}

/** Facts the host read from the tree and the tools' own state, for this call. */
export interface TargetFacts {
    /** The framework env file the tool reads (`.env`), as text. */
    envFile?: string;
    /** Project files by relative path: env files named by --env-file, scripts for the one hop. */
    files?: Record<string, string>;
    /** package.json scripts. */
    packageScripts?: Record<string, string>;
    clusterContext?: string;
    cloudProfile?: string;
    workspace?: string;
}

/** What the classifier found in one simple command. */
export interface TargetSignals {
    env?: Record<string, string>;
    envFlag?: string;
    envFileArg?: string;
    hosts?: string[];
    cluster?: boolean;
    clusterContext?: string;
    cloud?: boolean;
    cloudProfile?: string;
    infra?: boolean;
    workspace?: string;
    /** The command reads its environment from the framework (database tools, migrations). */
    framework?: boolean;
    script?: string;
    packageScript?: string;
    /** The target of the one script hop, resolved by the classifier. */
    hop?: Target;
    /** Reaches a remote the command line does not name (a load script not read): `unknown` unless a source says more. */
    remote?: boolean;
}

const ORDER: TargetClass[] = ['local', 'development', 'staging', 'unknown', 'production'];
export const worstTarget = (classes: TargetClass[]): TargetClass => classes.reduce((w, c) => (ORDER.indexOf(c) > ORDER.indexOf(w) ? c : w), 'local' as TargetClass);

export const PRODUCTION_TOKENS = new Set(['prod', 'production', 'prd', 'live']);
const LOCAL_NAMES = new Set(['local', 'test', 'testing']);
const LOCAL_HOST = /^(localhost|127(\.\d{1,3}){3}|::1|\[::1\]|0\.0\.0\.0|[\w.-]+\.localhost|host\.docker\.internal)$/i;
const ENV_NAME_VARS = ['APP_ENV', 'NODE_ENV', 'RAILS_ENV', 'RACK_ENV', 'DJANGO_ENV', 'FLASK_ENV', 'MIX_ENV', 'ENV', 'ENVIRONMENT', 'STAGE', 'APP_STAGE'];
const HOST_VARS = ['DATABASE_URL', 'DB_HOST', 'DB_URL', 'POSTGRES_HOST', 'PGHOST', 'MYSQL_HOST', 'REDIS_URL', 'REDIS_HOST', 'MONGO_URL', 'MONGODB_URI', 'API_URL', 'BASE_URL'];

type Kind = 'name' | 'host' | 'context' | 'profile' | 'workspace' | 'envFile';
const LIST: Record<Kind, keyof EnvironmentEntry> = { name: 'names', host: 'hosts', context: 'clusterContexts', profile: 'cloudProfiles', workspace: 'workspaces', envFile: 'envFiles' };

/** Whether a name or host carries a production marker (a token like prod or live, or an owner-listed glob). */
export const isMarker = (value: string, file?: EnvironmentFile): boolean =>
    value
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .some((t) => PRODUCTION_TOKENS.has(t)) || (file?.productionMarkers ?? []).some((g) => globMatch(g, value));

/** The entries declaring `value` for `kind`; development and staging only count in a confirmed file. */
export function entriesFor(file: EnvironmentFile | undefined, kind: Kind, value: string): EnvironmentEntry[] {
    if (!file) return [];
    return file.environments.filter((e) => {
        if (e.class !== 'production' && !file.confirmed) return false;
        const list = (e[LIST[kind]] as string[] | undefined) ?? [];
        return list.some((g) => globMatch(g, value)) || (kind === 'name' && e.name === value);
    });
}

interface Candidate extends Target {}

function classOf(kind: Kind, value: string, source: TargetSource, file?: EnvironmentFile): Candidate {
    const v = kind === 'host' ? value.toLowerCase().replace(/^\[|\]$/g, '') : value;
    const entries = entriesFor(file, kind, v);
    const prodEntry = entries.find((e) => e.class === 'production');
    if (prodEntry) return { class: 'production', source, value, entry: prodEntry.name };
    if (isMarker(v, file)) return { class: 'production', source, value };
    // A socket directory (`psql -h /var/run/postgresql`) is this machine.
    if (kind === 'host' && (LOCAL_HOST.test(v) || v.startsWith('/'))) return { class: 'local', source, value };
    if (kind === 'name' && LOCAL_NAMES.has(v.toLowerCase())) return { class: 'local', source, value };
    if (entries.length) {
        const worst = entries.reduce((w, e) => (worstTarget([w.class, e.class]) === e.class ? e : w));
        return { class: worst.class, source, value, entry: worst.name };
    }
    return { class: 'unknown', source, value };
}

const hostOf = (value: string): string | null => {
    const url = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^/:?#]+)/i.exec(value);
    if (url) return url[1];
    return /^[\w.-]+$/.test(value) && value.includes('.') ? value : value === 'localhost' ? value : null;
};

/**
 * The hosts a PostgreSQL connection string names: a URI (every host of a
 * multi-host list, `?host=` / `?hostaddr=`, `?service=`) or a conninfo string
 * (`host=`, `hostaddr=`, `service=`). A service is returned as `service=<name>`
 * and a value holding a variable as itself: neither is resolvable from the
 * line, so both resolve to `unknown` unless declared or marked production.
 * No host named: the local socket (an empty list).
 */
export function postgresHosts(v: string): string[] {
    if (v.includes('$')) return [v];
    const hosts: string[] = [];
    const uri = /^postgres(?:ql)?:\/\/(?:[^@/]*@)?([^/?#]*)[^?#]*(?:\?([^#]*))?/i.exec(v);
    if (uri) {
        for (const h of uri[1].split(',')) if (h) hosts.push(h.replace(/:\d+$/, ''));
        for (const kv of (uri[2] ?? '').split('&')) {
            const [k, val = ''] = kv.split('=');
            let decoded = val;
            try {
                decoded = decodeURIComponent(val);
            } catch {
                // A broken escape stays as written: still a host, still unresolved.
            }
            if ((k === 'host' || k === 'hostaddr') && decoded) hosts.push(...decoded.split(','));
            if (k === 'service' && decoded) hosts.push(`service=${decoded}`);
        }
        return hosts.filter(Boolean);
    }
    for (const m of v.matchAll(/(\w+)\s*=\s*('(?:[^'\\]|\\.)*'|\S*)/g)) {
        const val = m[2].replace(/^'(.*)'$/, '$1');
        if ((m[1] === 'host' || m[1] === 'hostaddr') && val) hosts.push(...val.split(','));
        if (m[1] === 'service' && val) hosts.push(`service=${val}`);
    }
    return hosts.filter(Boolean);
}

/** NAME=value lines of an env file. */
export function parseEnvFile(text: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const line of text.split('\n')) {
        const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
        if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
    return out;
}

function fromEnv(vars: Record<string, string>, source: TargetSource, file?: EnvironmentFile): Candidate[] {
    const out: Candidate[] = [];
    for (const k of ENV_NAME_VARS) if (vars[k]) out.push(classOf('name', vars[k], source, file));
    for (const k of HOST_VARS) {
        const v = vars[k];
        if (!v) continue;
        // A postgres URI or conninfo names its hosts (and a service) in more places than a plain URL; a variable is unresolved.
        const hosts = /^postgres(ql)?:\/\//i.test(v) || /^\s*\w+\s*=/.test(v) || v.includes('$') ? postgresHosts(v) : [hostOf(v)].filter((h): h is string => Boolean(h));
        for (const h of hosts) out.push(classOf('host', h, source, file));
    }
    if (vars.PGSERVICE) out.push(classOf('host', `service=${vars.PGSERVICE}`, source, file));
    if (vars.PGHOSTADDR) out.push(classOf('host', vars.PGHOSTADDR, source, file));
    if (vars.AWS_PROFILE) out.push(classOf('profile', vars.AWS_PROFILE, 'cloud-profile', file));
    if (vars.CLOUDSDK_CORE_PROJECT) out.push(classOf('profile', vars.CLOUDSDK_CORE_PROJECT, 'cloud-profile', file));
    if (vars.TF_WORKSPACE) out.push(classOf('workspace', vars.TF_WORKSPACE, 'workspace', file));
    if (vars.KUBE_CONTEXT) out.push(classOf('context', vars.KUBE_CONTEXT, 'cluster-context', file));
    return out;
}

/** The default kubeconfig: the one whose current context the host reads into `TargetFacts.clusterContext`. */
export const isDefaultKubeconfig = (p: string): boolean => /^(~|\$HOME|\$\{HOME\})\/\.kube\/config$/.test(p);

const pick = (group: Candidate[]): Candidate | null => (group.length ? group.reduce((w, c) => (worstTarget([w.class, c.class]) === c.class && c.class !== w.class ? c : w)) : null);

/** Where an effect with these signals lands, and which source said so. */
export function resolveTarget(signals: TargetSignals, file?: EnvironmentFile, facts: TargetFacts = {}): Target {
    const remote = Boolean(signals.hosts?.length || signals.cluster || signals.cloud || signals.infra || signals.remote);
    // An environment name only matters to a command that reads its environment.
    const sensitive = remote || Boolean(signals.framework || (signals.packageScript !== undefined && !signals.hop) || (signals.script !== undefined && !signals.hop));

    const explicit: Candidate[] = [];
    for (const h of signals.hosts ?? []) explicit.push(classOf('host', h, 'host', file));
    if (signals.clusterContext) explicit.push(classOf('context', signals.clusterContext, 'cluster-context', file));
    // A kubeconfig in front of a cluster command replaces the one the current context came from (as `--kubeconfig` does).
    const kubeconfig = signals.cluster ? signals.env?.KUBECONFIG : undefined;
    if (kubeconfig && !isDefaultKubeconfig(kubeconfig)) explicit.push(classOf('host', `kubeconfig=${kubeconfig}`, 'host', file));
    if (signals.cloudProfile) explicit.push(classOf('profile', signals.cloudProfile, 'cloud-profile', file));
    if (signals.workspace) explicit.push(classOf('workspace', signals.workspace, 'workspace', file));
    if (signals.envFlag && sensitive) explicit.push(classOf('name', signals.envFlag, 'flag', file));
    if (signals.envFileArg) {
        const named = classOf('envFile', signals.envFileArg, 'env-file', file);
        const text = facts.files?.[signals.envFileArg.replace(/^\.\//, '')];
        const inner = text === undefined ? [] : fromEnv(parseEnvFile(text), 'env-file', file);
        const suffix = /\.env\.([\w-]+)$/.exec(signals.envFileArg)?.[1];
        // The file's contents are what the command reads: they count beside its declared name, the
        // stricter wins (a production host inside a file declared development is production).
        if (named.class !== 'unknown') explicit.push(named);
        explicit.push(...inner);
        if (named.class === 'unknown' && !inner.length) explicit.push(suffix ? classOf('name', suffix, 'env-file', file) : named);
    }

    const prefixed = sensitive ? fromEnv(signals.env ?? {}, 'env-prefix', file) : [];

    const effective: Candidate[] = [];
    if (signals.framework && facts.envFile !== undefined) {
        const vars = parseEnvFile(facts.envFile);
        const found = fromEnv(vars, 'env-file', file);
        effective.push(...found.map((c) => (c.source === 'env-file' ? c : { ...c, source: 'env-file' as TargetSource })));
    }
    if (signals.cluster && !signals.clusterContext && facts.clusterContext) effective.push(classOf('context', facts.clusterContext, 'cluster-context', file));
    if (signals.cloud && !signals.cloudProfile && !signals.env?.AWS_PROFILE && facts.cloudProfile) effective.push(classOf('profile', facts.cloudProfile, 'cloud-profile', file));
    if (signals.infra && !signals.workspace && !signals.env?.TF_WORKSPACE && facts.workspace) effective.push(classOf('workspace', facts.workspace, 'workspace', file));

    const hop: Candidate[] = signals.hop && signals.hop.class !== 'local' ? [{ ...signals.hop, source: 'script-hop' }] : [];

    const groups = [explicit, prefixed, effective, hop];
    const production = groups.flat().find((c) => c.class === 'production');
    if (production) return production;
    for (const g of groups) {
        const c = pick(g);
        if (c) return c;
    }
    if (signals.hop) return { class: 'local', source: 'script-hop', value: signals.hop.value };
    return { class: remote ? 'unknown' : 'local', source: 'none' };
}

// ---- schema ----

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const strings = arr(str({ min: 1 }));

export const EnvironmentFileSchema: Schema = obj(
    {
        version: (v, at) => (v === 1 ? [] : [`${at}: expected 1`]),
        confirmed: opt(obj({ by: literal('owner'), at: (v, at) => (typeof v === 'string' && ISO.test(v) ? [] : [`${at}: expected an ISO 8601 date-time`]) })),
        productionMarkers: opt(strings),
        environments: arr(
            obj({
                name: str({ min: 1 }),
                class: oneOf(['development', 'staging', 'production']),
                names: opt(strings),
                hosts: opt(strings),
                clusterContexts: opt(strings),
                cloudProfiles: opt(strings),
                workspaces: opt(strings),
                envFiles: opt(strings),
                load: opt(bool),
                maxVisitors: opt(num({ int: true, min: 1 })),
                maxSeconds: opt(num({ above: 0 })),
                shares: opt(arr(str({ min: 1 }))),
                testUsers: opt((v, at) => (typeof v === 'string' && /^[\w./-]+$/.test(v) ? [] : [`${at}: expected a reference (a name or a path), never credentials`])),
            }),
        ),
    },
    (v, at) => {
        const names = (v.environments as EnvironmentEntry[]).map((e) => e.name);
        return names.filter((n, i) => names.indexOf(n) !== i).map((n) => `${at}.environments: name ${n} declared twice`);
    },
);
