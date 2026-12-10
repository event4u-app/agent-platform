import { beforeEach, describe, expect, it } from "vitest";

import { ARENA_EXCHANGE_KEY, getArenaExchange, onArenaExchangeChange, setArenaExchange } from "../../settings-store.js";
import { exchangeEffects, exchangeSteps, exchangeVisible, lineDiff, parseAnswers, parseAttacks, stripOf } from "./exchange.js";
import type { BracketMatch, SideExchange } from "./types.js";

const map = new Map<string, string>();
beforeEach(() => {
  map.clear();
  const mem: Pick<Storage, "getItem" | "setItem" | "removeItem" | "clear"> = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, String(v)), removeItem: (k) => void map.delete(k), clear: () => map.clear() };
  Object.defineProperty(globalThis, "localStorage", { value: mem, configurable: true });
});

const side = (over: Partial<SideExchange> = {}): SideExchange => ({
  files: { original: true, attacks: true, defence: true, revised: true, checks: true },
  attacks: { FATAL: 0, MAJOR: 0, MINOR: 0 },
  answers: { conceded: 0, rebutted: 0 },
  revisedDiffers: true,
  fileTimes: {},
  ...over,
});
const match = (over: Partial<BracketMatch> = {}): BracketMatch => ({ id: "R1M1", round: 1, a: "L001", b: "L002", verdict: null, winner: null, loser: null, notes: [], signals: [], appeal: null, ...over });
const sc = { correctness: 5, requirements: 5, robustness: 5, clarity: 5, efficiency: 5 };
const verdict = (fa: "none" | "upheld" | "rebutted" = "none", fb: "none" | "upheld" | "rebutted" = "none") => ({ a: sc, b: sc, fatal: { a: fa, b: fb }, pick: "a" as const });

describe("the arenaExchange setting", () => {
  it("is off by default, and removing the key returns off", () => {
    expect(getArenaExchange()).toBe("off");
    setArenaExchange("live");
    expect(getArenaExchange()).toBe("live");
    localStorage.removeItem(ARENA_EXCHANGE_KEY);
    expect(getArenaExchange()).toBe("off");
    localStorage.setItem(ARENA_EXCHANGE_KEY, "nonsense");
    expect(getArenaExchange()).toBe("off");
  });
  it("tells a listener when it changes, and stops after unsubscribe", () => {
    let n = 0;
    const stop = onArenaExchangeChange(() => n++);
    setArenaExchange("after-verdict");
    expect(n).toBe(1);
    stop();
    setArenaExchange("off");
    expect(n).toBe(1);
  });
});

describe("what the setting shows", () => {
  const withEx = match({ exchange: { a: side(), b: side() } });
  it("off shows nothing; after-verdict only a recorded verdict; live every match with an exchange", () => {
    expect(exchangeVisible("off", withEx)).toBe(false);
    expect(exchangeVisible("after-verdict", withEx)).toBe(false);
    expect(exchangeVisible("after-verdict", { ...withEx, verdict: verdict() })).toBe(true);
    expect(exchangeVisible("live", withEx)).toBe(true);
  });
  it("a match without an exchange shows nothing at any setting", () => {
    expect(exchangeVisible("live", match())).toBe(false);
  });
});

describe("parsing the exchange text", () => {
  it("reads attack headers, with CRLF, markdown marks and a title that runs on", () => {
    const text = "ATTACK 1 [FATAL] Key on argv\r\nbody\r\n\r\n**ATTACK 2 [minor]** nit\r\n## ATTACK 3 [MAJOR] Third one";
    expect(parseAttacks(text)).toEqual([
      { n: 1, severity: "FATAL", title: "Key on argv" },
      { n: 2, severity: "MINOR", title: "nit" },
      { n: 3, severity: "MAJOR", title: "Third one" },
    ]);
  });
  it("reads a lower-case severity too, and returns nothing for unparsable text", () => {
    expect(parseAttacks("ATTACK 2 [minor] nit")).toEqual([{ n: 2, severity: "MINOR", title: "nit" }]);
    expect(parseAttacks("just prose, no headers")).toEqual([]);
    expect(parseAttacks("")).toEqual([]);
  });
  it("reads the answer forms the CLI counts: bold token, a dot after the number, marks in front", () => {
    const text = "ATTACK 1: **REBUT**. The lock is held.\r\n> ATTACK 2. CONCEDE\r\n## **ATTACK 3**: _concede_ - fixed\r\n- ATTACK 4: rebut.";
    const m = parseAnswers(text);
    expect(m.get(1)).toEqual({ kind: "rebut", text: "The lock is held." });
    expect(m.get(2)?.kind).toBe("concede");
    expect(m.get(3)?.kind).toBe("concede");
    expect(m.get(4)?.kind).toBe("rebut");
  });
  it("reads attack headers the way the CLI does (marks in front, dash included)", () => {
    expect(parseAttacks("> ATTACK 1 [FATAL] x\n_ATTACK 2 [MAJOR] y\n- ATTACK 3 [ minor ] z").map((a) => a.n)).toEqual([1, 2, 3]);
  });
  it("reads each answer by attack number", () => {
    const text = "ATTACK 1: CONCEDE. Right, fixed.\r\nATTACK 2: REBUT. The path is checked.\r\nmore reasoning";
    const m = parseAnswers(text);
    expect(m.get(1)).toEqual({ kind: "concede", text: "Right, fixed." });
    expect(m.get(2)?.kind).toBe("rebut");
    expect(m.get(2)?.text).toBe("The path is checked.\nmore reasoning");
    expect(parseAnswers("nothing here").size).toBe(0);
  });
});

describe("the step strip numbers", () => {
  it("sums both sides, FATAL included", () => {
    const m = match({ verdict: verdict(), exchange: { a: side({ attacks: { FATAL: 1, MAJOR: 1, MINOR: 0 }, answers: { conceded: 1, rebutted: 1 } }), b: side({ attacks: { FATAL: 0, MAJOR: 0, MINOR: 1 }, answers: { conceded: 1, rebutted: 0 } }) } });
    expect(stripOf(m)).toEqual({ attack: { state: "counted", attacks: 3, fatal: 1 }, defence: { state: "counted", conceded: 2, rebutted: 1 }, verdict: true });
  });
  it("never invents a count: a present file with no parsed header is not countable", () => {
    const m = match({ exchange: { a: side({ attacks: null, answers: null }), b: side({ attacks: { FATAL: 0, MAJOR: 2, MINOR: 0 } }) } });
    const s = stripOf(m)!;
    expect(s.attack).toEqual({ state: "uncountable", attacks: 0, fatal: 0 });
    expect(s.defence.state).toBe("uncountable");
  });
  it("a step whose file is missing on both sides has no state", () => {
    const none = side({ files: { original: true, attacks: false, defence: false, revised: false, checks: false }, attacks: null, answers: null });
    expect(stripOf(match({ exchange: { a: none, b: none } }))!.attack.state).toBe("none");
  });
});

describe("effects follow files", () => {
  it("an attack file with one or more attacks hits that side; an unattacked side has no effect", () => {
    const m = match({ verdict: verdict(), exchange: { a: side({ attacks: { FATAL: 0, MAJOR: 3, MINOR: 0 } }), b: side() } });
    expect(exchangeEffects(m)).toEqual([{ side: "a", kind: "hit", file: "attacks-on-a.md", count: 3 }]);
  });
  it("FATAL rebutted strikes, upheld knocks out, each naming the verdict field", () => {
    const m = match({ verdict: verdict("rebutted", "upheld"), exchange: { a: side(), b: side() } });
    expect(exchangeEffects(m)).toEqual([
      { side: "a", kind: "struck", file: "verdict.json", field: "fatal.a" },
      { side: "b", kind: "knockout", file: "verdict.json", field: "fatal.b" },
    ]);
  });
  it("a file that was not counted draws no hit", () => {
    expect(exchangeEffects(match({ exchange: { a: side({ attacks: null }), b: side({ attacks: null }) } }))).toEqual([]);
  });
});

describe("the line diff", () => {
  it("marks removed and added lines with context, CRLF-tolerant", () => {
    const h = lineDiff("a\r\nb\r\nc", "a\nB\nc");
    expect(h).toHaveLength(1);
    expect(h[0].lines).toEqual([" a", "-b", "+B", " c"]);
    expect([h[0].oldStart, h[0].newStart]).toEqual([1, 1]);
  });
  it("identical text gives no hunk; a huge pair still returns", () => {
    expect(lineDiff("x\ny", "x\ny")).toEqual([]);
    const big = Array.from({ length: 5000 }, (_, i) => `l${i}`).join("\n");
    const other = Array.from({ length: 5000 }, (_, i) => `m${i}`).join("\n");
    expect(lineDiff(big, other).flatMap((h) => h.lines).length).toBe(10000);
  });
});

describe("exchangeSteps", () => {
  const t = (n: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, n)).toISOString();
  const full = (over: Partial<BracketMatch> = {}) =>
    match({
      verdict: verdict(),
      exchange: { a: side({ fileTimes: { attacks: t(1), defence: t(3), revised: t(5) } }), b: side({ fileTimes: { attacks: t(2), defence: t(4), revised: t(6) } }), verdictFileTime: t(7) },
      ...over,
    });

  it("orders the recorded files by file time", () => {
    const m = full();
    m.exchange!.a.fileTimes.revised = t(9);
    m.exchange!.b.fileTimes.attacks = t(0);
    expect(exchangeSteps(m).map((s) => s.file)).toEqual(["attacks-on-b.md", "attacks-on-a.md", "defence-a.md", "defence-b.md", "revised-b.md", "verdict.json", "revised-a.md"]);
  });
  it("keeps the fixed order on equal times", () => {
    const same = t(1);
    const m = match({ verdict: verdict(), exchange: { a: side({ fileTimes: { attacks: same, defence: same } }), b: side({ fileTimes: { attacks: same } }), verdictFileTime: same } });
    expect(exchangeSteps(m).map((s) => s.file)).toEqual(["attacks-on-a.md", "attacks-on-b.md", "defence-a.md", "verdict.json"]);
  });
  it("is empty for an unfinished match or one without an exchange", () => {
    expect(exchangeSteps(full({ verdict: null }))).toEqual([]);
    expect(exchangeSteps(match({ verdict: verdict() }))).toEqual([]);
  });
  it("skips a file without a time", () => {
    const m = full();
    delete m.exchange!.a.fileTimes.defence;
    delete m.exchange!.verdictFileTime;
    const files = exchangeSteps(m).map((s) => s.file);
    expect(files).not.toContain("defence-a.md");
    expect(files).not.toContain("verdict.json");
    expect(files.length).toBe(5);
  });
});
