/**
 * Clear context and compact from the window (road-to-a-window-that-keeps-its-conversation
 * 3.2–3.4, 4.4, 5.2). The composer, the context chip, the hint strip and the auto-clear
 * setting all end here: one gate (what is open), one sentence per refusal, one run.
 *
 * A chat's bridge is owned by the chat view; it publishes a handle here, and the chip,
 * the dialog and the hint strip (which sit outside the chat view) read it by session key.
 * Nothing in this file stores text: pins are references the CLI keeps.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import * as ipc from "../ipc.js";
import { t } from "../i18n/index.js";
import { getAutoClearContext } from "../settings-store.js";
import type { SessionCache } from "../transforms.js";
import { CONTEXT_HINT_MIN_TOKENS, CONTEXT_HINT_PCT, clearsContext } from "./hints.js";
import { fold, type AsEvent } from "./timeline.js";

/** Why a clear or compact is refused; the bridge reports the same words (`clear-refused`). */
export type ClearReason = "turn" | "approval" | "question" | "queued" | "subagents" | "lease";

/** What is open in a chat right now: anything here means the agent is not at rest. */
export interface OpenWork {
  turn: boolean;
  approval: boolean;
  question: boolean;
  queued: number;
  subagents: number;
  /** The input lease is held somewhere else (another window or a terminal types into the session). */
  lease?: boolean;
}

/** The first thing that is open, in the order the bridge checks it; null when the agent is at rest. Pure. */
export function refusalOf(w: OpenWork): ClearReason | null {
  if (w.turn) return "turn";
  if (w.approval) return "approval";
  if (w.question) return "question";
  if (w.queued > 0) return "queued";
  if (w.subagents > 0) return "subagents";
  if (w.lease) return "lease";
  return null;
}

/** The one sentence a refusal says. A reason this window does not know still gets a sentence. */
export function refusalText(reason: string): string {
  const known: readonly string[] = ["turn", "approval", "question", "queued", "subagents", "lease"];
  return t(known.includes(reason) ? (`clearctx.refused.${reason}` as "clearctx.refused.turn") : "clearctx.refused.other");
}

/** The sentence for a compact the bridge refused (`compact-refused`); a reason this window does not know still gets one. */
export function compactRefusalText(reason: string): string {
  const known: readonly string[] = ["turn", "approval", "question", "queued", "subagents", "lease", "unsupported"];
  return t(known.includes(reason) ? (`clearctx.compactRefused.${reason}` as "clearctx.compactRefused.turn") : "clearctx.compactRefused.other");
}

/** The action a typed line asks for: exactly `/clear` or `/compact`, nothing after it. Pure. */
export function slashAction(text: string): "clear" | "compact" | null {
  const m = /^\/(clear|compact)\s*$/i.exec(text.trim());
  return m ? (m[1]!.toLowerCase() as "clear" | "compact") : null;
}

/** What is open, read from a chat's events and bridge state. Cards asked before the chat opened (`stale`) wait for nobody. Pure. */
export function openWorkOf(events: readonly AsEvent[], b: { turnOpen: boolean; queued: number; stale?: ReadonlySet<string>; lease?: boolean }): OpenWork {
  const rows = fold(events).rows;
  const live = (id: string) => !b.stale?.has(id);
  return {
    turn: b.turnOpen,
    approval: rows.some((r) => r.k === "approval" && r.resolved === null && live(r.id)),
    question: rows.some((r) => r.k === "question" && r.resolved === null && live(r.id)),
    queued: b.queued,
    subagents: rows.filter((r) => r.k === "subagent" && r.state === "running").length,
    ...(b.lease ? { lease: true } : {}),
  };
}

// ---------- auto-clear (5.2) ----------

export interface AutoClearSession {
  tool?: string;
  contextPct: number | null;
  contextTokens?: number | null;
  cache?: SessionCache | null;
  work: OpenWork;
}

/** The cache is cold: reported cold, or warm only till a time that has passed. Pure. */
export function cacheIsCold(c: SessionCache | null | undefined, now: number): boolean {
  if (!c) return false;
  if (c.state === "cold") return true;
  return c.state === "warm" && !!c.expiresAt && Date.parse(c.expiresAt) <= now;
}

/**
 * Whether the window clears this chat on its own now: the global setting is on, the cache is cold, the context is above
 * the hint threshold and nothing is open (the same gate a click meets). Claude chats only. Pure.
 */
/** The chats the global setting may clear on its own: Claude's, where 5.2 was decided; a Codex chat is cleared only by a person. */
const AUTO_CLEARS: readonly string[] = ["claude"];

export function autoClearDue(setting: boolean, s: AutoClearSession, now: number): boolean {
  if (!setting || !clearsContext(s.tool) || !AUTO_CLEARS.includes(s.tool ?? "")) return false;
  if (!cacheIsCold(s.cache, now)) return false;
  if ((s.contextPct ?? 0) < CONTEXT_HINT_PCT || (s.contextTokens ?? 0) < CONTEXT_HINT_MIN_TOKENS) return false;
  return refusalOf(s.work) === null;
}

// ---------- pins (4.4) ----------

/** The pins with `fits` filled in: where the CLI did not say, they fit in the order they were pinned until the budget is used. Pure. */
export function pinsWithFit(plan: Pick<ipc.CarryPlan, "pins" | "budget">): ipc.CarryPin[] {
  let used = 0;
  return plan.pins.map((p) => {
    if (p.missing) return { ...p, fits: false };
    if (typeof p.fits === "boolean") return p;
    const fits = used + p.tokens <= plan.budget.tokens;
    if (fits) used += p.tokens;
    return { ...p, fits };
  });
}

// ---------- the chat's handle, published by the chat view ----------

/** What the chip, the dialog and the hint strip need of a running chat. */
export interface ChatHandle {
  ready: boolean;
  work: OpenWork;
  /** Writes one command line to the chat's bridge. */
  command: (cmd: object) => void;
}

const handles = new Map<string, ChatHandle>();
const watchers = new Set<() => void>();
const notify = () => watchers.forEach((w) => w());
const subscribe = (w: () => void) => (watchers.add(w), () => void watchers.delete(w));

const sameWork = (a: OpenWork, b: OpenWork) => a.turn === b.turn && a.approval === b.approval && a.question === b.question && a.queued === b.queued && a.subagents === b.subagents && !!a.lease === !!b.lease;

/** The chat view's one call: `null` withdraws the handle. An unchanged handle does not wake the readers. */
export function publishChat(key: string, h: ChatHandle | null): void {
  const cur = handles.get(key);
  if (!h) return void (cur && (handles.delete(key), notify()));
  if (cur && cur.ready === h.ready && cur.command === h.command && sameWork(cur.work, h.work)) return;
  handles.set(key, h);
  notify();
}

/** The handle of the chat open for `key` right now, or null; for callers outside a render. */
export const chatHandleOf = (key: string): ChatHandle | null => handles.get(key) ?? null;

/** The handle of the chat open for `key`, or null (no chat bridge: a terminal, or not open). */
export function useChatHandle(key: string): ChatHandle | null {
  return useSyncExternalStore(subscribe, () => handles.get(key) ?? null, () => null);
}

/** For tests: no handle left from an earlier one. */
export const forgetChats = () => (handles.clear(), notify());

/** Publishes a chat's handle for as long as it is mounted (the chat view calls it). */
export function usePublishChat(key: string | undefined, h: { ready: boolean; work: OpenWork; command?: (cmd: object) => void }): void {
  const command = useRef<(cmd: object) => void>(() => {});
  command.current = h.command ?? (() => {});
  const stable = useCallback((cmd: object) => command.current(cmd), []);
  const enabled = !!key && !!h.command;
  const { ready, work } = h;
  useEffect(() => {
    if (!key || !enabled) return;
    publishChat(key, { ready, work, command: stable });
  }, [key, enabled, ready, work.turn, work.approval, work.question, work.queued, work.subagents, work.lease, stable]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => (key ? () => publishChat(key, null) : undefined), [key]);
}

// ---------- the dialog's request ----------

let dialogKey: string | null = null;
const dialogWatchers = new Set<() => void>();
const dialogSet = (k: string | null) => ((dialogKey = k), dialogWatchers.forEach((w) => w()));

/** Opens the "Clear context" dialog of the session `key` (the chip, the hint strip and `/clear` all come here). */
export const requestClearDialog = (key: string) => dialogSet(key);
export const closeClearDialog = () => dialogSet(null);
/** The session whose dialog is open, or null. */
export function useClearDialog(): string | null {
  return useSyncExternalStore((w) => (dialogWatchers.add(w), () => void dialogWatchers.delete(w)), () => dialogKey, () => null);
}

// ---------- running it ----------

/** Compact the chat now. The gate answers first; the sentence it returns is what the person sees. */
export function runCompact(h: ChatHandle): string | null {
  const why = refusalOf(h.work);
  if (why) return refusalText(why);
  h.command({ cmd: "compact" });
  return null;
}

/**
 * Clear the chat: prepares what is carried (the CLI does the side effects the kind needs), then hands the bridge its
 * command. A clear is never queued: the gate is read again here, after the prepare, and a refusal sends nothing.
 */
export async function runClear(key: string, h: ChatHandle, kind: ipc.CarryKind, opts: { automatic?: boolean; /** Read right before sending: false drops the clear. */ stillWanted?: () => boolean } = {}): Promise<string | null> {
  const before = refusalOf(h.work);
  if (before) return refusalText(before);
  const carry = await ipc.carryPrepare(key, kind);
  // The prepare was async: what the chat does now is what counts, not the handle the call started with.
  const current = chatHandleOf(key) ?? h;
  const now = refusalOf(current.work);
  if (now) return refusalText(now);
  if (opts.stillWanted && !opts.stillWanted()) return null;
  current.command({ cmd: "clear", carry: { ...carry, ...(opts.automatic ? { automatic: true } : {}) } });
  return null;
}

/** The sentence for `/clear` or `/compact` typed in the composer: null when it ran (or opened the dialog), else why not. */
export function runSlash(key: string, name: "clear" | "compact", h: ChatHandle | null): string | null {
  if (!h || !h.ready) return t("clearctx.refused.notReady");
  const why = refusalOf(h.work);
  if (why) return refusalText(why);
  if (name === "compact") return runCompact(h);
  requestClearDialog(key);
  return null;
}

/**
 * The chip's and the hint's entry: a chat opens its dialog (clear) or compacts at once; a hosted terminal session falls
 * back to `terminal` (the terminal sheet). Returns the refusal sentence, if any.
 */
export function contextAction(key: string, kind: "clear" | "compact", h: ChatHandle | null, terminal?: (kind: "clear" | "compact") => void): string | null {
  if (kind === "clear") return (requestClearDialog(key), null);
  if (h) return runCompact(h);
  terminal?.(kind);
  return null;
}

/** Clears the chat on its own while the global setting is on and the session is due (5.2). Mounted once per session bar. */
export function useAutoClear(s: { key: string; tool?: string; contextPct: number | null; contextTokens?: number | null; cache?: SessionCache | null }): void {
  const h = useChatHandle(s.key);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!getAutoClearContext()) return;
    const id = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(id);
  }, []);
  // Armed again once the session is no longer due: a clear takes a moment to show in the numbers, and must not fire twice.
  const fired = useRef(false);
  const work = h?.work;
  useEffect(() => {
    if (!h?.ready || !work) return void (fired.current = false);
    const due = autoClearDue(getAutoClearContext(), { tool: s.tool, contextPct: s.contextPct, contextTokens: s.contextTokens, cache: s.cache, work }, now);
    if (!due) return void (fired.current = false);
    if (fired.current) return;
    fired.current = true;
    void ipc
      .carryPlan(s.key)
      .then((p) => runClear(s.key, h, p.chosen, { automatic: true, stillWanted: () => getAutoClearContext() }))
      .catch(() => {});
    // The numbers and the handle decide; `h` itself is stable while the chat is.
  }, [h, work, s.key, s.tool, s.contextPct, s.contextTokens, s.cache, now]);
}

// ---------- pins hook ----------

/** The pinned message ids of the conversation `key` and a toggle; reads the CLI, stores nothing. */
export function usePins(key: string | null | undefined): {
  pinned: ReadonlySet<string>;
  toggle: (messageId: string, part?: string) => void;
  /** True once the CLI answered a read of the pins; false until then and once it said it has no `pin`/`pins` (older-cli.ts): no pin is offered. */
  available: boolean;
} {
  const [pinned, setPinned] = useState<ReadonlySet<string>>(new Set());
  const [available, setAvailable] = useState(false);
  // The conversation shown now: an answer for an earlier one (a tab switch while it ran) changes nothing.
  const current = useRef(key);
  current.current = key;
  useEffect(() => {
    setPinned(new Set());
    setAvailable(false);
    if (!key) return;
    let live = true;
    ipc.listPins(key).then(
      (p) => {
        if (!live) return;
        setPinned(new Set(p.map((x) => x.id)));
        setAvailable(true);
      },
      (e: unknown) => {
        if (live && e instanceof ipc.CliLacksCommand) setAvailable(false);
      },
    );
    return () => {
      live = false;
    };
  }, [key]);
  const toggle = useCallback(
    (id: string, part?: string) => {
      if (!key || !available) return;
      const mine = () => current.current === key;
      const on = !pinned.has(id);
      // Optimistic, and read back from the CLI whatever it answered: a refused pin does not stay drawn.
      setPinned((p) => new Set(on ? [...p, id] : [...p].filter((x) => x !== id)));
      // A CLI without the command cannot store it: what was drawn is taken back, and no pin is offered again.
      const lacking = () => {
        if (!mine()) return;
        setAvailable(false);
        setPinned((p) => new Set(on ? [...p].filter((x) => x !== id) : [...p, id]));
      };
      void ipc
        .pinMessage(part ?? key, id, on)
        .then(
          () => true,
          (e: unknown) => !(e instanceof ipc.CliLacksCommand) || (lacking(), false),
        )
        .then((went) => (went && mine() ? ipc.listPins(key) : null))
        .then(
          (p) => {
            if (!p || !mine()) return;
            setPinned(new Set(p.map((x) => x.id)));
            setAvailable(true);
          },
          (e: unknown) => {
            if (e instanceof ipc.CliLacksCommand) lacking();
          },
        );
    },
    [key, pinned, available],
  );
  return { pinned, toggle, available };
}
