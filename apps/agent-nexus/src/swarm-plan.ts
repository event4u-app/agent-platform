/**
 * Which account each member of a swarm starts on. The objective, stated so it
 * can be checked: the members that cost the most per turn are placed first, so
 * they get the accounts with the most room left; a swarm spreads over distinct
 * accounts of a tool before it puts a second member on any of them; once every
 * account of the tool carries one, the spreading starts over, still best-first.
 *
 * "Best" is the routing's own judgement (`resolveDir`: folder rules, guard,
 * strategy, room per hour left until the reset) — passed in, so the policy is
 * pure and testable.
 */

import { PLAIN_CHOICE } from "./choice-token.js";
import type { ProviderId } from "./providers.js";

export interface SwarmMember {
  tool: ProviderId;
  /** "" for the tool's own default. */
  model: string;
  /** Thinking level; "" for the tool's own. */
  effort: string;
}

/** Relative cost of one turn, the same guess the GUI uses for a session's demand. Pure. */
export function modelWeight(tool: ProviderId, model: string): number {
  const m = model.toLowerCase();
  if (tool === "claude") return m.includes("opus") || m.includes("fable") ? 2 : m.includes("haiku") ? 0.5 : 1;
  if (tool === "codex") return m.includes("mini") || m.includes("nano") ? 0.5 : 1;
  return 1;
}

/** The routing's pick for one start, with these accounts kept out. */
export type Resolve = (tool: ProviderId, exclude: readonly string[]) => { name: string | null; ask?: string[]; blocked?: string };

export interface Placement {
  /** Index into the members as given. */
  index: number;
  account: string | null;
  /**
   * How the account was found: the routing's pick (`best`); shared again because
   * every account of the tool already carries a member (`shared`); or the routing
   * would ask, and the swarm took its first candidate (`asked`, with `candidates`).
   */
  placed?: "best" | "shared" | "asked";
  candidates?: string[];
  /** Why no account: the folder refuses starts, or no account of the tool is left. */
  error?: string;
}

/** One placement per member, in the members' order. Pure given `resolve`. */
export function placeMembers(members: readonly SwarmMember[], resolve: Resolve): Placement[] {
  // Stable: equal weights keep the order the person picked them in.
  const order = members.map((m, index) => ({ m, index })).sort((a, b) => modelWeight(b.m.tool, b.m.model) - modelWeight(a.m.tool, a.m.model) || a.index - b.index);
  const used = new Map<ProviderId, string[]>();
  const out: Placement[] = [];
  for (const { m, index } of order) {
    const taken = used.get(m.tool) ?? [];
    let r = resolve(m.tool, taken);
    let shared = false;
    // Every account of the tool already carries a member — or the folder is pinned to one this
    // swarm already uses, which the routing reads as blocked once it is excluded: share again, best first.
    if (!r.name && !r.ask?.length && taken.length > 0) {
      r = resolve(m.tool, []);
      used.set(m.tool, []);
      shared = true;
    }
    // Strategy "ask" names candidates instead of one: a swarm cannot ask per member, so it takes the first.
    const name = r.name ?? r.ask?.[0] ?? null;
    if (!name) {
      out.push({ index, account: null, error: r.blocked ? `not starting here — ${r.blocked}` : `no ${m.tool} account to start on` });
      continue;
    }
    used.set(m.tool, [...(used.get(m.tool) ?? []), name]);
    const asked = !r.name && !!r.ask?.length;
    out.push({ index, account: name, placed: asked ? "asked" : shared ? "shared" : "best", ...(asked ? { candidates: [...r.ask!] } : {}) });
  }
  return out.sort((a, b) => a.index - b.index);
}

/** `claude:opus@high,codex,claude:sonnet` → members. Throws on an unknown tool. Pure. */
/**
 * Throws when the model or the thinking level is not the one word a plain start
 * takes (src/choice-token.ts), so free text — a task typed into the wrong field —
 * is never stored as a model. Empty is the tool's default. Never echoes the value:
 * it may be text that was meant for elsewhere.
 */
export function checkMemberTokens(m: { model: string; effort: string }, where: string): void {
  if (m.model !== "" && !PLAIN_CHOICE.test(m.model)) throw new Error(`a model in ${where} is no model id: one word of letters, digits and . _ : [ ] -`);
  if (m.effort !== "" && !PLAIN_CHOICE.test(m.effort)) throw new Error(`a thinking level in ${where} is no thinking level: one word of letters, digits and . _ : [ ] -`);
}

export function parseMembers(v: string, isTool: (s: string) => s is ProviderId): SwarmMember[] {
  const members = v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const at = s.indexOf("@");
      const head = at < 0 ? s : s.slice(0, at);
      const effort = at < 0 ? "" : s.slice(at + 1).trim();
      const i = head.indexOf(":");
      const tool = i < 0 ? head : head.slice(0, i);
      const model = i < 0 ? "" : head.slice(i + 1).trim();
      if (!isTool(tool)) throw new Error(`unknown tool "${tool}" in --members`);
      if (tool !== "claude" && tool !== "codex") throw new Error(`a swarm runs claude and codex members; ${tool} cannot take a first prompt`);
      checkMemberTokens({ model, effort }, "--members");
      return { tool, model, effort };
    });
  if (members.length === 0) throw new Error("--members needs at least one tool[:model]");
  if (members.length > 12) throw new Error("a swarm has at most 12 members");
  return members;
}

/** The tool arguments that hand the first prompt over: positional, after `--` when it looks like a flag. Pure. */
export function promptArgs(prompt: string): string[] {
  const p = prompt.trim();
  if (!p) return [];
  return p.startsWith("-") ? ["--", p] : [p];
}
