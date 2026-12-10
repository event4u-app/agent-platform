/** A chat session's bridge, owned by the window (ADR-009): the history first
 *  (`timeline`), then the bridge's live events appended. The bridge holds the
 *  session's input lease, so this window is its only writer while it runs. */

import { useCallback, useEffect, useRef, useState } from "react";

import * as ipc from "../../ipc.js";
import type { AsEvent } from "../timeline.js";
import type { CarryMark } from "../../transforms.js";
import { errorLine, recordDebug } from "../../debug-log.js";
import { t } from "../../i18n/index.js";
import { compactRefusalText, refusalText } from "../clear-context.js";

export type BridgeStatus = "starting" | "ready" | "closed" | "error";

export interface BridgeState {
  events: AsEvent[];
  /** How many of `events` this bridge appended live: always the last `live` of them, since history only goes in front.
   *  Never counts a history line; 0 again when the bridge restarts. Voice reads only these (a question from history is never announced). */
  live: number;
  status: BridgeStatus;
  error: string | null;
  queued: number;
  /** The mode the chat runs in: as asked, then as the bridge reports it (an inherited one). */
  mode: ipc.ChatMode;
  /** What the agent reported: the real session key (a new chat gets one), model, slash commands. */
  session: { key: string; model: string | null; commands: string[] } | null;
  /** The loaded history starts at index `from`; `prompts` lie before it. Null when all of it is loaded. */
  earlier: { from: number; prompts: number } | null;
  /** Cards from the history: asked before this chat opened, so this bridge cannot answer them. */
  stale: ReadonlySet<string>;
  /** A turn this bridge started has not ended. Never read from the history: a transcript
   *  often has no record of a turn's end, so its last turn would look open forever. */
  turnOpen: boolean;
  /** The agent's guess at the next prompt (`--prompt-suggestions`): greyed in the input until a turn starts or something is sent. */
  suggestion?: string | null;
  /** The last clear this chat went through: the session it left, the successor it runs now, what was carried. The tab stays; only the key it runs changes. */
  cleared?: { from: string; key: string; carry?: CarryMark } | null;
  /** One line about a clear or compact the bridge did not do (refused, or the successor failed to start); the chat stays as it was. */
  notice?: { text: string; error: boolean } | null;
  /** Clips put in from outside (`clip paste --into`, clips C7) the composer has not taken yet, oldest first: it appends each and says so (`takeDrafts`); none is ever sent from here. */
  drafts?: Draft[];
  /** A clear started with nothing typed after it: the bridge waits for the first message (`clear-waiting`) until `session` or `clear-failed`. */
  clearWaiting?: boolean;
}

/** Text and clip images for the composer, numbered in arrival order. */
export interface Draft {
  seq: number;
  text: string;
  attachments: { path: string; name: string }[];
}

/** The `[{path, name}]` of a draft line; a malformed entry is dropped. Pure. */
function draftAttachments(v: unknown): { path: string; name: string }[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((a) => (a && typeof a === "object" && typeof (a as { path?: unknown }).path === "string" && typeof (a as { name?: unknown }).name === "string" ? [{ path: (a as { path: string }).path, name: (a as { name: string }).name }] : []));
}

export interface BridgeActions {
  /** `input`: how the text reached the composer when it was not typed (a dictation); only mode and seen go to the bridge. */
  /** Settles true once the message reached the chat, false when it did not (a stand-in chat may return nothing). */
  send: (text: string, attachments?: Attachment[], input?: { mode: "voice"; seen: boolean }) => void | Promise<boolean>;
  /** Sends like `send`, and settles with how many images the chat showed in that message once the bridge put it
   *  through (sent or sent on from its queue): 0 when the bridge refused it, the write failed, Stop dropped it from
   *  the queue, or the bridge ended. Absent on a stand-in chat. */
  deliver?: (text: string, attachments: Attachment[], input?: { mode: "voice"; seen: boolean }) => Promise<number>;
  /** A raw bridge command line (`clear`, `compact`); never text sent to the agent. The hook always offers it; optional so a stand-in chat without one still types. */
  command?: (c: object) => void;
  /** Add to the running turn (Codex steering); the bridge queues it where the agent cannot. */
  steer: (text: string) => void;
  /** Settles true once the command reached the chat, false when it did not (a stand-in chat may return nothing). */
  approve: (id: string, always: boolean) => void | Promise<boolean>;
  /** `message` tells the agent why (a skipped question says it was skipped). */
  deny: (id: string, message?: string) => void;
  answer: (id: string, answers: Record<string, string>) => void;
  interrupt: () => void;
  /** Codex: ask the agent to review the uncommitted changes. */
  review: () => void;
  setModel: (model: string) => void;
  setMode: (mode: ipc.ChatMode) => void;
  close: () => void;
  /** Read the turns before the loaded history and put them in front. */
  loadEarlier: () => Promise<void>;
  /** Every event of the conversation, reading what is not loaded. */
  allEvents: () => Promise<AsEvent[]>;
  /** Text the person put into this chat's composer from elsewhere in the window (a Space entry); never sent from here. */
  putDraft?: (text: string) => void;
  /** The composer put every draft up to `seq` into its text: they leave the queue, so a composer mounted later never puts them in again. */
  takeDrafts?: (seq: number) => void;
}

/** An attachment the bridge turns into a content block or a staged `@file`. */
export type Attachment = { image: { mediaType: string; data: string } } | { file: { name: string; data: string } } | { path: string };

/** One page of history: the newest one, or the one ending before index `before`; `all` reads from the start. */
export type HistoryPage = { events: AsEvent[]; from: number; earlierPrompts: number };

export interface BridgeDeps {
  open: typeof ipc.openBridge;
  history: (key: string, before?: number, all?: boolean) => Promise<HistoryPage>;
}

const realDeps: BridgeDeps = { open: ipc.openBridge, history: (k, before, all) => ipc.sessionTimeline(k, { before, ...(all ? { from: 0 } : {}) }) };

/** The ids of approval and question cards in `events`: from history they cannot be answered over a new bridge. Pure. */
export function cardIds(events: readonly AsEvent[]): string[] {
  return events.flatMap((e) => (e.t === "approval.requested" || e.t === "question.requested" ? [e.id] : []));
}

/** The indices of the live events appended since the count was `since`. Pure. */
export function liveIndices(length: number, live: number, since: number): number[] {
  const n = Math.min(Math.max(0, live - since), length);
  return Array.from({ length: n }, (_, i) => length - n + i);
}

/** Parse one bridge output line. Pure. */
/** A mode the chat can show and run, or null. Pure. */
export function asChatMode(m: unknown): ipc.ChatMode | null {
  if (m === "manual") return "default";
  return (ipc.CHAT_MODES as readonly unknown[]).includes(m) ? (m as ipc.ChatMode) : null;
}

/** What the mode picker shows before the bridge reports: an inherited mode reads as the default until then. */
function shownMode(m: ipc.BridgeSpec["mode"] | undefined): ipc.ChatMode {
  return asChatMode(m) ?? "default";
}

/** The carry a successor announces, or undefined when it is not a well-formed mark. Pure. */
function carryMark(v: unknown): CarryMark | undefined {
  if (!v || typeof v !== "object") return undefined;
  const c = v as { kind?: unknown; pins?: unknown; automatic?: unknown };
  if (c.kind !== "handoff" && c.kind !== "note" && c.kind !== "none") return undefined;
  return { kind: c.kind, ...(typeof c.pins === "number" ? { pins: c.pins } : {}), ...(c.automatic === true ? { automatic: true } : {}) };
}

export function bridgeLine(line: string): { event?: AsEvent; bridge?: { kind: string; message?: string; count?: number; mode?: string; key?: string; model?: string | null; commands?: string[]; text?: string; clearedFrom?: string; carry?: CarryMark; reason?: string; attachments?: { path: string; name: string }[] } } {
  try {
    const o = JSON.parse(line) as { event?: AsEvent; bridge?: string; message?: string; count?: number; mode?: string; key?: string; model?: string | null; commands?: unknown; text?: unknown; clearedFrom?: unknown; carry?: unknown; reason?: unknown; attachments?: unknown };
    if (o.event) return { event: o.event };
    if (typeof o.bridge === "string") {
      const commands = Array.isArray(o.commands) ? o.commands.filter((c): c is string => typeof c === "string") : undefined;
      return { bridge: { kind: o.bridge, message: o.message, count: o.count, mode: o.mode, key: o.key, model: o.model, commands, ...(typeof o.text === "string" ? { text: o.text } : {}), ...(typeof o.reason === "string" ? { reason: o.reason } : {}), ...(typeof o.clearedFrom === "string" ? { clearedFrom: o.clearedFrom } : {}), ...(carryMark(o.carry) ? { carry: carryMark(o.carry)! } : {}), ...(o.bridge === "draft" ? { attachments: draftAttachments(o.attachments) } : {}) } };
    }
  } catch {
    /* the bridge only writes JSON; anything else is not ours */
  }
  return {};
}

/** A bridge error: before the chat is up it is why it could not start; after, it goes into the
 *  conversation where it happened (an answer the agent did not take), so it is never silent. Pure. */
export function failed(p: BridgeState, message: string): BridgeState {
  if (p.status === "starting") return { ...p, error: message, status: "error" };
  return p.status === "ready" ? { ...p, error: message, events: [...p.events, { t: "error", message }], live: p.live + 1 } : { ...p, error: message };
}

/** `next` is `p.events` with lines added at the end: the live count follows. Pure. */
const appended = (p: BridgeState, next: AsEvent[]) => ({ events: next, live: p.live + next.length - p.events.length });

/** The id the CLI's timeline gives the divider of the clear that started `key` (timeline/chain.ts): live and re-read rows meet on it. */
const clearedId = (key: string) => `cleared:${key}`;

/** The live divider of a clear: the one row the CLI would draw for it, added once. Pure. */
export function withClearedNotice(events: readonly AsEvent[], key: string, carry?: CarryMark): AsEvent[] {
  if (events.some((e) => e.t === "notice" && e.id === clearedId(key))) return [...events];
  return [...events, { t: "notice", id: clearedId(key), kind: "cleared", text: "", ...(carry ? { carry } : {}) }];
}

export function useBridge(spec: ipc.BridgeSpec | null, deps: BridgeDeps = realDeps): BridgeState & BridgeActions {
  const [s, set] = useState<BridgeState>({ events: [], live: 0, status: "starting", error: null, queued: 0, mode: shownMode(spec?.mode), session: null, earlier: null, stale: new Set(), turnOpen: false, suggestion: null, cleared: null, notice: null, drafts: [] });
  const draftSeq = useRef(0);
  const proc = useRef<ipc.BridgeProcess | null>(null);
  const specKey = spec ? JSON.stringify(spec) : null;
  /** Every message written to the bridge and not yet shown, oldest first: the bridge answers them in order, each
   *  with the user message it shows (sent now or from its queue) or with an error line (refused). An error line
   *  that answered another command settles the oldest with 0 too: wrong only towards "not shown". */
  const waiting = useRef<((images: number) => void)[]>([]);
  /** The bridge's last queue length: Stop drops that many of the newest waiting messages. */
  const queuedNow = useRef(0);
  const settle = (images: number) => waiting.current.shift()?.(images);
  const settleAll = () => {
    for (const w of waiting.current.splice(0)) w(0);
  };

  useEffect(() => {
    if (!spec) return;
    let alive = true;
    settleAll();
    queuedNow.current = 0;
    set({ events: [], live: 0, status: "starting", error: null, queued: 0, mode: shownMode(spec.mode), session: null, earlier: null, stale: new Set(), turnOpen: false, suggestion: null, cleared: null, notice: null, drafts: [] });
    const onLine = (line: string) => {
      if (!alive) return;
      const r = bridgeLine(line);
      if (r.event) {
        const t = r.event.t;
        if (r.event.t === "message" && r.event.role === "user") settle(r.event.images ?? 0);
        // Before `ready` a bridge only replays what already happened (Codex `thread/read`, ACP `session/load`):
        // shown, but never live, never a running turn, and its cards cannot be answered over this bridge.
        set((p) =>
          p.status !== "ready"
            ? { ...p, events: [...p.events, r.event!], stale: new Set([...p.stale, ...cardIds([r.event!])]) }
            : { ...p, events: [...p.events, r.event!], live: p.live + 1, turnOpen: t === "turn" ? true : t === "turn.end" ? false : p.turnOpen, suggestion: t === "turn" ? null : p.suggestion },
        );
      }
      else if (r.bridge?.kind === "ready") set((p) => ({ ...p, status: "ready", mode: asChatMode(r.bridge!.mode) ?? p.mode }));
      // A clip from outside the window: into the composer, never sent from here; the notice says where it came from.
      // Queued, never one slot: two drafts in the same batch both reach the composer.
      else if (r.bridge?.kind === "draft") {
        const draft: Draft = { seq: ++draftSeq.current, text: r.bridge.text ?? "", attachments: r.bridge.attachments ?? [] };
        set((p) => ({ ...p, drafts: [...(p.drafts ?? []), draft], notice: { text: t("clips.draft.in"), error: false } }));
      }
      else if (r.bridge?.kind === "suggestion") set((p) => ({ ...p, suggestion: r.bridge!.text?.trim() ? r.bridge!.text! : null }));
      else if (r.bridge?.kind === "queued") (queuedNow.current = r.bridge.count ?? 0), set((p) => ({ ...p, queued: r.bridge!.count ?? 0 }));
      // The agent says which mode it really runs in (`manual` is the chat's `default`).
      else if (r.bridge?.kind === "session" && r.bridge.key) set((p) => ({ ...p, mode: asChatMode(r.bridge!.mode) ?? p.mode, session: { key: r.bridge!.key!, model: r.bridge!.model ?? null, commands: r.bridge!.commands ?? [] }, clearWaiting: false, ...(r.bridge!.clearedFrom ? { notice: null, ...appended(p, withClearedNotice(p.events, r.bridge!.key!, r.bridge!.carry)), cleared: { from: r.bridge!.clearedFrom, key: r.bridge!.key!, ...(r.bridge!.carry ? { carry: r.bridge!.carry } : {}) } } : {}) }));
      // A refused or failed clear leaves the chat on its session; it only says so (AC4).
      else if (r.bridge?.kind === "clear-refused") set((p) => ({ ...p, notice: { text: refusalText(r.bridge!.reason ?? ""), error: false } }));
      else if (r.bridge?.kind === "compact-refused") set((p) => ({ ...p, notice: { text: compactRefusalText(r.bridge!.reason ?? ""), error: false } }));
      else if (r.bridge?.kind === "clear-waiting") set((p) => ({ ...p, clearWaiting: true }));
      else if (r.bridge?.kind === "clear-failed") set((p) => ({ ...p, clearWaiting: false, notice: { text: t("clearctx.dialog.failed", { reason: r.bridge!.message ?? "" }), error: true } }));
      else if (r.bridge?.kind === "error") settle(0), set((p) => failed(p, r.bridge!.message ?? t("sessions.chat.bridgeError")));
      else if (r.bridge?.kind === "exit") settleAll(), set((p) => ({ ...p, status: p.status === "error" ? "error" : "closed", turnOpen: false, clearWaiting: false }));
    };
    (async () => {
      // History first, so the live events continue it.
      const none: HistoryPage = { events: [], from: 0, earlierPrompts: 0 };
      const h = "key" in spec ? await deps.history(spec.key).catch(() => none) : none;
      if (!alive) return;
      set((p) => ({ ...p, events: [...h.events, ...p.events], earlier: h.from > 0 ? { from: h.from, prompts: h.earlierPrompts } : null, stale: new Set([...p.stale, ...cardIds(h.events)]) }));
      const child = await deps.open(spec, onLine, (code, stderr) => {
        // A bridge that failed (exit code) is in the debug log with why; a closed chat ends with 0.
        if (code !== 0) recordDebug({ kind: "bridge", what: "chat process ended", key: "key" in spec ? spec.key : undefined, ok: false, error: errorLine(stderr), detail: { code: code ?? "signal" } });
        if (alive) settleAll(), set((p) => ({ ...p, status: p.status === "error" ? "error" : "closed", turnOpen: false, clearWaiting: false }));
      });
      // Closed while it was starting: nobody would ever close this bridge, and it would hold the session.
      if (!alive) return void child.send({ cmd: "close" }).catch(() => {});
      proc.current = child;
    })().catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      recordDebug({ kind: "bridge", what: "chat did not start", key: "key" in spec ? spec.key : undefined, ok: false, error: message });
      if (alive) set((p) => ({ ...p, status: "error", error: message }));
    });
    return () => {
      alive = false;
      settleAll();
      void proc.current?.send({ cmd: "close" }).catch(() => {});
      proc.current = null;
    };
    // specKey is the spec's identity; the object itself changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specKey, deps]);

  /** One command to the bridge; settles true once it reached the chat, false (with the error shown) when it did not. */
  const post = useCallback(
    (c: object): Promise<boolean> =>
      proc.current
        ? proc.current.send(c).then(
            () => true,
            (e: unknown) => {
              const message = e instanceof Error ? e.message : String(e);
              // What was sent stays out: only the command's name and why it did not reach the chat.
              recordDebug({ kind: "bridge", what: `${String((c as { cmd?: unknown }).cmd ?? "command")} did not reach the chat`, ok: false, error: message });
              set((p) => failed(p, message));
              return false;
            },
          )
        : Promise.resolve(false),
    [],
  );
  // Every action but a message and an approve is fire-and-forget: it returns nothing, so a caller never holds a promise by accident.
  const send = useCallback((c: object): void => void post(c), [post]);
  /** A message (or a steer, which the bridge shows as one): waits in line for the user message it becomes. */
  const message = (c: object, shown: (images: number) => void = () => {}): Promise<boolean> => {
    const w = (n: number) => shown(n);
    waiting.current.push(w);
    return post(c).then((ok) => {
      if (!ok) {
        const i = waiting.current.indexOf(w);
        if (i >= 0) waiting.current.splice(i, 1);
        shown(0);
      }
      return ok;
    });
  };
  const sendCmd = (text: string, attachments?: Attachment[], input?: { mode: "voice"; seen: boolean }) => ({ cmd: "send", text, ...(attachments?.length ? { attachments } : {}), ...(input ? { input: { mode: input.mode, seen: input.seen } } : {}) });
  // A send leaves a pending-clear note alone: a first send the bridge rejects keeps waiting; the successor's session clears it (3.6).
  const fresh = () => set((p) => (p.suggestion || p.notice ? { ...p, suggestion: null, notice: null } : p));
  return {
    ...s,
    command: (c) => (set((p) => (p.notice ? { ...p, notice: null } : p)), send(c)),
    send: (text, attachments, input) => (fresh(), message(sendCmd(text, attachments, input))),
    deliver: (text, attachments, input) => (fresh(), new Promise<number>((shown) => void message(sendCmd(text, attachments, input), shown))),
    steer: (text) => void message({ cmd: "steer", text }),
    // Voice reads whether it reached the chat (3.7): an allow-once that did not is never said to be allowed.
    approve: (id, always) => post({ cmd: "approve", id, always }),
    deny: (id, message) => send({ cmd: "deny", id, ...(message ? { message } : {}) }),
    answer: (id, answers) => send({ cmd: "answer", id, answers }),
    // The bridge empties its queue: the newest waiting messages it held are never shown.
    interrupt: () => {
      for (const w of waiting.current.splice(Math.max(0, waiting.current.length - queuedNow.current))) w(0);
      queuedNow.current = 0;
      send({ cmd: "interrupt" });
    },
    review: () => send({ cmd: "review", target: "uncommitted" }),
    setModel: (model) => send({ cmd: "set-model", model }),
    setMode: (mode) => (set((p) => ({ ...p, mode })), send({ cmd: "set-mode", mode })),
    // The person closed the chat: the launch record ends as closed, not paused. An unmount (the app quitting) sends a plain close.
    close: () => send({ cmd: "close", reason: "user" }),
    loadEarlier: async () => {
      const at = s.earlier;
      if (!spec || !("key" in spec) || !at) return;
      const h = await deps.history(spec.key, at.from);
      // Live events only ever append, so the history page goes in front of everything loaded.
      set((p) => (p.earlier?.from === at.from ? { ...p, events: [...h.events, ...p.events], earlier: h.from > 0 ? { from: h.from, prompts: h.earlierPrompts } : null, stale: new Set([...p.stale, ...cardIds(h.events)]) } : p));
    },
    // A Space entry the person gave this chat (Space › Give to session): into the composer like a clip, never sent from here.
    putDraft: (text) => set((p) => ({ ...p, drafts: [...(p.drafts ?? []), { seq: ++draftSeq.current, text, attachments: [] }], notice: { text: t("space.give.notice"), error: false } })),
    takeDrafts: (seq) => set((p) => (p.drafts?.some((d) => d.seq <= seq) ? { ...p, drafts: p.drafts.filter((d) => d.seq > seq) } : p)),
    allEvents: async () => {
      if (!spec || !("key" in spec) || !s.earlier) return s.events;
      const h = await deps.history(spec.key, s.earlier.from, true);
      // The CLI's re-read already carries the dividers of the clears: the live copy of one goes.
      const seen = new Set(h.events.flatMap((e) => (e.t === "notice" && e.kind === "cleared" ? [e.id] : [])));
      return [...h.events, ...s.events.filter((e) => !(e.t === "notice" && e.kind === "cleared" && seen.has(e.id)))];
    },
  };
}
