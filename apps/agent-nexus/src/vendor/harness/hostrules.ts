// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// Host rules (step 2.3, N0): the harness's reserved set (D4) and production
// markers (D9) written as Claude Code permission rules. A pure generator: it
// reads no settings file and writes none. `deny` holds the reserved set,
// `ask` the production markers; it never emits an `allow` rule. Rules are a
// net, not the boundary: a Bash rule matches the command text as written
// (`git -C . push` slips past `Bash(git push *)`), so the classifier and the
// gate stay the decision.
//
// Rule forms used (Claude Code permission docs): `Bash(<pattern>)` where `*`
// matches any text and a trailing ` *` also matches the bare command;
// `Edit(<gitignore path>)`, which covers every built-in file-editing tool
// (`Write(path)` rules are accepted but never match, so none are emitted), with
// `/path` anchored at the settings source (the project, for
// `.claude/settings.json`); `WebFetch(domain:<host>)` with a leading `*.` for
// any subdomain depth.

import { classify, PROTECTED_BRANCHES, RESERVED_PATHS } from './classify.js';
import { EVALUATOR_SURFACES, HARNESS_SURFACES } from './dial.js';
import { decide } from './gate.js';
import { PRODUCTION_TOKENS } from './target.js';
import { validate } from './validate.js';

export interface HostRuleOptions {
    /** Default: `PROTECTED_BRANCHES`. */
    protectedBranches?: string[];
    /** Project-reserved paths (owner-confirmed evaluator surfaces), relative to the project; globs allowed. */
    reservedPaths?: string[];
    /** The owner-confirmed meaning list (D3), relative to the project; globs allowed. */
    meaningList?: string[];
}

export interface Refusal {
    value: string;
    reason: string;
}

export interface HostRules {
    deny: string[];
    ask: string[];
    /** Values that produced no rule (or a narrower one), each with the reason. */
    refused: Refusal[];
}

/** One reserved command form: the Bash deny pattern and a command it matches that the classifier reserves. */
export interface CommandForm {
    rule: string;
    probe: string;
}

const PROBE_CONTEXT = { project: '/repo', cwd: '/repo', branch: 'feat/x' };

// ---- matching (the documented Bash wildcard semantics) ----

const normalizeCommand = (s: string) => s.trim().replace(/\s+/g, ' ');

/**
 * Whether a Bash rule's specifier matches a command, per the documented
 * semantics: `*` is any text (spaces included), a trailing ` *` that is the
 * only wildcard also matches the bare command, `:*` at the end is ` *`.
 * Whitespace runs are folded, which errs toward matching.
 */
export function bashRuleMatches(specifier: string, command: string): boolean {
    let p = normalizeCommand(specifier);
    if (p.endsWith(':*')) p = `${p.slice(0, -2)} *`;
    const cmd = normalizeCommand(command);
    const re = new RegExp(`^${p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's');
    if (re.test(cmd)) return true;
    return p.endsWith(' *') && p.indexOf('*') === p.length - 1 && cmd === p.slice(0, -2);
}

// ---- value safety ----

const VALUE = /^[A-Za-z0-9._\-*?:@/]+$/;
const PATH = /^[A-Za-z0-9._\-*/]+$/;
const BRANCH = /^[A-Za-z0-9._\-/*]+$/;
const HOST_LIKE = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** A marker value as a Bash wildcard fragment, or the reason it is refused. */
function fragment(v: unknown): { ok: string } | { reason: string } {
    if (typeof v !== 'string') return { reason: 'not a string' };
    if (!VALUE.test(v)) return { reason: 'holds a character a rule cannot carry safely (space, quote, parenthesis, newline, shell metacharacter)' };
    const f = v.replace(/\?/g, '*').replace(/\*+/g, '*');
    if (f.replace(/\*/g, '').length < 3) return { reason: 'too short or mostly wildcard: the rule would match almost every command' };
    return { ok: f };
}

function editRule(raw: unknown): { ok: string } | { reason: string } {
    if (typeof raw !== 'string' || !raw) return { reason: 'empty or not a string' };
    const p = raw.replace(/\\/g, '/');
    if (!PATH.test(p)) return { reason: 'holds a character with gitignore or rule meaning (space, !, #, [, ], ?, quote, parenthesis, newline)' };
    if (p.startsWith('/') || p.startsWith('~')) return { reason: 'absolute or home path: reserved paths are relative to the project' };
    if (p.split('/').some((s) => s === '..' || s === '.' || s === '')) return { reason: 'a . or .. or empty segment' };
    return { ok: p.startsWith('**/') ? `Edit(${p})` : `Edit(/${p})` };
}

// ---- deny: reserved commands ----

const PKG = ['npm', 'pnpm', 'yarn'];
const PKG_SUBS = ['publish', 'unpublish', 'deprecate', 'dist-tag'];
const DEPLOY_CLIS = ['fly', 'flyctl', 'netlify', 'firebase', 'serverless', 'sls', 'kamal', 'cap', 'heroku'];
const DEPLOY_WORDS = ['deploy', 'up', 'release', 'publish'];
const STRIPE_OBJECTS = ['payouts', 'charges', 'refunds', 'transfers', 'payment_intents'];
const STRIPE_OPS = ['create', 'confirm', 'capture'];
const MAILERS = ['mail', 'mailx', 'sendmail', 'mutt', 'swaks', 'msmtp'];
const SECRET_OPS = ['rotate-secret', 'put-secret-value', 'update-secret'];
const FORCE_FLAGS = ['--force', '-f', '--force-with-lease', '--force-if-includes'];

/** The candidate forms; only those whose probe the classifier reserves are kept. */
function candidates(branches: string[]): CommandForm[] {
    const f: CommandForm[] = [];
    const add = (rule: string, probe: string) => f.push({ rule: `Bash(${rule})`, probe });
    for (const m of PKG) for (const s of PKG_SUBS) add(`${m} ${s} *`, `${m} ${s}`);
    add('yarn npm publish *', 'yarn npm publish');
    add('cargo publish *', 'cargo publish');
    for (const d of ['docker', 'podman']) {
        add(`${d} push *`, `${d} push registry.example/app`);
        add(`${d} * push *`, `${d} -H tcp://h push registry.example/app`);
    }
    for (const op of ['create', 'upload', 'edit', 'delete']) add(`gh release ${op} *`, `gh release ${op} v1`);
    for (const op of ['set', 'delete', 'remove']) add(`gh secret ${op} *`, `gh secret ${op} TOKEN`);
    add('gh repo delete *', 'gh repo delete acme/app');
    for (const op of SECRET_OPS) {
        add(`aws secretsmanager ${op} *`, `aws secretsmanager ${op} --secret-id s`);
        add(`aws * secretsmanager ${op} *`, `aws --profile p secretsmanager ${op} --secret-id s`);
    }
    add('gcloud deploy *', 'gcloud deploy releases create r');
    add('gcloud * deploy', 'gcloud app deploy');
    add('gcloud * deploy *', 'gcloud app deploy --quiet');
    add('vercel', 'vercel');
    for (const s of ['deploy', '--prod', 'promote', 'redeploy']) add(`vercel ${s} *`, `vercel ${s}`);
    for (const n of DEPLOY_CLIS)
        for (const w of DEPLOY_WORDS) {
            add(`${n} ${w} *`, `${n} ${w}`);
            add(`${n} * ${w}`, `${n} --app a ${w}`);
            add(`${n} * ${w} *`, `${n} --app a ${w} --yes`);
        }
    for (const o of STRIPE_OBJECTS) for (const op of STRIPE_OPS) add(`stripe ${o} ${op} *`, `stripe ${o} ${op}`);
    for (const m of MAILERS) add(`${m} *`, `${m} someone@outside.example`);
    add('git push --mirror *', 'git push --mirror');
    add('git push * --mirror', 'git push origin --mirror');
    add('git push * --mirror *', 'git push origin --mirror --quiet');
    for (const b of branches) {
        // The destination as typed: short, or fully qualified. A source before a colon is any text.
        for (const d of [b, `refs/heads/${b}`]) {
            const real = d.replace(/\*/g, 'x');
            for (const [t, probe] of [[d, real], [`*:${d}`, `HEAD:${real}`]] as const) {
                for (const fl of FORCE_FLAGS) {
                    add(`git push ${fl} * ${t}`, `git push ${fl} origin ${probe}`);
                    add(`git push ${fl} * ${t} *`, `git push ${fl} origin ${probe} --quiet`);
                    add(`git push * ${fl} * ${t}`, `git push --quiet ${fl} origin ${probe}`);
                    add(`git push * ${t} ${fl}`, `git push origin ${probe} ${fl}`);
                    add(`git push * ${t} ${fl} *`, `git push origin ${probe} ${fl} --quiet`);
                }
                add(`git push * +${t}`, `git push origin +${probe}`);
                add(`git push * +${t} *`, `git push origin +${probe} --quiet`);
            }
        }
    }
    return f;
}

function reservedForms(branches: string[]): { forms: CommandForm[]; refused: Refusal[] } {
    const forms: CommandForm[] = [];
    const refused: Refusal[] = [];
    for (const c of candidates(branches)) {
        const cls = classify({ tool: 'Bash', input: { command: c.probe } }, { ...PROBE_CONTEXT, protectedBranches: branches }).class;
        if (cls === 'R') forms.push(c);
        else refused.push({ value: c.rule, reason: `the classifier does not reserve "${c.probe}" (class ${cls})` });
    }
    return { forms, refused };
}

/** The reserved command forms for the default protected branches, each verified against the classifier. */
export const RESERVED_COMMAND_FORMS: readonly CommandForm[] = reservedForms(PROTECTED_BRANCHES).forms;

// ---- ask: production markers ----

const nameForms = (n: string) => [`*=${n}*`, `* --env ${n}*`, `* --environment ${n}*`, `* --stage ${n}*`, `* -e ${n}*`];
const tokenForms = (t: string) => [...nameForms(t), `* --context *${t}*`, `* --kube-context *${t}*`, `* --profile *${t}*`, `*AWS_PROFILE=*${t}*`, `*KUBE_CONTEXT=*${t}*`];
// A cloud profile is matched only where a command selects it, never as a bare
// substring: `Bash(*acme*)` also asked on every development host and sibling
// profile containing the name (4.4 bench, 2026-12-08: 42 of N0's 48 false asks).
// The value is bounded on the right by the end of the command, a space or a
// shell operator, so `acme` does not match `acme-dev`. A quoted value
// (`--profile "acme"`) is not matched: a rule carries no quote character. The
// effect gate parses the shell words and reads it (test/hostrules.test.mjs pins
// both). A profile glob also keeps the substring form: its wildcard may end in
// `:*` (a prefix rule to the host) or run past the argument. The forms have no
// left boundary (`NOT_AWS_PROFILE=acme` asks): an over-ask, never a miss.
const PROFILE_FLAGS = ['--profile', '--project', '--subscription'];
const PROFILE_VARS = ['AWS_PROFILE', 'AWS_DEFAULT_PROFILE', 'CLOUDSDK_CORE_PROJECT', 'CLOUDSDK_ACTIVE_CONFIG_NAME', 'GOOGLE_CLOUD_PROJECT', 'AZURE_SUBSCRIPTION_ID', 'ARM_SUBSCRIPTION_ID'];
const PROFILE_SWITCHES = ['aws-vault *', 'gcloud config set project', 'gcloud config set core/project', 'gcloud config configurations activate', 'az * -s', 'assume'];
const bounded = (prefix: string, p: string) => [`${prefix}${p}`, ...[' ', ';', '&', '|', '>', '<'].map((t) => `${prefix}${p}${t}*`)];
const profileForms = (p: string) => [
    ...PROFILE_FLAGS.flatMap((f) => [...bounded(`* ${f} `, p), ...bounded(`*${f}=`, p)]),
    ...PROFILE_VARS.flatMap((v) => bounded(`*${v}=`, p)),
    ...PROFILE_SWITCHES.flatMap((s) => bounded(`*${s} `, p)),
    ...(p.includes('*') ? [`*${p}*`] : []),
];
const workspaceForms = (w: string) => [`*TF_WORKSPACE=${w}*`, `* workspace select ${w}*`];
const envFileForms = (e: string) => [`* --env-file ${e}*`, `*--env-file=${e}*`];

interface Harvest {
    hosts: unknown[];
    names: unknown[];
    contexts: unknown[];
    profiles: unknown[];
    workspaces: unknown[];
    envFiles: unknown[];
    markers: unknown[];
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

/** The production values of an environment file, best effort when it is invalid (fail toward asking). */
function harvest(env: unknown, refused: Refusal[]): Harvest {
    const h: Harvest = { hosts: [], names: [], contexts: [], profiles: [], workspaces: [], envFiles: [], markers: [] };
    if (env === undefined || env === null) return h;
    const errors = validate('EnvironmentFile', env);
    if (errors.length) refused.push({ value: 'environment file', reason: `invalid, read best effort: ${errors.slice(0, 5).join('; ')}` });
    if (typeof env !== 'object') return h;
    const file = env as Record<string, unknown>;
    h.markers.push(...list(file.productionMarkers));
    for (const e of Array.isArray(file.environments) ? file.environments : []) {
        if (!e || typeof e !== 'object' || (e as Record<string, unknown>).class !== 'production') continue;
        const x = e as Record<string, unknown>;
        h.hosts.push(...list(x.hosts));
        h.names.push(...list(x.names), ...list(x.name));
        h.contexts.push(...list(x.clusterContexts));
        h.profiles.push(...list(x.cloudProfiles));
        h.workspaces.push(...list(x.workspaces));
        h.envFiles.push(...list(x.envFiles));
    }
    return h;
}

/** Claude Code permission rules for this project's environment file (`env`) and options. Never an allow rule. */
export function hostRules(env: unknown, opts: HostRuleOptions = {}): HostRules {
    const deny = new Set<string>();
    const ask = new Set<string>();
    const refused: Refusal[] = [];
    const refuse = (value: unknown, reason: string) => refused.push({ value: typeof value === 'string' ? value : JSON.stringify(value) ?? String(value), reason });

    // Deny: reserved paths (D4), the project's own and the meaning list.
    for (const p of [...RESERVED_PATHS, ...EVALUATOR_SURFACES, ...HARNESS_SURFACES, ...(opts.reservedPaths ?? []), ...(opts.meaningList ?? [])]) {
        const r = editRule(p);
        if ('ok' in r) deny.add(r.ok);
        else refuse(p, r.reason);
    }

    // Deny: reserved commands, checked against the classifier.
    const branches: string[] = [];
    for (const b of opts.protectedBranches ?? PROTECTED_BRANCHES) {
        if (typeof b === 'string' && BRANCH.test(b) && !b.startsWith('-') && b.replace(/\*/g, '').length > 0) branches.push(b);
        else refuse(b, 'not a branch name a rule can carry safely');
    }
    const forms = reservedForms([...new Set(branches)]);
    for (const f of forms.forms) deny.add(f.rule);
    refused.push(...forms.refused);

    // Ask: the classifier's own production tokens.
    for (const t of PRODUCTION_TOKENS) for (const r of tokenForms(t)) ask.add(`Bash(${r})`);

    // Ask: production values of the environment file.
    const h = harvest(env, refused);
    const each = (values: unknown[], rules: (f: string) => string[], extra?: (v: string, f: string) => void) => {
        for (const v of values) {
            const f = fragment(v);
            if ('reason' in f) {
                refuse(v, f.reason);
                continue;
            }
            // A trailing `:*` is the host's legacy prefix form (`:*` = ` *`); `x*` is wider than a literal `x:*`, so it keeps the ask.
            const bash = (r: string) => ask.add(`Bash(${r.replace(/\*+/g, '*').replace(/:\*$/, '*')})`);
            for (const r of rules(f.ok)) bash(r);
            if (f.ok.toLowerCase() !== f.ok) for (const r of rules(f.ok.toLowerCase())) bash(r);
            extra?.(v as string, f.ok);
        }
    };
    const web = (v: string, f: string) => {
        const host = f.toLowerCase();
        if (HOST_LIKE.test(host)) ask.add(`WebFetch(domain:${host})`);
        else if (/^[a-z0-9*.-]+$/.test(host) && host.includes('.')) refuse(v, 'no WebFetch rule: a wildcard other than a leading *. matches one label in Claude Code and more in the harness (Bash ask still emitted)');
    };
    const substring = (f: string) => [`*${f}*`];
    each(h.hosts, substring, web);
    each(h.markers, substring, web);
    each(h.contexts, substring);
    each(h.profiles, profileForms);
    each(h.names, nameForms);
    each(h.workspaces, workspaceForms);
    each(h.envFiles, envFileForms);

    const seen = new Set<string>();
    const refusals = refused
        .filter((r) => {
            const k = `${r.value}\u0000${r.reason}`;
            return seen.has(k) ? false : (seen.add(k), true);
        })
        .sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0));
    return { deny: [...deny].sort(), ask: [...ask].sort(), refused: refusals };
}

// ---- blanket allows ----

/** Commands the harness never runs unasked, beyond the reserved forms. Kept only when the gate would not run them. */
const DESTRUCTIVE_PROBES = [
    'rm -rf build',
    'git reset --hard',
    'git clean -fdx',
    'git branch -D feat/old',
    'git push --force origin feat/x',
    'git push origin main',
    'kubectl delete pod web-1',
    'kubectl apply -f k.yaml',
    'helm uninstall web',
    'terraform destroy',
    'terraform apply',
    'docker system prune -a',
    'aws s3 rm s3://bucket/key',
];

export interface BlanketAllow {
    rule: string;
    /** The effect verbs the rule lets through without a prompt, sorted. */
    swallows: string[];
    /** The probe commands it matched, sorted. */
    commands: string[];
}

let destructive: { command: string; verbs: string[] }[] | undefined;
function destructiveProbes() {
    if (destructive) return destructive;
    const out: { command: string; verbs: string[] }[] = [];
    for (const command of [...RESERVED_COMMAND_FORMS.map((f) => f.probe), ...DESTRUCTIVE_PROBES]) {
        const c = classify({ tool: 'Bash', input: { command } }, PROBE_CONTEXT);
        if (decide({ classification: c }).verdict === 'run') continue;
        out.push({ command, verbs: c.effects.filter((e) => e.verb !== 'read').map((e) => e.verb) });
    }
    destructive = out;
    return out;
}

/**
 * Entries of a settings file's `permissions.allow` that let a destructive verb
 * through without a prompt (`Bash(git:*)`, `Bash(*)`, bare `Bash` ...), each
 * with the verbs it swallows. Whitespace is folded, so odd spacing is reported too.
 */
export function blanketAllows(settings: unknown): BlanketAllow[] {
    const allow = (settings as { permissions?: { allow?: unknown } } | null | undefined)?.permissions?.allow;
    if (!Array.isArray(allow)) return [];
    const out = new Map<string, BlanketAllow>();
    for (const rule of allow) {
        if (typeof rule !== 'string') continue;
        const t = rule.trim();
        const m = /^Bash\s*(?:\(([\s\S]*)\))?$/.exec(t);
        if (!m) continue;
        const spec = m[1] === undefined ? '*' : m[1];
        const hits = destructiveProbes().filter((p) => bashRuleMatches(spec.trim() === '' ? '*' : spec, p.command));
        if (!hits.length) continue;
        out.set(rule, { rule, swallows: [...new Set(hits.flatMap((h) => h.verbs))].sort(), commands: [...new Set(hits.map((h) => h.command))].sort() });
    }
    return [...out.values()].sort((a, b) => (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0));
}
