// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// POSIX path arithmetic without node:path, so the package stays pure and runs
// in any host. Paths an action names are resolved against its working folder.

export function normalize(p: string): string {
    const abs = p.startsWith('/');
    const out: string[] = [];
    for (const part of p.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') {
            if (out.length && out[out.length - 1] !== '..') out.pop();
            else if (!abs) out.push('..');
            continue;
        }
        out.push(part);
    }
    const joined = out.join('/');
    return abs ? `/${joined}` : joined || '.';
}

/** `p` resolved against `cwd`; a path starting with `~` stays home-relative (outside any project). */
export function resolve(cwd: string, p: string): string {
    if (p === '~' || p.startsWith('~/')) return p;
    return normalize(p.startsWith('/') ? p : `${cwd}/${p}`);
}

export const inside = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

/** `p` relative to `dir`, or null when it is not inside. */
export function relative(p: string, dir: string): string | null {
    if (p === dir) return '';
    return inside(p, dir) ? p.slice(dir.length + (dir.endsWith('/') ? 0 : 1)) : null;
}

/** Glob match for `*` (one segment), `**` (any depth) and `?`. */
export function globMatch(pattern: string, p: string): boolean {
    let re = '';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (c === '*' && pattern[i + 1] === '*') {
            re += '.*';
            i++;
            if (pattern[i + 1] === '/') i++;
        } else if (c === '*') re += '[^/]*';
        else if (c === '?') re += '[^/]';
        else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${re}$`).test(p);
}
