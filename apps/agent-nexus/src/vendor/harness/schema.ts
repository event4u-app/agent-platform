// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// A small runtime schema language: each schema returns the errors it finds at
// a path, so a refusal names where. Objects are closed: a key the schema does
// not name is an error (a brief that carries a field for worker reasoning
// fails here, not in a reviewer).

export type Schema = (value: unknown, at: string) => string[];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export const str = (opts: { min?: number } = {}): Schema => (v, at) =>
    typeof v !== 'string' ? [`${at}: expected a string`] : v.length < (opts.min ?? 0) ? [`${at}: shorter than ${opts.min}`] : [];

export const bool: Schema = (v, at) => (typeof v === 'boolean' ? [] : [`${at}: expected a boolean`]);

export const num = (opts: { int?: boolean; min?: number; above?: number } = {}): Schema => (v, at) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return [`${at}: expected a number`];
    if (opts.int && !Number.isInteger(v)) return [`${at}: expected an integer`];
    if (opts.min !== undefined && v < opts.min) return [`${at}: below ${opts.min}`];
    if (opts.above !== undefined && v <= opts.above) return [`${at}: must be above ${opts.above}`];
    return [];
};

export const oneOf = (values: readonly (string | null)[]): Schema => (v, at) =>
    values.includes(v as string | null) ? [] : [`${at}: expected one of ${values.map((x) => JSON.stringify(x)).join(', ')}`];

export const literal = (value: string): Schema => oneOf([value]);

export const arr = (item: Schema): Schema => (v, at) =>
    Array.isArray(v) ? v.flatMap((x, i) => item(x, `${at}[${i}]`)) : [`${at}: expected an array`];

/** Any JSON object (tool inputs are the host's shape, not ours). */
export const record: Schema = (v, at) => (isObject(v) ? [] : [`${at}: expected an object`]);

export const nullable = (s: Schema): Schema => (v, at) => (v === null ? [] : s(v, at));

const OPTIONAL = Symbol('optional');
export type Field = Schema & { [OPTIONAL]?: true };
export const opt = (s: Schema): Field => Object.assign((v: unknown, at: string) => s(v, at), { [OPTIONAL]: true as const });

/** A closed object: every required field present, no field the schema does not name. */
export const obj = (fields: Record<string, Field>, check?: (v: Record<string, unknown>, at: string) => string[]): Schema => (v, at) => {
    if (!isObject(v)) return [`${at}: expected an object`];
    const errors: string[] = [];
    for (const [key, s] of Object.entries(fields)) {
        if (!(key in v)) {
            if (!s[OPTIONAL]) errors.push(`${at}.${key}: missing`);
            continue;
        }
        errors.push(...s(v[key], `${at}.${key}`));
    }
    for (const key of Object.keys(v)) if (!(key in fields)) errors.push(`${at}.${key}: not part of the schema`);
    if (!errors.length && check) errors.push(...check(v, at));
    return errors;
};
