/** The chat view of one session (spec §10.8): its timeline over the bridge, the
 *  composer, and a one-line header with model, mode and what the last turn cost. */

import { useMemo, useRef, useState } from "react";

import { ChatTimeline, copyRows } from "./chat.js";
import { useCopySource } from "./copy-source.js";
import { useTurnStop } from "./turn-stop.js";
import { Composer, MODE_LABEL, type ImageOpen } from "./composer.js";
import { fold } from "./timeline.js";
import type { BridgeActions, BridgeState } from "./adapter/useBridge.js";
import { modelLabel } from "./model-label.js";
import { DropOverlay, useFileDrop, type Dropped } from "./file-drop.js";
import { ImageEditor } from "./image-editor/ImageEditor.js";
import { dataUrl } from "./image-editor/image-source.js";
import type { Attachment } from "./adapter/useBridge.js";
import { cn } from "../lib/utils.js";

/** Messages sent from this window with their images' data URLs; the timeline only counts images. */
interface Sent {
  text: string;
  shots: (string | null)[];
}

/** The sent message a user row is: the oldest one not yet matched with the same text and image count. Pure. */
export function matchSent(sent: readonly Sent[], taken: ReadonlySet<number>, row: { text: string; images: number }): number {
  return sent.findIndex((s, i) => !taken.has(i) && s.text.trim() === row.text.trim() && s.shots.length === row.images);
}

const secs = (ms: number | null) => (ms === null ? null : ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

/** The image open in the editor sub-view of a session. */
interface Editing {
  src: string;
  name: string;
  /** Where the editor keeps its marks while the session's tab is in the background. */
  draftKey: string;
}

/** What a composer chip's editor may do with its edited copy: only while that composer is still the one shown. */
interface ChipHooks {
  apply: (png: string) => void;
  send: (text: string, png: string) => void;
}

/** The editor open in each session, by session key. One ChatView is reused for every chat tab (and remounted
 *  when a tab comes back from the terminal or a page), so what is being edited belongs to the session, not to
 *  the component: switching tabs hides it with its marks kept, and the other session never sees or sends it. */
const openEditors = new Map<string, Editing>();
/** For tests: no editor left open from an earlier one. */
export const forgetOpenEditors = () => openEditors.clear();

/** Tells one image from another for its draft, without hashing megabytes of data URL. Pure. */
export const imageFingerprint = (src: string) => `${src.length}:${src.slice(-32)}`;

/** What the agent is told when the user skips its question. */
export const SKIPPED = "The user skipped this question in Agent Switch; go on without an answer or ask in the chat.";

export function ChatView({ b, sessionKey, findFiles, worktreeOf, stopKbd, title }: { /** The session's title, for the editor sub-view's "Back to …". */ title?: string; /** The stop key's label (keys.stopTurn). */ stopKbd?: string; b: BridgeState & BridgeActions; /** The chat's key before the agent names its own; says which agent asks. */ sessionKey?: string; findFiles?: (query: string) => Promise<string[]>; worktreeOf?: (agentId: string) => string | null }) {
  const agent = (b.session?.key ?? sessionKey ?? "").startsWith("codex/") ? "Codex" : "Claude";
  const f = useMemo(() => fold(b.events), [b.events]);
  const cost = useMemo(() => b.events.reduce((n, e) => (e.t === "turn.end" && e.costUsd ? n + e.costUsd : n), 0), [b.events]);
  const running = b.status === "ready" && b.turnOpen;
  // Copy conversation sits in the session's ⋯ menu (proposal C).
  // ⌘. (the window's stopTurn) stops this chat's turn from anywhere in the window, under the tab's key.
  useTurnStop(sessionKey ?? b.session?.key, running ? b.interrupt : null);
  useCopySource(b.session?.key ?? sessionKey, f.rows.length ? () => copyRows(f.rows, b.earlier ? () => b.allEvents().then((all) => fold(all).rows) : undefined) : null);
  // Files dropped anywhere in the chat become the composer's attachments.
  const zone = useRef<HTMLDivElement>(null);
  const attach = useRef<((d: Dropped) => void) | null>(null);
  const dropOver = useFileDrop(zone, (d) => attach.current?.(d));
  // Images this window sent, matched to their rows once they come back; a click opens one in the editor.
  const sent = useRef<Sent[]>([]);
  const byRow = useRef(new Map<string, number>());
  const send = (text: string, attachments: Attachment[], shots: (string | null)[]) => {
    if (shots.length) sent.current.push({ text, shots });
    b.send(text, attachments);
  };
  const imagesOf = (row: { id: string; text: string; images: number }) => {
    let i = byRow.current.get(row.id);
    if (i === undefined) {
      i = matchSent(sent.current, new Set(byRow.current.values()), row);
      if (i < 0) return undefined;
      byRow.current.set(row.id, i);
    }
    return sent.current[i]?.shots;
  };
  // An image opens as a sub-view of the tab, in place of the chat; the chat stays mounted underneath so the
  // composer keeps what was typed and attached.
  const owner = sessionKey ?? b.session?.key ?? "";
  const [, redraw] = useState(0);
  const editing = owner ? (openEditors.get(owner) ?? null) : null;
  const chipHooks = useRef(new Map<string, ChipHooks>());
  const sendRef = useRef(send);
  sendRef.current = send;
  const open = (e: Omit<Editing, "draftKey">, hooks?: ChipHooks) => {
    if (!owner) return;
    openEditors.set(owner, { ...e, draftKey: `${owner}#${imageFingerprint(e.src)}` });
    if (hooks) chipHooks.current.set(owner, hooks);
    else chipHooks.current.delete(owner);
    redraw((n) => n + 1);
  };
  const close = () => {
    openEditors.delete(owner);
    chipHooks.current.delete(owner);
    redraw((n) => n + 1);
  };
  const openSent = (src: string, n: number) => open({ src, name: `Image ${n}` });
  const openChip = (o: ImageOpen) => open({ src: o.src, name: o.name }, { apply: o.onApply, send: o.onSend });
  // Sent through this render's bridge: only the editor of the session shown here is ever rendered, so this is
  // that session's. A chip's editor sends through its composer (which also takes the chip off) while that
  // composer is mounted; after a remount the chip is gone, and the edited copy is sent as a new image.
  const hooks = chipHooks.current.get(owner);
  const sendEdited = (msg: string, png: string) => (hooks ? hooks.send(msg, png) : sendRef.current(msg, [{ image: { mediaType: "image/png", data: png } }], [dataUrl("image/png", png)]));
  const notice =
    b.status === "error" ? (
      <p role="alert" className="shrink-0 border-b border-ac-line bg-ac-alert-tint px-4 py-1.5 text-xs text-ac-alert-text">
        The chat could not start: {b.error}
      </p>
    ) : b.status === "closed" ? (
      <p role="status" className="shrink-0 border-b border-ac-line bg-ac-raise px-4 py-1.5 text-xs text-ac-muted">
        The chat ended. The session stays; open it again to continue.
      </p>
    ) : null;
  return (
    <div ref={zone} data-chat-drop="" className="relative flex min-h-0 flex-1 flex-col">
      {dropOver && !editing && <DropOverlay label="Drop to attach to the message" />}
      {editing && (
        <ImageEditor
          key={editing.draftKey}
          src={editing.src}
          name={editing.name}
          parentTitle={title ?? "chat"}
          draftKey={editing.draftKey}
          onBack={close}
          onApply={
            hooks
              ? (png) => {
                  hooks.apply(png);
                  close();
                }
              : undefined
          }
          onSend={
            b.status === "ready"
              ? (msg, png) => {
                  sendEdited(msg, png);
                  close();
                }
              : undefined
          }
        />
      )}
      <div data-chat-body="" aria-hidden={editing ? true : undefined} className={cn("min-h-0 flex-1 flex-col", editing ? "hidden" : "flex")}>
      <div className="flex h-7 shrink-0 items-center gap-2 border-b border-ac-line px-4 text-[11px] text-ac-muted">
        <span className="font-ac-mono" title={b.session?.model ?? undefined}>{modelLabel(b.session?.model) ?? "…"}</span>
        <span>·</span>
        <span>{MODE_LABEL[b.mode]}</span>
        {f.lastTurn && (
          <>
            <span>·</span>
            <span>last turn {secs(f.lastTurn.durationMs) ?? "—"}</span>
          </>
        )}
        {cost > 0 && (
          <>
            <span>·</span>
            <span title="What the turns in this window cost, as Claude reports it">${cost.toFixed(cost < 1 ? 3 : 2)}</span>
          </>
        )}
        <span className="ml-auto flex items-center gap-2">
          {b.status === "starting" && <span>Connecting…</span>}
        </span>
      </div>
      <ChatTimeline
        copyBar={false}
        events={b.events}
        notice={notice}
        agent={agent}
        earlier={b.earlier ? { prompts: b.earlier.prompts, load: b.loadEarlier, all: b.allEvents } : null}
        on={b.status === "ready" ? { approve: b.approve, deny: b.deny, answer: b.answer, skip: (id) => b.deny(id, SKIPPED), worktreeOf, stale: b.stale, imagesOf, openImage: openSent } : { worktreeOf, stale: b.stale, imagesOf, openImage: openSent, unanswerable: b.status === "starting" ? "Connecting…" : "This chat is not connected; open it again to answer." }}
      />
      <Composer
        running={running}
        queued={b.queued}
        mode={b.mode}
        onMode={b.setMode}
        onSend={send}
        onSteer={agent === "Codex" ? b.steer : undefined}
        onStop={b.interrupt}
        stopKbd={stopKbd}
        commands={b.session?.commands}
        findFiles={findFiles}
        disabled={b.status !== "ready"}
        nextPrompt={running ? null : b.suggestion}
        attachRef={attach}
        onOpenImage={openChip}
      />
      </div>
    </div>
  );
}
