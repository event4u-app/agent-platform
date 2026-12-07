// scripts/check-sources.mjs: agent-config's deny list and attribution-shape
// detectors over a fixture git repository. Every source-shaped value is built
// at runtime, so this file itself carries no name, URL or deny token.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { tierPath } from '../scripts/check-sources.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts', 'check-sources.mjs');

const HOST = 'git' + 'hub.com';
const UNLISTED_OWNER = 'zz-unlisted' + '-vendor';
const DENY_TOKEN = 'zq' + 'fakesource';

function fixtureRepo(files) {
    const dir = mkdtempSync(join(tmpdir(), 'check-sources-'));
    for (const [rel, content] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), content);
    }
    spawnSync('git', ['init', '-q'], { cwd: dir });
    spawnSync('git', ['add', '-A'], { cwd: dir });
    return dir;
}

function denyFile(dir, deny) {
    const p = join(dir, '..', `${dir.split('/').pop()}-deny.json`);
    writeFileSync(p, JSON.stringify({ deny }));
    return p;
}

function run(dir, extra = [], deny = [`\\b${DENY_TOKEN}\\b`]) {
    const res = spawnSync(process.execPath, [SCRIPT, '--root', dir, '--denylist', denyFile(dir, deny), ...extra], {
        encoding: 'utf-8',
    });
    return { code: res.status, out: res.stdout + res.stderr };
}

function withRepo(files, fn) {
    const dir = fixtureRepo(files);
    try {
        fn(dir);
    } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(`${dir}-deny.json`, { force: true });
    }
}

test('a clean tree passes', () => {
    withRepo({ 'README.md': '# Fixture\n\nNothing external here.\n' }, (dir) => {
        const r = run(dir);
        assert.equal(r.code, 0, r.out);
        assert.match(r.out, /no external-source reference in 1 tracked file/);
    });
});

test('a Source header with an unlisted repository URL fails without a deny entry', () => {
    const header = `> **Source:** https://${HOST}/${UNLISTED_OWNER}/some-suite (owner, 2026-12-06)\n`;
    withRepo({ 'agents/roadmaps/road-to-x.md': `# Roadmap\n\n${header}` }, (dir) => {
        const r = run(dir);
        assert.equal(r.code, 1, r.out);
        assert.match(r.out, /agents\/roadmaps\/road-to-x\.md:3 {2}repo-slug/);
        assert.doesNotMatch(r.out, /deny #/);
        assert.doesNotMatch(r.out, new RegExp(UNLISTED_OWNER), 'the value stays out of the log');
        assert.match(run(dir, ['--show-values']).out, new RegExp(UNLISTED_OWNER));
    });
});

test('a deny-list token fails in content and in a path', () => {
    withRepo(
        {
            'docs/notes.md': `We looked at ${DENY_TOKEN} once.\n`,
            [`docs/${DENY_TOKEN}.md`]: 'clean body\n',
        },
        (dir) => {
            const r = run(dir);
            assert.equal(r.code, 1, r.out);
            assert.match(r.out, /docs\/notes\.md:1 {2}deny #0/);
            assert.match(r.out, /\.md \(path\) {2}deny #0/);
        },
    );
});

test('apps/agent-config is out of scope, binaries are skipped by NUL byte', () => {
    withRepo(
        {
            'README.md': 'clean\n',
            'apps/agent-config/docs/x.md': `${DENY_TOKEN}\n`,
            'assets/blob.bin': Buffer.concat([Buffer.from(`${DENY_TOKEN}\n`), Buffer.from([0, 1, 2])]),
        },
        (dir) => {
            const r = run(dir);
            assert.equal(r.code, 0, r.out);
            assert.match(r.out, /in 2 tracked file/);
        },
    );
});

test('a repository URL outside agents/ is warn tier; inside an app root agents/ it blocks', () => {
    const url = `https://${HOST}/${UNLISTED_OWNER}/tool`;
    withRepo({ 'docs/integrations.md': `See ${url}\n` }, (dir) => {
        const r = run(dir);
        assert.equal(r.code, 0, r.out);
        assert.match(r.out, /1 warn-tier attribution shape/);
        assert.match(run(dir, ['--show-warn']).out, /docs\/integrations\.md:1 {2}repo-slug/);
    });
    withRepo({ 'apps/agent-nexus/agents/roadmaps/road-to-y.md': `See ${url}\n` }, (dir) => {
        assert.equal(run(dir).code, 1);
    });
});

test('an ENC1 Source header passes', () => {
    withRepo({ 'agents/roadmaps/road-to-z.md': '> **Source:** ENC1:QUJDREVGR0g=\n' }, (dir) => {
        assert.equal(run(dir).code, 0);
    });
});

test('an empty deny list and an unknown flag are usage errors', () => {
    withRepo({ 'README.md': 'clean\n' }, (dir) => {
        assert.equal(run(dir, [], []).code, 2);
        assert.equal(run(dir, ['--nope']).code, 2);
    });
});

test('tierPath judges an app path relative to its own root', () => {
    assert.equal(tierPath('apps/agent-nexus/agents/roadmaps/a.md'), 'agents/roadmaps/a.md');
    assert.equal(tierPath('agents/roadmaps/a.md'), 'agents/roadmaps/a.md');
    assert.equal(tierPath('packages/x/src/a.ts'), 'packages/x/src/a.ts');
});
