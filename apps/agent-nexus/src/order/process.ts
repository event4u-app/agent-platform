/**
 * Countable process instructions (road-to-one-harness-under-every-product
 * 5.7): "use the council", "run the tests", "open a PR" are checked by code
 * against what the run recorded, before any reviewer runs and without a model
 * call. Zero council runs is `not-met`; no reviewer is asked to find that out.
 *
 * The recognizers are data: a phrase (English and German) maps to one countable
 * effect. The owner's latest mention wins, so "don't open a PR after all" (or
 * "doch keinen PR") withdraws an earlier "open a PR".
 */

import type { LedgerEntry, OrderItem, OrderRecord } from "../vendor/harness/index.js";

export type CountableEffect = "council-run" | "test-run" | "pr-opened";

export interface ProcessRecognizer {
  id: "council" | "tests" | "pr";
  effect: CountableEffect;
  /** Lower-case phrases, matched on word boundaries in the owner's text. */
  phrases: { en: readonly string[]; de: readonly string[] };
  /** The instruction in a few words, for the closing line (CLI, English). */
  label: string;
}

export const PROCESS_RECOGNIZERS: readonly ProcessRecognizer[] = [
  {
    id: "council",
    effect: "council-run",
    label: "use the council",
    phrases: {
      en: ["use the council", "ask the council", "run the council", "with the council", "council review", "council on"],
      de: ["frag den council", "nutze den council", "nimm den council", "mit dem council", "den council fragen", "council drüber", "council darüber"],
    },
  },
  {
    id: "tests",
    effect: "test-run",
    label: "run the tests",
    phrases: {
      en: ["run the tests", "run tests", "run the test suite", "run the suite", "make sure the tests pass", "tests must pass"],
      de: ["lass die tests laufen", "tests laufen lassen", "führ die tests aus", "führe die tests aus", "tests ausführen", "teste das", "tests müssen grün"],
    },
  },
  {
    id: "pr",
    effect: "pr-opened",
    label: "open a PR",
    phrases: {
      en: ["open a pr", "open a pull request", "create a pr", "create a pull request", "open the pr", "make a pr", "raise a pr"],
      de: ["mach einen pr", "öffne einen pr", "erstelle einen pr", "erstell einen pr", "pr erstellen", "pr aufmachen", "pull request erstellen", "pull request öffnen"],
    },
  },
];

const NEGATION = /(?:^|[^\p{L}])(?:don'?t|do not|no need to|without|skip|never|not|nicht|kein|keine|keinen|ohne|nie)(?=[^\p{L}]|$)/u;
const norm = (s: string) => s.toLowerCase().normalize("NFC").replace(/[’`]/g, "'").replace(/\s+/g, " ");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface Mention {
  recognizer: ProcessRecognizer;
  negated: boolean;
  at: number;
}

/** Each recognizer's last mention in one text. Pure. */
function mentions(text: string): Mention[] {
  const t = norm(text);
  const out: Mention[] = [];
  for (const r of PROCESS_RECOGNIZERS) {
    let last: Mention | null = null;
    for (const p of [...r.phrases.en, ...r.phrases.de]) {
      const re = new RegExp(`(?:^|[^\\p{L}])(${escape(p)})(?=[^\\p{L}]|$)`, "gu");
      for (const m of t.matchAll(re)) {
        const start = (m.index ?? 0) + m[0].length - m[1]!.length;
        const sentence = t.slice(0, start).split(/[.!?;\n]/).pop() ?? "";
        if (!last || start >= last.at) last = { recognizer: r, negated: NEGATION.test(sentence), at: start };
      }
    }
    if (last) out.push(last);
  }
  return out;
}

/** The recognizers a text mentions at all (negated or not). Pure. */
export function recognizes(text: string): ProcessRecognizer["id"][] {
  return mentions(text).map((m) => m.recognizer.id);
}

const inForce = (order: OrderRecord): OrderItem[] => {
  const replaced = new Set(order.items.map((i) => i.replaces).filter(Boolean));
  return order.items.filter((i) => !replaced.has(i.id));
};

export interface RequiredProcess {
  instruction: ProcessRecognizer["id"];
  effect: CountableEffect;
  /** The order item whose words require it (the latest mention). */
  item: string;
}

/** The process instructions still in force: the latest mention of each decides. Pure. */
export function requiredProcess(order: OrderRecord): RequiredProcess[] {
  const latest = new Map<string, { item: string; negated: boolean }>();
  for (const i of inForce(order)) for (const m of mentions(i.text)) latest.set(m.recognizer.id, { item: i.id, negated: m.negated });
  return PROCESS_RECOGNIZERS.filter((r) => latest.has(r.id) && !latest.get(r.id)!.negated).map((r) => ({ instruction: r.id, effect: r.effect, item: latest.get(r.id)!.item }));
}

export interface ProcessEvidence {
  /** Council runs this session started (council-runs.ts readCouncils). */
  councilRuns: number;
  /** Shell commands the run finished, with whether they exited cleanly. */
  commands: readonly { command: string; ok: boolean }[];
  ledger?: readonly LedgerEntry[];
}

export interface ProcessCheck extends RequiredProcess {
  state: "met" | "not-met";
  count: number;
  /** Always 0: this check is code. */
  modelCalls: 0;
}

/** The command's own segments, with quoted text and leading `VAR=x` / `cd x` removed. */
function segments(command: string): string[] {
  return command
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''")
    .split(/&&|\|\||;|\||\n/)
    .map((s) => s.trim().replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, ""))
    .filter((s) => s && !/^cd\s/.test(s));
}

const RUNS_TESTS: readonly RegExp[] = [
  /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b/,
  /^(?:npx\s+|pnpm\s+(?:exec\s+|dlx\s+)?|yarn\s+|bunx?\s+|npm\s+exec\s+)?(?:vitest|jest|mocha|pytest|phpunit|pest|playwright\s+test)\b/,
  /^(?:\.\/)?vendor\/bin\/(?:phpunit|pest)\b/,
  /^(?:go|cargo)\s+test\b/,
  /^node\s+(?:--\S+\s+)*--test\b/,
  /^(?:php\s+)?artisan\s+test\b/,
  /^(?:task|make)\s+test\b/,
  /^python3?\s+-m\s+pytest\b/,
];
const OPENS_PR = /^gh\s+pr\s+create\b/;
const RUNS_COUNCIL = /^(?:npx\s+)?agent-config\s+council\b/;

function counts(effect: CountableEffect, e: ProcessEvidence): number {
  const cmd = (c: string, need: (s: string) => boolean) => segments(c).some(need);
  const ran = (l: LedgerEntry) => l.outcome === "ran";
  const ledger = e.ledger ?? [];
  switch (effect) {
    case "test-run": {
      const isTest = (s: string) => RUNS_TESTS.some((re) => re.test(s));
      return e.commands.filter((c) => cmd(c.command, isTest)).length + ledger.filter((l) => ran(l) && cmd(l.effect.object, isTest)).length;
    }
    case "pr-opened": {
      const isPr = (s: string) => OPENS_PR.test(s);
      return e.commands.filter((c) => c.ok && cmd(c.command, isPr)).length + ledger.filter((l) => ran(l) && cmd(l.effect.object, isPr)).length;
    }
    case "council-run": {
      const isCouncil = (s: string) => RUNS_COUNCIL.test(s);
      return e.councilRuns + e.commands.filter((c) => c.ok && cmd(c.command, isCouncil)).length + ledger.filter((l) => ran(l) && cmd(l.effect.object, isCouncil)).length;
    }
  }
}

/** Each process instruction in force, met or not met, counted from the record. No model call. Pure. */
export function checkProcess(order: OrderRecord, evidence: ProcessEvidence): ProcessCheck[] {
  return requiredProcess(order).map((r) => {
    const count = counts(r.effect, evidence);
    return { ...r, state: count > 0 ? "met" : "not-met", count, modelCalls: 0 };
  });
}

/** A recognizer by id. */
export const recognizer = (id: ProcessRecognizer["id"]): ProcessRecognizer => PROCESS_RECOGNIZERS.find((r) => r.id === id)!;
