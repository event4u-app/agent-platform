// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// One registry of every runtime schema, so a host validates any harness value by name.

import { BriefSchema } from './dial.js';
import { oneOf, type Schema } from './schema.js';
import { EnvironmentFileSchema } from './target.js';
import {
    ActionSchema,
    DiffFileSchema,
    EFFECT_CLASSES,
    EffectSchema,
    GrantSchema,
    LedgerEntrySchema,
    LoadSchema,
    LossSchema,
    OrderRecordSchema,
    ResultRecordSchema,
    ReviewVerdictSchema,
    TAINTS,
    TargetSchema,
    VerdictSchema,
} from './types.js';

export const SCHEMAS = {
    Action: ActionSchema,
    Effect: EffectSchema,
    Loss: LossSchema,
    Target: TargetSchema,
    EffectClass: oneOf(EFFECT_CLASSES),
    Verdict: VerdictSchema,
    Grant: GrantSchema,
    Taint: oneOf(TAINTS),
    OrderRecord: OrderRecordSchema,
    ResultRecord: ResultRecordSchema,
    LedgerEntry: LedgerEntrySchema,
    DiffFile: DiffFileSchema,
    ReviewVerdict: ReviewVerdictSchema,
    Load: LoadSchema,
    EnvironmentFile: EnvironmentFileSchema,
    Brief: BriefSchema,
} satisfies Record<string, Schema>;

export type TypeName = keyof typeof SCHEMAS;
export const TYPE_NAMES = Object.keys(SCHEMAS) as TypeName[];

/** The errors of `value` against the named type; empty means valid. */
export function validate(name: string, value: unknown): string[] {
    const schema = (SCHEMAS as Record<string, Schema>)[name];
    if (!schema) throw new Error(`unknown type ${name}`);
    return schema(value, name);
}
