/**
 * The browser gate of a session Agent Nexus started (roadmap
 * road-to-a-browser-the-agent-enters-by-its-own-door, Phase 4; harness Phase 9).
 * Every browser tool call goes to the harness decision with the session's leg,
 * its account and that account's origin list (4.1); on the signed-in leg an
 * origin outside the list is unknown and goes to the owner (4.2); a step that
 * declares what must be true afterwards is checked against a fresh snapshot,
 * never the worker's claim (4.3); a state-changing call whose response never
 * came is uncertain and its effect is refused from then on (4.4, BD14).
 *
 * Recording only, like the approval card's `shadow`: the verdicts here answer,
 * delay or block nothing. Owner decision BQ2 (may an agent act in signed-in
 * sessions) is open, so nothing here lets such an action run unasked either.
 */

import { agentSeatOf, type AgentSeat } from "./agent-seat.js";
import type { ProviderId } from "./providers.js";
import {
  BROWSER_CLASS_TABLE,
  classifyBrowser,
  decideBrowser,
  markUncertain,
  nextBrowserTurn,
  openUncertain,
  recordAction,
  resolveByReadBack,
  startBrowserTurn,
  writeOutcome,
  type BrowserCall,
  type BrowserStep,
  type BrowserTurn,
  type EffectClass,
  type LedgerEntry,
  type OriginList,
  type PageFacts,
  type Place,
  type Taint,
  type TargetClass,
  type Verdict,
  type VerdictKind,
} from "./vendor/harness/index.js";

export type SessionLeg = "public" | "signed-in";

/**
 * The leg of a session. Signed-in only when the session start wrote a signed-in
 * entry (step 3.2) for an account whose agent seat lists at least one origin;
 * nothing writes one while BQ2 is open, so today every session is public.
 */
export function sessionLeg(seat: AgentSeat | null, signedInEntry: boolean): SessionLeg {
  return signedInEntry && seat !== null && seat.origins.length > 0 ? "signed-in" : "public";
}

/**
 * The harness origin list for a session (BD5). On the public leg the browser
 * runs in a temporary folder that carries no sign-in, so no origin is listed
 * and the harness resolves each page itself. On the signed-in leg each origin
 * of the agent seat is a signed-in entry.
 *
 * Target class: `production` for every listed origin. The seat records where an
 * agent may land, not what kind of system answers there; nobody said, and an
 * unsaid class counts as production (harness D9). Production is the strictest
 * class a list entry can carry, so every change on a signed-in origin goes to
 * the owner, `act` mode or not.
 */
export function originListFor(seat: AgentSeat | null, account: string, leg: SessionLeg): OriginList {
  if (leg === "public" || !seat) return { seat: account, origins: [] };
  return { seat: account, origins: seat.origins.map((o) => ({ origin: o.origin, class: "production" as const, leg: "signed-in" as const })) };
}

// ---- 4.2: outside the list on the signed-in leg ----

/** A place that is no origin a list could name (a blank page, a data URI, a local file). */
const NOT_AN_ORIGIN = new Set(["about:blank", "data:", "file://"]);
const outsideList = (p: Place): boolean => !p.listed && !(p.origin !== null && NOT_AN_ORIGIN.has(p.origin));

const VERB_RANK: Record<string, number> = { read: 0, open: 1, download: 2, input: 3, submit: 4, upload: 5, script: 6 };
const CLASS_RANK: Record<EffectClass, number> = { A: 0, B: 1, C: 2, R: 3 };

/**
 * On the signed-in leg the browser carries the owner's sign-ins, so a page off
 * the list is not "local" or "public" whatever its host: it is unknown, and its
 * class comes from the table's unknown column. Only ever stricter than the
 * harness's own answer.
 */
function strictStep(s: BrowserStep): BrowserStep {
  if (!outsideList(s.place) || (s.place.class === "unknown" && s.place.leg === "unknown")) return s;
  const place: Place = { origin: s.place.origin, listed: false, class: "unknown", leg: "unknown", temporary: false, trusted: false };
  const cls: EffectClass = s.unknown ? "R" : BROWSER_CLASS_TABLE.find((r) => r.verb === s.verb && r.leg === "unknown")!.cls;
  const effect = { ...s.effect, target: "unknown" as TargetClass };
  if (s.unknown || (s.verb !== "open" && s.verb !== "read" && s.verb !== "download")) effect.outward = true;
  return { ...s, place, cls: CLASS_RANK[cls] > CLASS_RANK[s.cls] ? cls : s.cls, effect };
}
function strictCall(call: BrowserCall): BrowserCall {
  if (!call.steps.some((s) => outsideList(s.place))) return call;
  const steps = call.steps.map(strictStep);
  const worst = steps.reduce((w, s) => (CLASS_RANK[s.cls] > CLASS_RANK[w.cls] || (s.cls === w.cls && VERB_RANK[s.verb]! > VERB_RANK[w.verb]!) ? s : w));
  return { ...call, steps, verb: worst.verb, cls: worst.cls, place: worst.place, effect: worst.effect, effects: steps.map((s) => s.effect), reason: `${call.reason}; signed-in leg: ${worst.place.origin ?? "no page known"} is not on the origin list, so unknown (4.2)` };
}

const STRONGER: readonly VerdictKind[] = ["refuse", "ask"];

// ---- the card ----

/** What the card and the approvals record hold about a browser call: origins, classes, verdicts and counts only. */
export interface BrowserCard {
  family: string;
  verb: BrowserCall["verb"];
  cls: EffectClass;
  leg: SessionLeg;
  place: { origin: string | null; class: TargetClass; listed: boolean };
  /** How many origins the session's list holds. */
  origins: number;
  /** What the harness would say; recorded, never acted on. */
  verdict: VerdictKind;
  /** State-changing calls of this session whose outcome is unknown (4.4). */
  openUncertain: number;
}

export interface BrowserDecision {
  call: BrowserCall;
  verdict: Verdict;
  card: BrowserCard;
}

/** One write whose response never came. */
export interface UncertainWrite {
  id: string;
  origin: string | null;
  verb: BrowserCall["verb"];
  cls: EffectClass;
}

// ---- 4.3: read back ----

/** What a step declares must be true afterwards. */
export interface Expectation {
  /** The page is at this URL (origin and path; a trailing slash and the query do not count). */
  url?: string;
  /** The page text contains this. */
  textIncludes?: string;
}

export type ReadBackOutcome = "done" | "not-done" | "not-verified";

const samePage = (a: string, b: string): boolean => {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname.replace(/\/+$/, "") === y.pathname.replace(/\/+$/, "");
  } catch {
    return a === b;
  }
};

/**
 * Whether a step's declaration holds on a snapshot taken after it. Without a
 * declaration, or without a fresh snapshot, nothing was verified. The worker's
 * claim is accepted so a host can pass it, and decides nothing (harness 9.2).
 */
export function readBack(step: { expect?: Expectation }, fresh: PageFacts | null, _worker?: { claim?: string }): ReadBackOutcome {
  const e = step.expect;
  if (!e || (e.url === undefined && e.textIncludes === undefined) || !fresh) return "not-verified";
  let holds = true;
  if (e.url !== undefined) holds &&= fresh.url !== undefined && samePage(fresh.url, e.url);
  if (e.textIncludes !== undefined) holds &&= (fresh.text ?? "").includes(e.textIncludes);
  const o = writeOutcome({ response: "ok", readBack: holds });
  return o === "done" ? "done" : "not-done";
}

// ---- the session ----

export interface BrowserSessionOptions {
  provider?: ProviderId;
  /** The account the session runs under; absent: no agent seat, public leg. */
  account?: string;
  /** The session start wrote a signed-in entry (3.2). Nothing writes one while BQ2 is open. */
  signedInEntry?: boolean;
  /** The project root: the effects' scope, so fingerprints match the general gate's. */
  project?: string;
  /** The account's agent seat; default: the recorded one. */
  seatOf?: (provider: ProviderId, account: string) => AgentSeat | null;
}

export interface DecideFacts {
  /** The page the browser shows now; default: the last page this session opened. */
  page?: string;
  /** What the host read from that page (fields, buttons), for the sign-in wall. */
  facts?: PageFacts;
  taint?: Taint;
  /** Page text read in this run, for the page-code check. */
  pageTexts?: string[];
}

interface Held {
  decision: BrowserDecision;
  started: boolean;
  finished: boolean;
}

/** One session's browser state: leg, origin list, turn, ledger. Pure apart from reading the agent seat once. */
export class BrowserSessionGate {
  readonly leg: SessionLeg;
  readonly origins: OriginList;
  turn: BrowserTurn = startBrowserTurn();
  ledger: LedgerEntry[] = [];
  private page: string | undefined;
  private readonly held = new Map<string, Held>();
  private readonly uncertain = new Map<string, UncertainWrite>();
  private readonly unverified = new Set<string>();

  constructor(private readonly o: BrowserSessionOptions = {}) {
    let seat: AgentSeat | null = null;
    if (o.provider && o.account) {
      try {
        seat = (o.seatOf ?? agentSeatOf)(o.provider, o.account);
      } catch {
        seat = null;
      }
    }
    this.leg = sessionLeg(seat, o.signedInEntry === true);
    this.origins = originListFor(seat, o.account ?? "session", this.leg);
  }

  /** A new owner turn: one leg per turn starts over (harness 9.4). */
  ownerTurn(): void {
    this.turn = startBrowserTurn();
  }

  /** The harness decision for one call, or null when it is no browser tool. Cached per call id. */
  decide(id: string, tool: string, input: Record<string, unknown>, f: DecideFacts = {}): BrowserDecision | null {
    const page = f.page ?? this.page;
    const raw = classifyBrowser({ tool, input }, { origins: this.origins, ...(page ? { page } : {}), ...(this.o.project ? { project: this.o.project } : {}) });
    if (!raw) return null;
    const call = this.leg === "signed-in" ? strictCall(raw) : raw;
    let verdict = decideBrowser({ call, turn: this.turn, ledger: this.ledger, ...(f.taint ? { taint: f.taint } : {}), ...(f.facts ? { page: f.facts } : {}), ...(f.pageTexts ? { pageTexts: f.pageTexts } : {}) });
    const off = this.leg === "signed-in" ? call.steps.find((s) => outsideList(s.place)) : undefined;
    if (off && !STRONGER.includes(verdict.verdict)) verdict = { verdict: "ask", reason: `signed-in leg: ${off.place.origin ?? "no page known"} is not on the account's origin list; the owner decides (4.2)`, ledger: true };
    const decision: BrowserDecision = {
      call,
      verdict,
      card: {
        family: call.family,
        verb: call.verb,
        cls: call.cls,
        leg: this.leg,
        place: { origin: call.place.origin, class: call.place.class, listed: call.place.listed },
        origins: this.origins.origins.length,
        verdict: verdict.verdict,
        openUncertain: this.uncertain.size,
      },
    };
    const prev = this.held.get(id);
    this.held.set(id, { decision, started: prev?.started ?? false, finished: prev?.finished ?? false });
    return decision;
  }

  /** The decision held for a call, if any. */
  decisionOf(id: string): BrowserDecision | undefined {
    return this.held.get(id)?.decision;
  }

  /** The call ran (the host started it): the turn moves on and an open page becomes the current one. Once per call. */
  started(id: string): void {
    const h = this.held.get(id);
    if (!h || h.started) return;
    h.started = true;
    this.turn = nextBrowserTurn(this.turn, h.decision.call);
    const opened = [...h.decision.call.steps].reverse().find((s) => s.verb === "open" && s.effect.object !== "unknown page");
    if (opened) this.page = opened.effect.object;
  }

  /**
   * What came back. `none` (a crash, a timeout, a dropped response) on a call
   * that changes state is written as uncertain (harness markUncertain) and its
   * effect is refused from then on; Nexus never retries it. Returns the
   * uncertain write, if this made one.
   */
  finished(id: string, response: "ok" | "error" | "none", at: string = new Date().toISOString()): UncertainWrite | null {
    const h = this.held.get(id);
    if (!h || h.finished) return null;
    h.finished = true;
    const { call, verdict } = h.decision;
    const classification = { class: call.cls, effects: call.effects };
    if (response === "none") {
      const before = this.ledger.length;
      this.ledger = markUncertain(this.ledger, { at, tool: call.tool, classification, verdict, by: "gate" });
      if (this.ledger.length === before) return null;
      const u: UncertainWrite = { id, origin: call.place.origin, verb: call.verb, cls: call.cls };
      this.uncertain.set(id, u);
      return u;
    }
    if (response === "error") {
      this.ledger = recordAction(this.ledger, { at, tool: call.tool, classification, verdict, outcome: "failed" });
      return null;
    }
    // An ok response proves nothing about a state change (harness writeOutcome, 9.2): its effects
    // stay `pending` (not verified) until a read-back answers them; a read has no outcome to doubt.
    // Not `uncertain`: that line is the 9.6 one (no response at all) and refuses every replay.
    const reads = call.effects.filter((e) => e.verb === "read");
    const writes = call.effects.filter((e) => e.verb !== "read");
    if (reads.length) this.ledger = recordAction(this.ledger, { at, tool: call.tool, classification: { class: call.cls, effects: reads }, verdict, outcome: "ran" });
    if (writes.length) {
      this.ledger = recordAction(this.ledger, { at, tool: call.tool, classification: { class: call.cls, effects: writes }, verdict, outcome: "pending" });
      this.unverified.add(id);
    }
    return null;
  }

  /** Calls that changed state, answered ok, and were not read back yet: not verified (4.3). */
  unverifiedWrites(): string[] {
    return [...this.unverified];
  }

  /** Every call whose response never came, still open. */
  uncertainWrites(): UncertainWrite[] {
    return [...this.uncertain.values()];
  }

  /** Calls started without an answer yet: on a new owner turn their response is not coming (4.4). */
  unanswered(): string[] {
    return [...this.held].filter(([, h]) => h.started && !h.finished).map(([id]) => id);
  }

  /**
   * The read-back of a call's declared outcome from a fresh snapshot (4.3). A
   * done or not-done answer closes an uncertain write of that call (harness
   * resolveByReadBack); not-verified leaves it open.
   */
  readBack(id: string, step: { expect?: Expectation }, fresh: PageFacts | null, at: string = new Date().toISOString()): ReadBackOutcome {
    const outcome = readBack(step, fresh);
    const h = this.held.get(id);
    if (h && outcome !== "not-verified" && this.uncertain.has(id)) {
      for (const e of h.decision.call.effects) if (openUncertain([e], this.ledger)) this.ledger = resolveByReadBack(this.ledger, e, outcome === "done", at);
      this.uncertain.delete(id);
    }
    if (h && outcome !== "not-verified" && this.unverified.has(id)) {
      // The read-back's answer, as the gate's own line (the same shape that closes an uncertain one).
      const { call, verdict } = h.decision;
      const writes = call.effects.filter((e) => e.verb !== "read");
      this.ledger = recordAction(this.ledger, { at, tool: call.tool, classification: { class: call.cls, effects: writes }, verdict, outcome: outcome === "done" ? "ran" : "failed", by: "gate" });
      this.unverified.delete(id);
    }
    return outcome;
  }
}
