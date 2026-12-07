#!/usr/bin/env node
// Root source gate: agent-config's source-confidentiality check over every
// tracked file of the platform outside apps/agent-config/ (AC's own gate covers
// that tree).
//
// Two detectors, both agent-config's own, never a copy:
// - the deny list: `apps/agent-config/src/scripts/external_sources_denylist.json`,
//   read as data the way AC's `_load_config` reads it (an empty list is a config
//   error);
// - the attribution shape: `shapeHits`, `shapePathHits` and `tierFor` imported
//   from `apps/agent-config/src/scripts/_lib/source_shape.ts` through `loadAc`
//   (scripts/ac-run.mjs), which allowlists it.
//
// Unlike AC's gate there is no skip list and no baseline: any deny hit and any
// block-tier shape fails. Tiers are judged per root, so `apps/<x>/agents/…` is
// block tier like `agents/…`. Warn-tier shapes are counted (listed with
// --show-warn) and do not fail.
// Findings name file, line and class; the matched value is printed only with
// --show-values, so a CI log never republishes a name.
//
// Usage: node scripts/check-sources.mjs [--root <dir>] [--denylist <file>] [--show-values] [--show-warn]
// Exit: 0 clean, 1 finding, 2 usage or config error.

import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAc } from './ac-run.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const AC_SCRIPTS = join(REPO, 'apps', 'agent-config', 'src', 'scripts');
const DEFAULT_DENYLIST = join(AC_SCRIPTS, 'external_sources_denylist.json');
const AC_PREFIX = 'apps/agent-config/';

// Python's str.splitlines() separators, as AC's `_splitlines` mirrors them.
const LINE_SPLIT = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;

export function loadDenyList(file) {
    const data = JSON.parse(readFileSync(file, 'utf-8'));
    if (!Array.isArray(data.deny) || data.deny.length === 0) {
        throw new Error('config error: empty deny list');
    }
    return data.deny.map((raw, index) => ({ index, rx: new RegExp(raw, 'i') }));
}

export async function loadShape() {
    if (!process.features?.typescript) {
        throw new Error('this Node has no built-in type stripping (needs 22.18 or later)');
    }
    const mod = await loadAc("src/scripts/_lib/source_shape.ts");
    for (const name of ['shapeHits', 'shapePathHits', 'tierFor']) {
        if (typeof mod[name] !== 'function') {
            throw new Error(`agent-config's source_shape.ts no longer exports ${name}`);
        }
    }
    return mod;
}

// The path a tier is judged on: relative to its own root, so each app's
// agents/ and src/ count like the platform's.
export function tierPath(rel) {
    const m = /^apps\/[^/]+\/(.*)$/.exec(rel);
    return m ? m[1] : rel;
}

function trackedFiles(root) {
    const res = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf-8', maxBuffer: 256 * 1024 * 1024 });
    if (res.status !== 0) {
        throw new Error(`git ls-files failed in ${root}: ${res.stderr ?? ''}`);
    }
    return res.stdout.split('\0').filter((p) => p !== '');
}

export function scan({ root, deny, shape }) {
    const tracked = trackedFiles(root).filter((rel) => !rel.startsWith(AC_PREFIX));
    if (tracked.length === 0) {
        throw new Error(`no tracked files outside ${AC_PREFIX} in ${root}`);
    }
    const findings = [];
    const add = (file, line, kind, tier, value) => findings.push({ file, line, kind, tier, value });

    for (const rel of tracked) {
        const tp = tierPath(rel);
        for (const d of deny) {
            if (d.rx.test(rel)) add(rel, 0, `deny #${d.index}`, 'block', rel);
        }
        for (const h of shape.shapePathHits(rel)) {
            add(rel, 0, h.cls, shape.tierFor(tp, h.cls), h.value);
        }
        let buf;
        try {
            const abs = join(root, rel);
            if (!statSync(abs).isFile()) continue;
            buf = readFileSync(abs);
        } catch {
            continue; // deleted in the working tree, a submodule, a broken link
        }
        if (buf.includes(0)) continue;
        const lines = buf.toString('utf-8').split(LINE_SPLIT);
        for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i];
            for (const d of deny) {
                if (d.rx.test(line)) add(rel, i + 1, `deny #${d.index}`, 'block', line.trim().slice(0, 160));
            }
            for (const h of shape.shapeHits(line)) {
                add(rel, i + 1, h.cls, shape.tierFor(tp, h.cls), h.value);
            }
        }
    }
    return { scanned: tracked.length, findings };
}

function parseArgs(argv) {
    const args = { root: REPO, denylist: DEFAULT_DENYLIST, showValues: false, showWarn: false };
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (a === '--show-values') args.showValues = true;
        else if (a === '--show-warn') args.showWarn = true;
        else if ((a === '--root' || a === '--denylist') && argv[i + 1] !== undefined) {
            args[a.slice(2)] = resolve(argv[i + 1]);
            i += 1;
        } else throw new Error(`unknown argument: ${a}`);
    }
    return args;
}

export async function main(argv) {
    let args;
    let deny;
    let shape;
    try {
        args = parseArgs(argv);
        deny = loadDenyList(args.denylist);
        shape = await loadShape();
    } catch (err) {
        process.stderr.write(`check-sources: ${err.message}\n`);
        return 2;
    }
    let result;
    try {
        result = scan({ root: args.root, deny, shape });
    } catch (err) {
        process.stderr.write(`check-sources: ${err.message}\n`);
        return 2;
    }
    const fmt = (f) =>
        `  ${f.file}${f.line ? `:${f.line}` : ' (path)'}  ${f.kind}${args.showValues ? `  ${f.value}` : ''}\n`;
    const block = result.findings.filter((f) => f.tier === 'block');
    const warn = result.findings.filter((f) => f.tier === 'warn');
    if (warn.length > 0) {
        process.stderr.write(
            `check-sources: ${warn.length} warn-tier attribution shape(s) outside agents/, not failing` +
                (args.showWarn ? ':\n' : ' (list them with --show-warn).\n'),
        );
        if (args.showWarn) for (const f of warn) process.stderr.write(fmt(f));
    }
    if (block.length > 0) {
        process.stderr.write(
            `check-sources: ${block.length} finding(s) in ${result.scanned} tracked file(s). ` +
                'Describe the source instead of naming it; a link that must stay becomes an ENC1 token ' +
                '(node scripts/link-crypto.mjs encrypt). Rerun with --show-values to see what matched.\n',
        );
        for (const f of block) process.stderr.write(fmt(f));
        return 1;
    }
    process.stdout.write(`check-sources: no external-source reference in ${result.scanned} tracked file(s).\n`);
    return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = await main(process.argv.slice(2));
}
