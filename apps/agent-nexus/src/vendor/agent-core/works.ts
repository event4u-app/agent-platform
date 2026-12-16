// Generated from packages/agent-core by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * What works now (S-D6, step 3.1; session.md § What works now): one answer per
 * session naming, for every operation a door can ask for, whether its kind,
 * state and provider offer it — `true`, or a sentence for a person saying why
 * not. Pure: the host knows the session's kind and state (Agent Nexus: its
 * launch record, the host, the chat's input lease) and passes them.
 */

import { hostedAnswerReason } from './act.js';

export type SessionKind = "hosted" | "chat" | "terminal" | "headless";
/** A chat, read from its lines (session.md § States). */
export type ChatState = "starting" | "idle" | "running" | "waiting" | "ended";
/** A session Nexus started, read from its launch record. */
export type LaunchStatus = "live" | "unknown" | "paused" | "interrupted" | "failed" | "ended";
export type WorkOp = "send" | "steer" | "answer" | "interrupt" | "end" | "review" | "set-model" | "set-mode";
export const WORK_OPS: readonly WorkOp[] = ["send", "steer", "answer", "interrupt", "end", "review", "set-model", "set-mode"];

export interface WorkFacts {
  key: string;
  kind: SessionKind;
  state: ChatState | LaunchStatus;
  /** `claude`, `codex`; any other agent speaks ACP. */
  provider: string;
  /** Asked by the chat's own window (default) or by a door outside it (CLI, SSH, Voice, MCP). */
  from?: "window" | "outside";
  /** A hosted session's input lease is held by someone else: who, as a person reads it. */
  leaseHeldBy?: string | null;
  /** A waiting chat's open request: an approval (default) or a question. A door outside can only skip a question. */
  waitingOn?: "approval" | "question";
}

export interface WhatWorks {
  v: 1;
  key: string;
  kind: SessionKind;
  state: ChatState | LaunchStatus;
  /** `true`: offered; a string: not offered, and why. */
  ops: Partial<Record<WorkOp, true | string>>;
}

type Ops = Record<WorkOp, true | string>;
const all = (why: string): Ops => Object.fromEntries(WORK_OPS.map((op) => [op, why])) as Ops;

function chatOps(f: WorkFacts): Ops {
  const agent = f.provider === "claude" ? "Claude" : f.provider === "codex" ? "Codex" : null;
  const acp = (op: string) => `${op} is not offered for ACP agents`;
  const answer = f.state === "waiting" ? true : "nothing is waiting for an answer";
  const interrupt = f.state === "running" || f.state === "waiting" ? true : "no turn is running";
  if (f.from === "outside") {
    const held = "held by the chat in Agent Nexus: only its window can do this";
    return { ...all(held), send: true, answer: f.state === "waiting" && f.waitingOn === "question" ? "a question can only be skipped from outside" : answer };
  }
  return {
    send: true,
    // Claude and ACP queue a steer like a send; Codex adds it to the running turn.
    steer: true,
    answer,
    interrupt,
    end: true,
    review: agent === "Codex" ? true : agent === "Claude" ? "Claude has no review command here" : acp("review"),
    "set-model": agent ? true : acp("set-model"),
    "set-mode": agent ? true : acp("set-mode"),
  };
}

export function whatWorks(f: WorkFacts): WhatWorks {
  const answer = (ops: Ops): WhatWorks => ({ v: 1, key: f.key, kind: f.kind, state: f.state, ops });
  if (f.state === "ended") return answer(all(`${f.key} has ended`));
  if (f.state === "failed") return answer(all(`${f.key} did not start`));
  if (f.state === "paused" || f.state === "interrupted") return answer(all(`${f.key} is not running; resume it first: agent-nexus run -r ${f.key}`));
  if (f.kind === "chat") return answer(chatOps(f));
  if (f.kind === "hosted") {
    const terminal = `a hosted session takes this in its terminal: agent-nexus host attach ${f.key}`;
    const held = f.leaseHeldBy ? `the input lease is held by ${f.leaseHeldBy}` : null;
    // Esc, while the window shows "esc to interrupt" (agent-nexus host interrupt); Antigravity shows no key.
    const interrupt = f.provider === "claude" || f.provider === "codex" ? (held ?? true) : `${f.provider} has no known interrupt key: ${terminal}`;
    return answer({ ...all(terminal), send: held ?? true, interrupt, answer: hostedAnswerReason(f.key), end: true });
  }
  if (f.kind === "terminal") return answer(all(`${f.key} runs in its own terminal; host it first: agent-nexus host adopt ${f.key}`));
  return answer(all(`a headless run takes no input while its turn runs; continue it afterwards: agent-nexus run -p <prompt> -r ${f.key}`));
}
