// scripts/check-secrets.mjs: @event4u/secret-guard over tracked files. The fake
// key is built at runtime, so this file itself carries no secret-shaped string.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { isExcluded } from '../scripts/check-secrets.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts', 'check-secrets.mjs');
const FAKE_KEY = 'AKIA' + 'Q7W2R9T4Y6U8I3O5';

function run(args) {
    const res = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf-8' });
    return { code: res.status, out: res.stdout + res.stderr };
}

function withDir(files, fn, { git = false } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'check-secrets-'));
    try {
        for (const [rel, content] of Object.entries(files)) {
            mkdirSync(dirname(join(dir, rel)), { recursive: true });
            writeFileSync(join(dir, rel), content);
        }
        if (git) {
            spawnSync('git', ['init', '-q'], { cwd: dir });
            spawnSync('git', ['add', '-A'], { cwd: dir });
        }
        fn(dir);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test('a fake key in a temp file fails, and the log never shows it', () => {
    withDir({ 'leak.ts': `const aws = "${FAKE_KEY}";\n` }, (dir) => {
        const r = run(['--root', dir, join(dir, 'leak.ts')]);
        assert.equal(r.code, 1, r.out);
        assert.match(r.out, /leak\.ts:1 {2}aws-access-key/);
        assert.ok(!r.out.includes(FAKE_KEY));
    });
});

test('a clean file passes', () => {
    withDir({ 'clean.ts': 'export const answer = 42;\n' }, (dir) => {
        const r = run(['--root', dir, join(dir, 'clean.ts')]);
        assert.equal(r.code, 0, r.out);
    });
});

test('tracked-tree mode applies the default excludes and both allow forms', () => {
    withDir(
        {
            'src/ok.ts': 'export const x = 1;\n',
            'tests/fixture.ts': `const k = "${FAKE_KEY}";\n`,
            'apps/agent-config/src/a.ts': `const k = "${FAKE_KEY}";\n`,
            'src/marked.ts': `const k = "${FAKE_KEY}"; // secret-allow: fixture\n`,
            'src/listed.ts': `const k = "${FAKE_KEY}";\n`,
            '.secret-allow': 'src/listed.ts:1  # fixture\n',
        },
        (dir) => {
            const r = run(['--root', dir]);
            assert.equal(r.code, 0, r.out);
        },
        { git: true },
    );
    withDir({ 'src/leak.ts': `const k = "${FAKE_KEY}";\n` }, (dir) => {
        assert.equal(run(['--root', dir]).code, 1);
    }, { git: true });
});

test('a reasoned next-line directive mutes its rule; an unused one fails', () => {
    withDir(
        { 'src/a.ts': `// secret-allow-next-line aws-access-key -- fixture key\nconst k = "${FAKE_KEY}";\n` },
        (dir) => assert.equal(run(['--root', dir]).code, 0),
        { git: true },
    );
    withDir(
        { 'src/a.ts': '// secret-allow-next-line aws-access-key -- stale\nconst k = 1;\n' },
        (dir) => {
            const r = run(['--root', dir]);
            assert.equal(r.code, 1, r.out);
            assert.match(r.out, /src\/a\.ts:1 {2}unused directive: aws-access-key/);
        },
        { git: true },
    );
});

test('a directive without a reason or with an unknown rule fails', () => {
    for (const d of ['// secret-allow-next-line aws-access-key', '// secret-allow-next-line aws-key -- typo']) {
        withDir({ 'src/a.ts': `${d}\nconst k = "${FAKE_KEY}";\n` }, (dir) => assert.equal(run(['--root', dir]).code, 1, d), { git: true });
    }
});

test('the bare secret-allow still mutes, and the output names it as deprecated', () => {
    withDir(
        { 'src/a.ts': `const k = "${FAKE_KEY}"; // secret-allow: fixture\n` },
        (dir) => {
            const r = run(['--root', dir]);
            assert.equal(r.code, 0, r.out);
            assert.match(r.out, /src\/a\.ts:1 {2}deprecated bare `secret-allow` mutes every rule on its line \(muted: aws-access-key\)/);
        },
        { git: true },
    );
});

test('secret-deny scans an excluded file and wins over a .secret-allow entry', () => {
    withDir(
        { 'tests/fixture.ts': `// secret-deny-file -- this fixture must hold no real key\nconst k = "${FAKE_KEY}";\n` },
        (dir) => {
            const r = run(['--root', dir]);
            assert.equal(r.code, 1, r.out);
            assert.match(r.out, /tests\/fixture\.ts:2 {2}aws-access-key/);
        },
        { git: true },
    );
    withDir(
        { 'src/a.ts': `const k = "${FAKE_KEY}"; // secret-deny-line\n`, '.secret-allow': 'src/a.ts\n' },
        (dir) => assert.equal(run(['--root', dir]).code, 1),
        { git: true },
    );
});

test('a key smuggled into a string with a directive still fails', () => {
    withDir(
        { 'src/a.ts': `const k = "${FAKE_KEY} // secret-allow-line aws-access-key -- x";\n` },
        (dir) => {
            const r = run(['--root', dir]);
            assert.equal(r.code, 1, r.out);
            assert.match(r.out, /src\/a\.ts:1 {2}aws-access-key/);
            assert.match(r.out, /inside a string literal/);
            assert.ok(!r.out.includes(FAKE_KEY));
        },
        { git: true },
    );
});

test('review 2026-12-09: a key written into a rule slot never reaches the log', () => {
    withDir(
        { 'src/a.ts': `// secret-allow-next-line ${FAKE_KEY} -- typo\nconst x = 1;\n` },
        (dir) => {
            const r = run(['--root', dir]);
            assert.equal(r.code, 1, r.out);
            assert.ok(!r.out.includes(FAKE_KEY), r.out);
        },
        { git: true },
    );
});

test('review 2026-12-09: deny restores a finding an .example path demoted', () => {
    withDir(
        { 'app.example': `// secret-deny-file -- the sample must hold no real key\nconst k = "${FAKE_KEY}";\n` },
        (dir) => assert.equal(run(['--root', dir]).code, 1),
        { git: true },
    );
});

test('review 2026-12-09: a .secret-allow entry written with backslashes matches', () => {
    withDir(
        { 'src/a.ts': `const k = "${FAKE_KEY}";\n`, '.secret-allow': 'src\\a.ts:1\n' },
        (dir) => assert.equal(run(['--root', dir]).code, 0),
        { git: true },
    );
});

test('excludes mirror agent-config and leave product sources in scope', () => {
    assert.ok(isExcluded('apps/agent-config/src/x.ts'));
    assert.ok(isExcluded('packages/secret-guard/test/guard.test.mjs'));
    assert.ok(isExcluded('pnpm-lock.yaml'));
    assert.ok(!isExcluded('apps/agent-nexus/gui/src-tauri/src/ac.rs'));
});

test('an unknown flag is a usage error', () => {
    assert.equal(run(['--nope']).code, 2);
});
