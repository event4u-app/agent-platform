// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// Step 2.4 (D-rows "host reviewer taught"), platform part: the `autoMode.environment`
// list a writer puts into Claude Code's user settings. Spike 0.2(e), 2026-12-16,
// Claude Code 2.1.332: a list there (or in `--settings`) replaces all built-in
// environment entries unless it contains "$defaults"; the allow, soft_deny and
// hard_deny lists stay untouched; a project file's `autoMode` is not read. So the
// list always starts with "$defaults". Pure; nothing here writes a file.

/** The token Claude Code expands to its built-in entries of the same list. */
export const AUTO_MODE_DEFAULTS = '$defaults';

/** Longer than any built-in entry; a guard against pasting a file, not a style limit. */
const MAX_ENTRY = 2000;

export interface AutoModeEnvironment {
    /** "$defaults" first, then each accepted entry once, in the order given. */
    environment: string[];
    refused: { value: string; reason: string }[];
}

export function autoModeEnvironment(entries: unknown): AutoModeEnvironment {
    const environment = [AUTO_MODE_DEFAULTS];
    const refused: AutoModeEnvironment['refused'] = [];
    if (!Array.isArray(entries)) return { environment, refused: [{ value: JSON.stringify(entries) ?? String(entries), reason: 'not a list of entries' }] };
    for (const e of entries) {
        if (typeof e !== 'string') refused.push({ value: JSON.stringify(e) ?? String(e), reason: 'not text' });
        else if (e.trim() === '') refused.push({ value: e, reason: 'empty' });
        else if (/[\r\n]/.test(e)) refused.push({ value: e, reason: 'more than one line' });
        else if (e.length > MAX_ENTRY) refused.push({ value: e.slice(0, 80), reason: `longer than ${MAX_ENTRY} characters` });
        else if (!environment.includes(e)) environment.push(e);
    }
    return { environment, refused };
}
