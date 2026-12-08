/** The chat view of one session (spec §10.8): its timeline over the bridge and the composer. No header line of
 *  its own: model and mode are shown elsewhere in the view, and cost is wrong on a subscription (owner, 2026-11-30). */

import type { VoiceInput } from "../voice/autosend.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ChatTimeline, copyRows } from "./chat.js";
import { LinkScope } from "./markdown/link-menu.js";
import { runCommandPrompt } from "./bang-commands.js";
import { useCopySource } from "./copy-source.js";
import { useTurnStop } from "./turn-stop.js";
import { BrakeBar, type Brake } from "./brake.js";
import { Composer, type ImageOpen } from "./composer.js";
import { fold } from "./timeline.js";
import { openWorkOf, runSlash, usePins, usePublishChat, type ChatHandle } from "./clear-context.js";
import type { BridgeActions, BridgeState } from "./adapter/useBridge.js";
import { ClearWaitingNote } from "./clear-waiting.js";
import { DropOverlay, useFileDrop, type Dropped } from "./file-drop.js";
import { ImageEditor } from "./image-editor/ImageEditor.js";
import { dataUrl } from "./image-editor/image-source.js";
import type { Attachment } from "./adapter/useBridge.js";

import { cn } from "../lib/utils.js";
import { imagesIn, shotSent } from "./shot-link.js";
import * as ipc from "../ipc.js";

/** Messages sent from this window with their images' data URLs; the timeline only counts images. */
interface Sent {
  text: string;
  shots: (string | null)[];
}

/** The sent message a user row is: the oldest one not yet matched with the same text and image count. Pure. */
export function matchSent(sent: readonly Sent[], taken: ReadonlySet<number>, row: { text: string; images: number }): number {
  return sent.findIndex((s, i) => !taken.has(i) && s.text.trim() === row.text.trim() && s.shots.length === row.images);
}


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

/** Images of history messages read from transcripts, by session, message and index; the oldest go first, since each
 *  can be megabytes. A failed read stays null until the window reloads rather than being asked again on every scroll. */
const historyImages = new Map<string, Promise<string | null>>();
const HISTORY_IMAGES_KEPT = 48;
/** For tests: nothing read by an earlier one. */
export const forgetHistoryImages = () => historyImages.clear();

/** Image `index` of message `id` of session `key`, read once. */
export function historyImage(read: (key: string, id: string, index: number) => Promise<string>, key: string, id: string, index: number): Promise<string | null> {
  const k = `${key}#${id}#${index}`;
  let p = historyImages.get(k);
  if (!p) {
    p = read(key, id, index).catch(() => null);
    historyImages.set(k, p);
    while (historyImages.size > HISTORY_IMAGES_KEPT) historyImages.delete(historyImages.keys().next().value as string);
  }
  return p;
}

/** What the agent is told when the user skips its question. */
export const SKIPPED = "The user skipped this question in Agent Nexus; go on without an answer or ask in the chat.";

export function ChatView({ b, sessionKey, tab, findFiles, worktreeOf, stopKbd, title, brake = null, readImage = ipc.timelineImage }: { /** The chat tab this view shows: it stays when a new chat gets its agent's own key. The composer's draft (text, attachments) belongs to it; absent: the session key. */ tab?: string; /** The protection brake on the session's account: a bar says so, and sending waits for another account. */ brake?: Brake | null; /** Reads one image of a history message from the transcript. */ readImage?: typeof ipc.timelineImage; /** The session's title, for the editor sub-view's "Back to …". */ title?: string; /** The stop key's label (keys.stopTurn). */ stopKbd?: string; b: BridgeState & BridgeActions; /** The chat's key before the agent names its own; says which agent asks. */ sessionKey?: string; findFiles?: (query: string) => Promise<string[]>; worktreeOf?: (agentId: string) => string | null }) {
  const agent = (b.session?.key ?? sessionKey ?? "").startsWith("codex/") ? "Codex" : "Claude";
  const f = useMemo(() => fold(b.events), [b.events]);
  const running = b.status === "ready" && b.turnOpen;
  // Clear context and compact (3.2–3.4): the session bar's chip, its dialog and the hint strip read this chat's state by key.
  const chatKey = sessionKey ?? b.session?.key;
  const work = useMemo(() => openWorkOf(b.events, { turnOpen: b.turnOpen, queued: b.queued, stale: b.stale }), [b.events, b.turnOpen, b.queued, b.stale]);
  // Absent only for a stand-in chat that cannot take the line: then /clear stays text and nothing is published.
  const command = b.command;
  usePublishChat(chatKey, { ready: b.status === "ready", work, command });
  // A new chat is also known by the key its agent names.
  usePublishChat(b.session?.key && b.session.key !== chatKey ? b.session.key : undefined, { ready: b.status === "ready", work, command });
  const handle: ChatHandle | null = command ? { ready: b.status === "ready", work, command } : null;
  const pins = usePins(agent === "Claude" ? (b.session?.key ?? chatKey) : null);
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
  const send = (text: string, attachments: Attachment[], shots: (string | null)[], input?: VoiceInput) => {
    if (shots.length) sent.current.push({ text, shots });
    // A message that may carry a picture waits for the bridge to say how many images the chat showed (review M4).
    const done = b.deliver && imagesIn(attachments, true) ? b.deliver(text, attachments, input) : input ? b.send(text, attachments, input) : b.send(text, attachments);
    // Answers a screenshot request this composer is linked to, once the image reached the chat (9.2).
    shotSent([sessionKey, b.session?.key], attachments, done);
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
  // Only a session with a transcript has history to read; a new chat's key is not one yet.
  const historyKey = b.session?.key ?? null;
  const loadImage = useCallback((id: string, index: number, part?: string) => (historyKey ? historyImage(readImage, part ?? historyKey, id, index) : Promise.resolve(null)), [historyKey, readImage]);
  const openChip = (o: ImageOpen) => open({ src: o.src, name: o.name }, { apply: o.onApply, send: o.onSend });
  // The view is reused for another chat: that composer starts empty, so the left one's chip hooks are dead (review H2).
  const draft = tab ?? sessionKey ?? "";
  useEffect(() => () => void chipHooks.current.delete(owner), [draft]); // eslint-disable-line react-hooks/exhaustive-deps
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
    ) : b.notice ? (
      <p role={b.notice.error ? "alert" : "status"} className={cn("shrink-0 border-b border-ac-line px-4 py-1.5 text-xs", b.notice.error ? "bg-ac-alert-tint text-ac-alert-text" : "bg-ac-raise text-ac-muted")}>
        {b.notice.text}
      </p>
    ) : b.clearWaiting ? (
      <ClearWaitingNote waiting />
    ) : b.status === "starting" ? (
      <p role="status" className="shrink-0 border-b border-ac-line bg-ac-raise px-4 py-1.5 text-xs text-ac-muted">
        Connecting…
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
      <LinkScope sessionKey={b.session?.key ?? sessionKey} runCommand={b.status === "ready" && !brake ? (command) => send(runCommandPrompt(command), [], []) : undefined}>
      <ChatTimeline
        copyBar={false}
        events={b.events}
        notice={notice}
        agent={agent}
        earlier={b.earlier ? { prompts: b.earlier.prompts, load: b.loadEarlier, all: b.allEvents } : null}
        on={b.status === "ready" ? { approve: b.approve, deny: b.deny, answer: b.answer, skip: (id) => b.deny(id, SKIPPED), worktreeOf, stale: b.stale, imagesOf, openImage: openSent, loadImage, ...(agent === "Claude" && (b.session?.key ?? chatKey) && pins.available ? { pin: pins } : {}) } : { worktreeOf, stale: b.stale, imagesOf, openImage: openSent, loadImage, unanswerable: b.status === "starting" ? "Connecting…" : "This chat is not connected; open it again to answer." }}
      />
      </LinkScope>
      {brake && <BrakeBar sessionKey={b.session?.key ?? sessionKey ?? ""} brake={brake} />}
      {/* One draft per chat: switching tabs never carries an attachment (or a screenshot answer) into another chat (review H2). */}
      <Composer
        key={draft}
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
        disabled={b.status !== "ready" || !!brake}
        nextPrompt={running ? null : b.suggestion}
        attachRef={attach}
        onOpenImage={openChip}
        onSlash={agent === "Claude" && chatKey ? (name) => runSlash(chatKey, name, handle) : undefined}
        drafts={b.drafts}
        onDraftsTaken={b.takeDrafts}
        sessionKey={sessionKey ?? null}
      />
      </div>
    </div>
  );
}
