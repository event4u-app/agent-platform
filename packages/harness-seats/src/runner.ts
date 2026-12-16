// Seat runners (step 4.3). A runner is a function: prompt in, raw output,
// error or timeout out. `commandRunner` runs a headless client by argv with no
// shell, an allowlisted environment, the prompt on stdin, a timeout and a
// capped output; stderr is discarded, it is tool output and never reaches a
// verdict. The only module here that may spawn.

import { spawn, spawnSync } from 'node:child_process';
import { arr, bool, num, obj, opt, record, type Schema, str } from '../../harness/src/schema.ts';

export interface SeatRequest {
    /** The pinned text plus the packet (renderSeatPrompt). */
    prompt: string;
    seat: { id: string; vendor: string };
    /** A fresh id for this one call. */
    instance: string;
}

export type SeatRaw = { kind: 'output'; stdout: string } | { kind: 'error'; reason: string } | { kind: 'timeout'; reason: string };

/** Injectable: tests and hosts with their own prompt hook supply one. */
export type SeatRunner = (req: SeatRequest) => Promise<SeatRaw>;

export interface SeatCommand {
    id: string;
    vendor: string;
    /** argv[0] is the program; no shell parses any of it. */
    argv: string[];
    /** Names copied from the parent environment when set there; nothing else is inherited. */
    inheritEnv: string[];
    /** Fixed values (a config dir of its own). */
    setEnv?: Record<string, string>;
    timeoutMs: number;
    enabled: boolean;
    /** True only once the spike for this argv is recorded (0.2 a/b). */
    verified: boolean;
    /** The CLI version the spike verified this argv with (`--version` output). */
    verifiedWith?: string;
    note?: string;
}

export const SEAT_OUTPUT_MAX_BYTES = 16 * 1024;
export const SEAT_TIMEOUT_MAX_MS = 600_000;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const argv: Schema = (v, at) =>
    Array.isArray(v) && typeof v[0] === 'string' && v[0].length > 0 && v.every((a) => typeof a === 'string' && !a.includes('\u0000')) ? [] : [`${at}: argv needs a program and plain arguments`];
const envNames: Schema = (v, at) => (Array.isArray(v) && v.every((n) => typeof n === 'string' && ENV_NAME.test(n)) ? [] : [`${at}: inheritEnv holds variable names only`]);
const timeout: Schema = (v, at) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= SEAT_TIMEOUT_MAX_MS ? [] : [`${at}: timeoutMs must be 1 to ${SEAT_TIMEOUT_MAX_MS}`]);
const setEnv: Schema = (v, at) => [
    ...record(v, at),
    ...Object.entries((v ?? {}) as Record<string, unknown>).flatMap(([k, x]) => (ENV_NAME.test(k) && typeof x === 'string' && !x.includes('\u0000') ? [] : [`${at}.${k}: a variable name and a string`])),
];

const SeatCommandSchema: Schema = obj({
    id: str({ min: 1 }),
    vendor: str({ min: 1 }),
    argv,
    inheritEnv: envNames,
    setEnv: opt(setEnv),
    timeoutMs: timeout,
    enabled: bool,
    verified: bool,
    verifiedWith: opt(str({ min: 1 })),
    note: opt(str()),
});

export const validateSeatCommand = (c: unknown): string[] => SeatCommandSchema(c, 'seat');

/**
 * The headless clients, as configuration, as spike 0.2 (a) and (b) measured them on
 * 2026-12-16 (evidence `agents/evidence/harness-spikes/`, local): with these argv the
 * seat saw no tool, no MCP server, no hook and no user setting, made model calls only,
 * and answered the bare verdict object. Off by default: a person enables a seat. The
 * seat's config dir (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`) is an existing account's, set
 * in `setEnv` where it is enabled: an empty dir of its own is not logged in (spike a).
 */
export const SEAT_COMMANDS: Readonly<Record<string, SeatCommand>> = Object.freeze({
    claude: Object.freeze({
        id: 'claude-headless',
        vendor: 'anthropic',
        argv: ['claude', '-p', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence', '--output-format', 'text'],
        // USER: the macOS keychain login needs it. Not HOME: with HOME and without the parent agent's
        // own markers the CLI reported "Not logged in" (spike a; cause not established).
        inheritEnv: ['PATH', 'SystemRoot', 'LANG', 'USER'],
        timeoutMs: 120_000,
        enabled: false,
        verified: true,
        verifiedWith: '2.1.332 (Claude Code)',
        note: 'spike 0.2(a) 2026-12-16: tools [], mcp_servers [], no hook events, no tool calls, bare verdict JSON; --bare is unusable (it never reads the subscription login)',
    }),
    codex: Object.freeze({
        id: 'codex-headless',
        vendor: 'openai',
        argv: [
            'codex', 'exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules',
            ...['shell_tool', 'unified_exec', 'apps', 'plugins', 'browser_use', 'browser_use_external', 'in_app_browser', 'image_generation', 'view_image', 'hooks', 'sleep_tool', 'tool_suggest', 'skill_search', 'skill_mcp_dependency_install', 'remote_plugin'].flatMap((f) => ['--disable', f]),
            '-c', 'web_search="disabled"', '-',
        ],
        inheritEnv: ['PATH', 'SystemRoot', 'LANG', 'USER'],
        timeoutMs: 120_000,
        enabled: false,
        verified: true,
        verifiedWith: 'codex-cli 0.172.0',
        note: 'spike 0.2(b) 2026-12-16: with only --sandbox read-only the model ran a command and read a planted file; with every tool feature disabled it made no tool call and answered the bare verdict JSON',
    }),
});

const WINDOWS = process.platform === 'win32';

/**
 * Kill the seat and, on POSIX, its whole process group. On Windows only the
 * seat itself: killing its tree would mean starting taskkill, a second program
 * found on PATH, so a descendant may outlive it there; the answer still settles.
 */
function killTree(child: ReturnType<typeof spawn>): void {
    if (!WINDOWS && child.pid !== undefined) {
        try {
            process.kill(-child.pid, 'SIGKILL');
            return;
        } catch {
            // The group is gone already; fall through to the seat itself.
        }
    }
    try {
        child.kill('SIGKILL');
    } catch {
        // Already exited.
    }
}

/** `<program> --version`, first line, with the seat's own environment; null when it cannot be read. */
function readInstalledVersion(program: string, env: Record<string, string>): string | null {
    const r = spawnSync(program, ['--version'], { shell: false, env, encoding: 'utf8', timeout: 15_000, windowsHide: true });
    return r.status === 0 && typeof r.stdout === 'string' ? r.stdout : null;
}

/**
 * A runner for one command. Refuses a disabled or unverified configuration outright,
 * and one whose `verifiedWith` is not the installed CLI's version: a newer CLI may
 * read the same flags differently, so its spike has to be run again first.
 */
export function commandRunner(
    config: SeatCommand,
    opts: { sourceEnv?: Record<string, string | undefined>; installedVersion?: (program: string, env: Record<string, string>) => string | null } = {},
): SeatRunner {
    const errors = validateSeatCommand(config);
    if (errors.length) throw new Error(`seat command ${config?.id}: ${errors.join('; ')}`);
    if (!config.enabled) throw new Error(`seat command ${config.id} is disabled; enable it in its configuration once it is verified`);
    if (!config.verified) throw new Error(`seat command ${config.id} is unverified; record its spike (0.2 a/b) and mark it verified first`);
    const source = opts.sourceEnv ?? process.env;
    const env: Record<string, string> = {};
    for (const name of config.inheritEnv) {
        const v = source[name];
        if (v !== undefined) env[name] = v;
    }
    Object.assign(env, config.setEnv ?? {});
    const [program, ...args] = config.argv;
    if (config.verifiedWith !== undefined) {
        const installed = (opts.installedVersion ?? readInstalledVersion)(program, env)?.split(/\r?\n/)[0]?.trim() || null;
        if (installed === null) throw new Error(`seat command ${config.id} was verified with ${config.verifiedWith}; the installed version could not be read`);
        if (installed !== config.verifiedWith) throw new Error(`seat command ${config.id} was verified with ${config.verifiedWith}, installed is ${installed}; run its spike (0.2 a/b) again first`);
    }

    return (req) =>
        new Promise<SeatRaw>((resolve) => {
            let settled = false;
            let timedOut = false;
            let overflow = false;
            const chunks: Buffer[] = [];
            let size = 0;
            const done = (r: SeatRaw) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(r);
            };
            let child: ReturnType<typeof spawn>;
            try {
                // POSIX: the seat leads its own process group, so a timeout kills what it started too.
                child = spawn(program, args, { shell: false, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, detached: !WINDOWS });
            } catch (e) {
                resolve({ kind: 'error', reason: `could not start: ${(e as Error).message}` });
                return;
            }
            // Settle first, then kill and let go of the pipes: a descendant that holds stdout
            // open must not keep the answer pending ('close' would wait for it).
            const stop = (r: SeatRaw) => {
                done(r);
                killTree(child);
                child.stdout?.destroy();
                child.stdin?.destroy();
            };
            const timer = setTimeout(() => {
                timedOut = true;
                stop({ kind: 'timeout', reason: `no answer in ${config.timeoutMs} ms` });
            }, config.timeoutMs);
            child.on('error', (e) => done({ kind: 'error', reason: `could not start: ${(e as NodeJS.ErrnoException).code ?? e.message}` }));
            child.stdout!.on('data', (d: Buffer) => {
                size += d.length;
                if (size > SEAT_OUTPUT_MAX_BYTES) {
                    overflow = true;
                    stop({ kind: 'error', reason: `output over ${SEAT_OUTPUT_MAX_BYTES} bytes` });
                    return;
                }
                chunks.push(d);
            });
            child.on('close', (code, signal) => {
                if (timedOut || overflow) return;
                if (code !== 0) return done({ kind: 'error', reason: signal ? `killed by ${signal}` : `exit code ${code}` });
                done({ kind: 'output', stdout: Buffer.concat(chunks).toString('utf8') });
            });
            child.stdin!.on('error', () => {});
            child.stdin!.end(req.prompt, 'utf8');
        });
}
