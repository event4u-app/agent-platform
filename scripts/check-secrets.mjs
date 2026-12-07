#!/usr/bin/env node
// Root secret gate: `@event4u/secret-guard`'s detector (agent-config's
// secret_detector, ported byte for byte) over every tracked file of the platform
// outside apps/agent-config/ (AC's own check_secret_leak covers that tree).
//
// Same contract as AC's `check_secret_leak --all`: a `high`-confidence finding
// fails; a line with a `secret-allow` marker is muted inside the detector; a
// root `.secret-allow` file may list `path` or `path:line`; a NUL byte in the
// first 8 KiB means binary; the default excludes below are AC's DEFAULT_EXCLUDE.
// Findings print file, line, rule and kind, never the matched value.
//
// Usage: node scripts/check-secrets.mjs [--root <dir>] [paths...]
//   no paths → every tracked file under --root (default: this repository);
//   paths    → exactly those files, without the default excludes.
// Exit: 0 clean, 1 high-confidence finding, 2 usage or environment error.

import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GUARD = join(REPO, 'packages', 'secret-guard', 'src', 'index.ts');
const AC_PREFIX = 'apps/agent-config/';

// agent-config's check_secret_leak DEFAULT_EXCLUDE: fixtures, tests and
// examples hold fake secrets on purpose; generated and vendored trees are not
// source.
export const DEFAULT_EXCLUDE = [
    /(^|\/)node_modules(\/|$)/,
    /(^|\/)dist(\/|$)/,
    /(^|\/)dist-[^/]+(\/|$)/,
    /(^|\/)\.git(\/|$)/,
    /(^|\/)\.claude(\/|$)/,
    /(^|\/)fixtures(\/|$)/,
    /(^|\/)tests(\/|$)/,
    /(^|\/)[^/]+\.review-input(\/|$)/,
    /(^|\/)__[a-z_]+__(\/|$)/,
    /\.test\.[a-z]+$/,
    /\.spec\.[a-z]+$/,
    /\.example$/,
    /\.sample$/,
    /(^|\/)\.env\.example$/,
    /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|composer\.lock)$/,
    /\.min\.[a-z]+$/,
];

export function isExcluded(rel) {
    return rel.startsWith(AC_PREFIX) || DEFAULT_EXCLUDE.some((rx) => rx.test(rel));
}

export async function loadDetector() {
    if (!process.features?.typescript) {
        throw new Error('this Node has no built-in type stripping (needs 22.18 or later)');
    }
    const mod = await import(pathToFileURL(GUARD).href);
    if (typeof mod.scanText !== 'function') {
        throw new Error('@event4u/secret-guard no longer exports scanText');
    }
    return mod.scanText;
}

export function readAllowFile(root) {
    const p = join(root, '.secret-allow');
    if (!existsSync(p)) return [];
    const out = [];
    for (const raw of readFileSync(p, 'utf-8').split(/\r?\n/)) {
        const line = raw.replace(/#.*$/, '').trim();
        if (line === '') continue;
        const m = /^(.*?)(?::(\d+))?$/.exec(line);
        out.push({ file: m[1], line: m[2] ? Number.parseInt(m[2], 10) : null });
    }
    return out;
}

function isBinary(abs) {
    try {
        const fd = openSync(abs, 'r');
        const buf = Buffer.alloc(8192);
        const n = readSync(fd, buf, 0, 8192, 0);
        closeSync(fd);
        return buf.subarray(0, n).includes(0);
    } catch {
        return true;
    }
}

function trackedFiles(root) {
    const res = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf-8', maxBuffer: 256 * 1024 * 1024 });
    if (res.status !== 0) {
        throw new Error(`git ls-files failed in ${root}: ${res.stderr ?? ''}`);
    }
    return res.stdout.split('\0').filter((p) => p !== '');
}

export function scan({ root, scanText, explicit = [] }) {
    const files = explicit.length > 0
        ? explicit.map((p) => (isAbsolute(p) ? p : resolve(p)))
        : trackedFiles(root).filter((rel) => !isExcluded(rel));
    if (files.length === 0) {
        throw new Error(`nothing to scan in ${root}`);
    }
    const allow = readAllowFile(root);
    const hits = [];
    let scanned = 0;
    for (const f of files) {
        const abs = isAbsolute(f) ? f : join(root, f);
        const rel = isAbsolute(f) ? relative(root, f) : f;
        if (!existsSync(abs) || !statSync(abs).isFile() || isBinary(abs)) continue;
        let text;
        try {
            text = readFileSync(abs, 'utf-8');
        } catch {
            continue;
        }
        scanned += 1;
        for (const finding of scanText(text, { path: rel })) {
            if (finding.confidence !== 'high') continue;
            if (allow.some((a) => a.file === rel && (a.line === null || a.line === finding.line))) continue;
            hits.push({ file: rel, line: finding.line, rule: finding.rule, kind: finding.kind });
        }
    }
    return { scanned, hits };
}

function parseArgs(argv) {
    const args = { root: REPO, paths: [] };
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (a === '--root' && argv[i + 1] !== undefined) {
            args.root = resolve(argv[i + 1]);
            i += 1;
        } else if (a.startsWith('--')) throw new Error(`unknown argument: ${a}`);
        else args.paths.push(a);
    }
    return args;
}

export async function main(argv) {
    let result;
    try {
        const args = parseArgs(argv);
        const scanText = await loadDetector();
        result = scan({ root: args.root, scanText, explicit: args.paths });
    } catch (err) {
        process.stderr.write(`check-secrets: ${err.message}\n`);
        return 2;
    }
    if (result.hits.length > 0) {
        process.stderr.write(
            `check-secrets: ${result.hits.length} high-confidence secret finding(s) in ${result.scanned} file(s). ` +
                'Move a real secret out of the file and rotate it; a confirmed false positive gets a reasoned ' +
                '`secret-allow` marker on its line.\n',
        );
        for (const h of result.hits) process.stderr.write(`  ${h.file}:${h.line}  ${h.rule} (${h.kind})\n`);
        return 1;
    }
    process.stdout.write(`check-secrets: no high-confidence secret in ${result.scanned} file(s).\n`);
    return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = await main(process.argv.slice(2));
}
