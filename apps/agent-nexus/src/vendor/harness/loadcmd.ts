// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// Load recognition in command lines (step 9.7, D19). A supported load runner,
// read with its size flags and its documented defaults, becomes a `Load`; a
// browser test run with many workers or repeats against a remote base URL is a
// load too; an unknown command with a remote URL and a visitor count is a load
// whose size is not known, and an unsized load is asked (gate, D19).
//
// Readings, each a choice made here:
// - Where a runner gives no duration but a request or iteration count, seconds
//   are the count divided by the visitors (one request per visitor and second):
//   slow on purpose, so the ceiling check errs towards "over".
// - estimatedRequests, where the line gives no count, assumes the same pace
//   (or the rate, where one is given). It is shown on the card; no ceiling
//   reads it.
// - `writes` is true only on evidence: a writing method or a body on the line,
//   or in a script or targets file the host passed as a fact. A script the
//   harness did not read leaves writes false; the owner sees that on the card.
// - A script-driven runner (k6, locust, artillery run, jmeter, vegeta with a
//   targets file) whose target is on no line and in no file passed resolves to
//   `unknown`: the size may be known, the landing place is not.
// - A browser test run against a local server is the project's test suite,
//   not a load; with a remote base URL and 2+ workers or repeats it is one.

import { resolveTarget } from './target.js';
import type { Load } from './types.js';

export const LOAD_RUNNERS = ['k6', 'artillery', 'locust', 'ab', 'wrk', 'hey', 'vegeta', 'autocannon', 'siege', 'jmeter', 'playwright'] as const;
export type LoadRunner = (typeof LOAD_RUNNERS)[number];

/** Facts the host read for this command: its environment prefix, project files by relative path, the text piped into it. */
export interface LoadFacts {
    env?: Record<string, string>;
    files?: Record<string, string>;
    stdin?: string;
}

export interface LoadRecognition {
    runner: LoadRunner | 'unknown';
    /** Absent: the line does not give the size; the gate asks (D19). */
    load?: Load;
    /** Hosts the load lands on, from the line, its environment or the files passed. */
    hosts: string[];
    /** The target is on no line and in no file passed: resolve to unknown. */
    remote: boolean;
    /** The run happens on a vendor's cloud (k6 cloud): something leaves the machine. */
    outward?: boolean;
    object: string;
    reason: string;
}

// ---- reading flags ----

/** Every value of the named flags: `--x=v`, `--x v`, `-x v` and, for one-letter flags, `-xv`. */
function values(words: string[], names: string[]): string[] {
    const out: string[] = [];
    for (let i = 0; i < words.length; i++) {
        const w = words[i];
        for (const n of names) {
            if (w === n && i + 1 < words.length) out.push(words[++i]);
            else if (w.startsWith(`${n}=`)) out.push(w.slice(n.length + 1));
            else if (/^-[A-Za-z]$/.test(n) && w.startsWith(n) && w.length > 2 && !w.startsWith('--')) out.push(w.slice(2));
            else continue;
            break;
        }
    }
    return out;
}
const value = (words: string[], names: string[]) => values(words, names).at(-1);
const has = (words: string[], names: string[]) => words.some((w) => names.includes(w));
const int = (s: string | undefined): number | undefined => (s !== undefined && /^\d+$/.test(s) ? Number(s) : undefined);

const UNITS: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3600 };
/** `30s`, `1m30s`, `500ms`, `2h`, siege's `1M`; a bare number in `unit`. Null when unreadable. */
export function seconds(s: string | undefined, unit: 's' | 'ms' = 's'): number | null {
    if (s === undefined || s === '') return null;
    if (/^\d+(\.\d+)?$/.test(s)) return Number(s) * (unit === 'ms' ? 0.001 : 1);
    const parts = [...s.toLowerCase().matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)];
    if (!parts.length || parts.map((p) => p[0]).join('') !== s.toLowerCase()) return null;
    return parts.reduce((t, p) => t + Number(p[1]) * UNITS[p[2]], 0);
}

const URL_RE = /[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s'"`]*@)?(\[[^\]]+\]|[^/:?#\s'"`]+)/gi;
const hostsIn = (text: string): string[] => [...new Set([...text.matchAll(URL_RE)].map((m) => m[1].toLowerCase()))];
const WRITE_RE = /\b(POST|PUT|PATCH|DELETE)\b|http\.(post|put|patch|del)\s*\(|client\.(post|put|patch|delete)\s*\(|method\s*[:=]\s*['"]?(post|put|patch|delete)/i;
const writesIn = (text: string) => WRITE_RE.test(text);

const file = (facts: LoadFacts, path: string | undefined) => (path === undefined ? undefined : facts.files?.[path.replace(/^\.\//, '')]);
const isLocal = (hosts: string[]) => hosts.length > 0 && hosts.every((h) => resolveTarget({ hosts: [h] }).class === 'local');

const WRAPPERS: Record<string, string[] | null> = { npx: null, bunx: null, pnpm: ['dlx', 'exec'], yarn: ['dlx', 'exec'], npm: ['exec', 'x'] };
function unwrap(words: string[]): string[] {
    const [cmd, sub] = words;
    const base = cmd?.split('/').pop() ?? '';
    if (!(base in WRAPPERS)) return words;
    const subs = WRAPPERS[base];
    if (subs && !subs.includes(sub)) return words;
    return words.slice(subs ? 2 : 1).filter((w, i, a) => !((w === '-y' || w === '--yes') && a.slice(0, i).every((x) => x.startsWith('-'))));
}

interface Size {
    visitors: number;
    seconds: number | null;
    requests?: number;
    rate?: number;
    model?: 'closed' | 'open';
    writes: boolean;
}

function build(runner: LoadRunner | 'unknown', words: string[], size: Size | null, hosts: string[], remote: boolean, why?: string, outward?: boolean): LoadRecognition {
    const object = words.join(' ');
    const r: LoadRecognition = { runner, hosts, remote: remote && hosts.length === 0, object, reason: '' };
    if (outward) r.outward = true;
    if (!size || size.seconds === null || !(size.seconds > 0) || !(size.visitors >= 1)) {
        r.reason = `load (${runner}): ${why ?? 'the size is not on the command line'}; asked (D19)`;
        return r;
    }
    const secs = Math.ceil(size.seconds);
    const load: Load = {
        visitors: size.visitors,
        model: size.model ?? 'closed',
        seconds: secs,
        estimatedRequests: Math.ceil(size.requests ?? (size.rate ? size.rate * secs : size.visitors * secs)),
        writes: size.writes,
    };
    if (size.rate) load.ratePerSecond = size.rate;
    r.load = load;
    r.reason = `load (${runner}): ${load.visitors} visitors (${load.model}${load.ratePerSecond ? `, ${load.ratePerSecond}/s` : ''}) for ${load.seconds} s, ~${load.estimatedRequests} requests${load.writes ? ', writing' : ''}`;
    return r;
}

// ---- runners ----

function k6(words: string[], facts: LoadFacts): LoadRecognition | null {
    const [, sub, ...args] = words;
    if (sub !== 'run' && sub !== 'cloud') return null;
    const script = args.find((a) => /\.(m?js|ts|tar)$/.test(a));
    const text = file(facts, script) ?? '';
    const envHosts = values(args, ['-e', '--env']).flatMap((kv) => hostsIn(kv.split('=').slice(1).join('=')));
    const hosts = [...new Set([...envHosts, ...hostsIn(text)])];
    const vus = int(value(args, ['-u', '--vus']));
    const stages = values(args, ['-s', '--stage'])
        .flatMap((s) => s.split(','))
        .map((s) => s.split(':'));
    const stageMax = stages.length ? Math.max(...stages.map((s) => int(s[1]) ?? 0)) : 0;
    const stageSecs = stages.length ? stages.reduce((t, s) => (t === null || seconds(s[0]) === null ? null : t + seconds(s[0])!), 0 as number | null) : null;
    const dur = seconds(value(args, ['-d', '--duration']));
    const iters = int(value(args, ['-i', '--iterations']));
    const rps = int(value(args, ['--rps']));
    const visitors = Math.max(vus ?? 1, stageMax);
    const writes = writesIn(text);
    let size: Size | null = null;
    if (stageSecs !== null) size = { visitors, seconds: stageSecs, writes };
    else if (dur !== null) size = { visitors, seconds: dur, writes };
    else if (iters !== undefined) size = { visitors, seconds: Math.ceil(iters / visitors), requests: iters, writes };
    if (size && rps) {
        size.rate = rps;
        size.requests = size.requests ?? rps * Math.ceil(size.seconds!);
    }
    return build('k6', words, size, hosts, true, 'the size is in the script, not on the command line', sub === 'cloud');
}

function artillery(words: string[], facts: LoadFacts): LoadRecognition | null {
    const [, sub, ...args] = words;
    if (sub === 'quick') {
        const url = args.find((a) => /^[a-z]+:\/\//i.test(a));
        if (!url) return null;
        const count = int(value(args, ['-c', '--count'])) ?? 10;
        const num = int(value(args, ['-n', '--num'])) ?? 10;
        const method = value(args, ['-m', '--method']);
        return build('artillery', words, { visitors: count, seconds: num, requests: count * num, writes: Boolean(method && method.toUpperCase() !== 'GET') }, hostsIn(url), false);
    }
    if (sub !== 'run' && sub !== 'run-fargate' && sub !== 'run-lambda') return null;
    const config = args.find((a) => /\.(ya?ml|json|js)$/.test(a));
    const target = value(args, ['-t', '--target']);
    const hosts = target ? hostsIn(target) : hostsIn(file(facts, config) ?? '');
    return build('artillery', words, null, hosts, true, 'the phases are in the config, not on the command line', sub !== 'run');
}

function locust(words: string[], facts: LoadFacts): LoadRecognition | null {
    const args = words.slice(1);
    if (has(args, ['-V', '--version', '-h', '--help'])) return null;
    const host = value(args, ['-H', '--host']);
    const text = file(facts, value(args, ['-f', '--locustfile'])) ?? '';
    const hosts = host ? hostsIn(host) : hostsIn(text);
    const users = int(value(args, ['-u', '--users'])) ?? 1;
    const time = seconds(value(args, ['-t', '--run-time']));
    if (!has(args, ['--headless']) || time === null) return build('locust', words, null, hosts, true, has(args, ['--headless']) ? 'no run time: it runs until stopped' : 'started from its web page: the size is chosen there');
    return build('locust', words, { visitors: users, seconds: time, writes: writesIn(text) }, hosts, true);
}

function ab(words: string[]): LoadRecognition | null {
    const args = words.slice(1);
    const url = args.filter((a) => /^[a-z]+:\/\//i.test(a)).at(-1);
    if (!url) return null;
    const c = int(value(args, ['-c'])) ?? 1;
    const t = seconds(value(args, ['-t']));
    const n = int(value(args, ['-n'])) ?? (t !== null ? 50000 : 1);
    const method = value(args, ['-m']);
    const writes = has(args, ['-p', '-u']) || args.some((a) => /^-[pu]./.test(a)) || Boolean(method && method.toUpperCase() !== 'GET' && method.toUpperCase() !== 'HEAD');
    return build('ab', words, { visitors: c, seconds: t ?? Math.ceil(n / c), requests: n, writes }, hostsIn(url), false);
}

function wrk(words: string[], facts: LoadFacts): LoadRecognition | null {
    const args = words.slice(1);
    const url = args.filter((a) => /^[a-z]+:\/\//i.test(a)).at(-1);
    if (!url) return null;
    const c = int(value(args, ['-c', '--connections'])) ?? 10;
    const d = seconds(value(args, ['-d', '--duration']) ?? '10s');
    const rate = int(value(args, ['-R', '--rate']));
    const text = file(facts, value(args, ['-s', '--script'])) ?? '';
    const size: Size = { visitors: c, seconds: d, writes: writesIn(text) };
    if (rate) Object.assign(size, { rate, model: 'open' });
    return build('wrk', words, size, hostsIn(url), false);
}

function hey(words: string[]): LoadRecognition | null {
    const args = words.slice(1);
    const url = args.filter((a) => /^[a-z]+:\/\//i.test(a)).at(-1);
    if (!url) return null;
    const c = int(value(args, ['-c'])) ?? 50;
    const z = seconds(value(args, ['-z']));
    const n = int(value(args, ['-n'])) ?? 200;
    const q = int(value(args, ['-q']));
    const method = (value(args, ['-m']) ?? 'GET').toUpperCase();
    const writes = (method !== 'GET' && method !== 'HEAD') || has(args, ['-d', '-D']);
    const size: Size = { visitors: c, seconds: z ?? Math.ceil(n / c), writes };
    if (z === null) size.requests = n;
    if (q) Object.assign(size, { rate: q * c, model: 'open' });
    return build('hey', words, size, hostsIn(url), false);
}

function vegeta(words: string[], facts: LoadFacts): LoadRecognition | null {
    const [, sub, ...args] = words;
    if (sub !== 'attack') return null;
    const targets = value(args, ['-targets', '--targets']);
    const text = (targets ? file(facts, targets) : facts.stdin) ?? '';
    const rateRaw = value(args, ['-rate', '--rate']) ?? '50/1s';
    const m = /^(\d+)(?:\/(\d*)(ms|s|m|h))?$/.exec(rateRaw);
    const rate = m ? Number(m[1]) / ((Number(m[2] || 1) * UNITS[m[3] ?? 's']) || 1) : undefined;
    // `-workers` is only vegeta's starting count; it adds workers without limit unless `-max-workers` caps them (CQ4).
    const workers = int(value(args, ['-max-workers', '--max-workers']));
    const d = seconds(value(args, ['-duration', '--duration']));
    const hosts = hostsIn(text);
    if (!d || !rate || workers === undefined) return build('vegeta', words, null, hosts, true, !d ? 'no duration: it attacks until stopped' : !rate ? 'an unbounded rate' : 'no -max-workers: nothing caps the requests in flight');
    return build('vegeta', words, { visitors: workers, seconds: d, rate, model: 'open', writes: writesIn(text) }, hosts, true);
}

function autocannon(words: string[]): LoadRecognition | null {
    const args = words.slice(1);
    const url = args.filter((a) => /^[a-z]+:\/\//i.test(a)).at(-1);
    if (!url) return null;
    const c = int(value(args, ['-c', '--connections'])) ?? 10;
    const amount = int(value(args, ['-a', '--amount']));
    const d = amount !== undefined ? Math.ceil(amount / c) : seconds(value(args, ['-d', '--duration']) ?? '10');
    const rate = int(value(args, ['-R', '--overallRate']));
    const method = (value(args, ['-m', '--method']) ?? 'GET').toUpperCase();
    const size: Size = { visitors: c, seconds: d, writes: (method !== 'GET' && method !== 'HEAD') || has(args, ['-b', '--body', '-i', '--input']) };
    if (amount !== undefined) size.requests = amount;
    if (rate) Object.assign(size, { rate, model: 'open' });
    return build('autocannon', words, size, hostsIn(url), false);
}

function siege(words: string[], facts: LoadFacts): LoadRecognition | null {
    const args = words.slice(1);
    if (has(args, ['-V', '--version', '-h', '--help'])) return null;
    const urlsFile = value(args, ['-f', '--file']);
    const url = args.find((a) => /^[a-z]+:\/\//i.test(a));
    const text = url ?? file(facts, urlsFile) ?? '';
    if (!url && !urlsFile) return null;
    const c = int(value(args, ['-c', '--concurrent'])) ?? 25;
    const t = seconds(value(args, ['-t', '--time'])?.toLowerCase());
    const r = int(value(args, ['-r', '--reps']));
    const writes = writesIn(text);
    const size: Size | null = t !== null ? { visitors: c, seconds: t, writes } : r !== undefined ? { visitors: c, seconds: r, requests: c * r, writes } : null;
    return build('siege', words, size, hostsIn(text), Boolean(urlsFile), 'no time and no repetitions: it runs until stopped');
}

function jmeter(words: string[]): LoadRecognition | null {
    const args = words.slice(1);
    if (!args.length || has(args, ['-v', '--version', '-h', '--help', '-?'])) return null;
    return build('jmeter', words, null, values(args, ['-J', '-G']).flatMap(hostsIn), true, 'the size is in the test plan, not on the command line');
}

function playwright(words: string[], facts: LoadFacts): LoadRecognition | null {
    const [, sub, ...args] = words;
    if (sub !== 'test') return null;
    const workersRaw = value(args, ['-j', '--workers']);
    const workers = int(workersRaw);
    const repeat = int(value(args, ['--repeat-each'])) ?? 1;
    if ((workers ?? 1) < 2 && repeat < 2 && !(workersRaw && workersRaw.endsWith('%'))) return null;
    const hosts = Object.values(facts.env ?? {}).flatMap(hostsIn);
    if (!hosts.length || isLocal(hosts)) return null;
    const gt = seconds(value(args, ['--global-timeout']), 'ms');
    if (workers === undefined) return build('playwright', words, null, hosts, false, 'workers as a share of the machine: the visitor count is not known');
    return build('playwright', words, gt === null ? null : { visitors: workers, seconds: gt, writes: false }, hosts, false, 'no global timeout: the run has no bound');
}

const RUNNERS: Record<LoadRunner, (w: string[], f: LoadFacts) => LoadRecognition | null> = { k6, artillery, locust, ab, wrk, hey, vegeta, autocannon, siege, jmeter, playwright };

/** The load one command carries, or null when it is not a load (or not a runner this file knows). */
export function recognizeLoad(words: string[], facts: LoadFacts = {}): LoadRecognition | null {
    const w = unwrap(words);
    const base = (w[0] ?? '').split('/').pop() ?? '';
    const runner = (LOAD_RUNNERS as readonly string[]).includes(base) ? (base as LoadRunner) : null;
    return runner ? RUNNERS[runner](w, facts) : null;
}

const VISITOR_FLAGS = ['-c', '-u', '--concurrency', '--connections', '--users', '--vus', '--clients', '--visitors', '--workers', '--threads'];

/** For a command the classifier does not know: a visitor count and a remote URL make it a load of unknown size (asked). */
export function unknownLoad(words: string[]): LoadRecognition | null {
    const args = words.slice(1);
    const count = VISITOR_FLAGS.map((f) => int(value(args, [f]))).find((n) => n !== undefined && n > 1);
    if (count === undefined) return null;
    const hosts = args.flatMap(hostsIn);
    if (!hosts.length || isLocal(hosts)) return null;
    return build('unknown', words, null, hosts, false, `an unknown command with ${count} visitors and a remote URL: the size is not known`);
}
