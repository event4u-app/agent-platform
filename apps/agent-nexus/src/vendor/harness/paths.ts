// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// Path arithmetic without node:path, so the package stays pure and runs in any
// host. Paths an action names are resolved against its working folder.
//
// Windows paths are read too: a backslash is a separator, a drive (`C:\x`,
// `C:/x`, and the drive-relative `C:x`, read as `C:/x`) or a UNC share
// (`\\server\share`) is absolute, and the drive letter is upper-cased. A
// POSIX file name holding a backslash is read the same way: stricter, never
// looser (it can only move the path, never hide it inside the project).

const DRIVE = /^[A-Za-z]:/;

/** The root of an absolute path (`/`, `C:/`, `//`), or '' for a relative one; separators already `/`. */
function rootOf(p: string): string {
    if (/^\/\/[^/]/.test(p)) return '//';
    if (DRIVE.test(p)) return `${p[0].toUpperCase()}:/`;
    return p.startsWith('/') ? '/' : '';
}

export const isAbsolute = (p: string): boolean => rootOf(p.replace(/\\/g, '/')) !== '';

export function normalize(p: string): string {
    const s = p.replace(/\\/g, '/');
    const root = rootOf(s);
    const body = root === '/' || root === '//' ? s.slice(root.length) : root ? s.slice(2) : s;
    const out: string[] = [];
    for (const part of body.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') {
            if (out.length && out[out.length - 1] !== '..') out.pop();
            else if (!root) out.push('..');
            continue;
        }
        out.push(part);
    }
    const joined = out.join('/');
    return root ? `${root}${joined}` : joined || '.';
}

/** `p` resolved against `cwd`; a path starting with `~` stays home-relative (outside any project). */
export function resolve(cwd: string, p: string): string {
    if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) return p.replace(/\\/g, '/');
    return normalize(isAbsolute(p) ? p : `${cwd}/${p}`);
}

export const inside = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

/** `p` relative to `dir`, or null when it is not inside. */
export function relative(path: string, base: string): string | null {
    const p = normalize(path);
    const dir = normalize(base);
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
