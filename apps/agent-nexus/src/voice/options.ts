import { fold, type VoiceLang } from "./grammar.js";

export type AnswerCheck =
  | { kind: "answer"; questionId: string }
  | { kind: "refused"; reason: string };

const NUMBERS: Record<VoiceLang, Record<string, number>> = {
  de: { ein: 1, eins: 1, eine: 1, einen: 1, zwei: 2, drei: 3, vier: 4, funf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10 },
  en: { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 },
};

const ORDINALS: Record<VoiceLang, Record<string, number>> = {
  de: {
    erste: 1, ersten: 1, erster: 1, erstes: 1, erstens: 1,
    zweite: 2, zweiten: 2, zweiter: 2, zweites: 2, zweitens: 2,
    dritte: 3, dritten: 3, dritter: 3, drittes: 3, drittens: 3,
    vierte: 4, vierten: 4, vierter: 4, viertes: 4, viertens: 4,
    funfte: 5, funften: 5, funfter: 5, funftes: 5,
    sechste: 6, sechsten: 6, siebte: 7, siebten: 7, achte: 8, achten: 8,
  },
  en: {
    first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8,
    "1st": 1, "2nd": 2, "3rd": 3, "4th": 4, "5th": 5, "6th": 6,
  },
};

const LAST: Record<VoiceLang, string[]> = { de: ["letzte", "letzten", "letzter", "letztes"], en: ["last"] };

const FILLERS: Record<VoiceLang, Set<string>> = {
  de: new Set(["die", "der", "das", "den", "dem", "option", "nummer", "nr", "variante", "ich", "nehme", "nimm", "wahle", "bitte", "mal", "doch", "dann", "also", "antwort"]),
  en: new Set(["the", "option", "number", "choice", "answer", "i", "take", "choose", "pick", "select", "will", "ll", "go", "with", "please", "then", "so", "let's", "lets", "ill", "i'll", "i'd", "id"]),
};

// After fold(): diacritics are gone. "do not" arrives as "do" + "not", "don't" as one token.
const NEGATIONS = new Set([
  "no", "not", "never", "nope", "nah", "none", "neither", "nor", "dont", "cannot",
  "nein", "nicht", "nichts", "kein", "keine", "keinen", "keinem", "keiner", "keines", "nie", "niemals", "nee",
]);
const isNegation = (t: string): boolean => NEGATIONS.has(t) || t.endsWith("n't");

const WORDING_MIN = 0.7;
const WORDING_BAND = 0.15;

function words(s: string): string[] {
  return fold(s).replace(/[^a-z0-9'\s]/g, " ").split(/\s+/).filter(Boolean);
}

function indexOf(tokens: string[], lang: VoiceLang, count: number): number | null | undefined {
  for (const v of [lang, lang === "de" ? "en" : "de"] as VoiceLang[]) {
    const ordinals = new Set<number>();
    const cardinals = new Set<number>();
    let leftover = false;
    for (const t of tokens) {
      if (/^\d+$/.test(t)) cardinals.add(Number(t));
      else if (t in NUMBERS[v]) cardinals.add(NUMBERS[v][t]!);
      else if (t in ORDINALS[v]) ordinals.add(ORDINALS[v][t]!);
      else if (LAST[v].includes(t)) ordinals.add(count);
      else if (!FILLERS[v].has(t)) leftover = true;
    }
    const picked = ordinals.size ? ordinals : cardinals;
    if (leftover || picked.size !== 1) continue;
    const n = [...picked][0]!;
    return n >= 1 && n <= count ? n - 1 : null;
  }
  return undefined;
}

function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length]!;
}

function wordingScore(spoken: string[], option: string): number {
  const ot = words(option);
  if (!spoken.length || !ot.length) return 0;
  const s = spoken.join(" ");
  const o = ot.join(" ");
  if (s === o) return 1;
  if (spoken.every((t) => ot.includes(t))) return 0.7 + 0.3 * (spoken.length / ot.length);
  if (ot.every((t) => spoken.includes(t))) return 0.7 + 0.3 * (ot.length / spoken.length);
  return 1 - levenshtein(s, o) / Math.max(s.length, o.length);
}

/** Index of the option a spoken answer picks, by number, ordinal or wording; null when unclear. */
export function selectOption(spoken: string, lang: VoiceLang, options: string[]): number | null {
  const tokens = words(spoken);
  if (!tokens.length || !options.length) return null;

  // A negated answer never picks what it negates ("don't deploy", "nicht die zweite"): only an option that
  // carries the same negation in its own words ("No", "Don't deploy") can still be meant.
  const negations = tokens.filter(isNegation);
  const byNumber = indexOf(tokens, lang, options.length);
  if (byNumber !== undefined) return negations.length ? null : byNumber;

  const fillers = FILLERS[lang];
  const content = tokens.filter((t) => !fillers.has(t));
  const spokenWords = content.length ? content : tokens;
  const scored = options
    .map((o, i) => ({ i, own: words(o) }))
    .filter((x) => negations.every((n) => x.own.includes(n)))
    .map(({ i }) => ({ i, score: wordingScore(spokenWords, options[i]!) }))
    .filter((x) => x.score >= WORDING_MIN)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return null;
  const best = scored[0]!.score;
  if (scored.filter((x) => x.score >= best - WORDING_BAND).length > 1) return null;
  return scored[0]!.i;
}

/** An answer only counts for a question that is still open. */
export function answerFor(questionId: string, openIds: readonly string[] | ReadonlySet<string>): AnswerCheck {
  const open = Array.isArray(openIds) ? (openIds as readonly string[]).includes(questionId) : (openIds as ReadonlySet<string>).has(questionId);
  return open
    ? { kind: "answer", questionId }
    : { kind: "refused", reason: "That question is no longer open, so the answer was not used." };
}
