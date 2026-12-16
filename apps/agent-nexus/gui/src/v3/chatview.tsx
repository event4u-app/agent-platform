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
import { liveIndices, type BridgeActions, type BridgeState } from "./adapter/useBridge.js";
import { conversation as windowConversation, feedLive, useConversation, type Conversation, type SpokenFrom } from "../voice/conversation-store.js";
import type { AsEvent } from "./timeline.js";
import { ClearWaitingNote } from "./clear-waiting.js";
import { DropOverlay, useFileDrop, type Dropped } from "./file-drop.js";
import { ImageEditor } from "./image-editor/ImageEditor.js";
import { dataUrl } from "./image-editor/image-source.js";
import type { Attachment } from "./adapter/useBridge.js";

import { cn } from "../lib/utils.js";
import { imagesIn, shotSent } from "./shot-link.js";
import * as ipc from "../ipc.js";
import { t } from "../i18n/index.js";
import { clearsContext } from "./hints.js";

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

/** Per controller and chat: the live count last seen and the last live event, to tell a bridge that started again
 *  (its events are new objects) from the same one, also across a tab switch. */
const bridgesSeen = new WeakMap<Conversation, Map<string, { live: number; last: AsEvent | null }>>();

/** True when `b` is not the bridge `seen` was taken from: fewer live events, or the last one seen is no longer where it was. Pure. */
export function bridgeRestarted(seen: { live: number; last: AsEvent | null }, events: readonly AsEvent[], live: number): boolean {
  if (live < seen.live) return true;
  return seen.last !== null && events[events.length - 1 - (live - seen.live)] !== seen.last;
}

/** Hands the shown chat to the window's conversation controller and feeds it only this bridge's live lines.
 *  Leaving the session (closing the chat, another tab, unmounting) turns its conversation mode off: the controller
 *  can only reach the chat shown, so a mode left on would keep the ear and its tick for a chat nobody sees. */
function useConversationWiring(c: Conversation, b: BridgeState & BridgeActions, key: string | null, name: string) {
  const latest = useRef({ b, name });
  latest.current = { b, name };
  const insertRef = useRef<((text: string, from?: SpokenFrom) => boolean) | null>(null);
  useEffect(() => {
    if (!key) return;
    const detach = c.attach({
      key,
      get name() {
        return latest.current.name;
      },
      answer: (id, answers) => latest.current.b.answer(id, answers),
      interrupt: () => latest.current.b.interrupt(),
      insert: (text, from) => insertRef.current?.(text, from) ?? false,
      // 3.7: allow once only, through this chat's own bridge; "always" is never sent from voice.
      approve: (id) => latest.current.b.approve(id, false),
    });
    return () => {
      detach();
      if (c.isOn(key)) c.setMode(key, latest.current.name, false);
    };
  }, [c, key]);
  // The live count this view has already fed, per key; a smaller count is a restarted bridge.
  const fed = useRef<{ key: string; live: number } | null>(null);
  useEffect(() => {
    if (!key) return;
    let seen = bridgesSeen.get(c);
    if (!seen) bridgesSeen.set(c, (seen = new Map()));
    const was = seen.get(key);
    // A closed chat, or a bridge that started again (now, or while another tab was shown): what it asked is gone with it.
    if (b.status === "closed" || (was && bridgeRestarted(was, b.events, b.live))) c.forget(key);
    seen.set(key, { live: b.live, last: b.live > 0 ? (b.events.at(-1) ?? null) : null });
    const prev = fed.current;
    // A chat first seen here starts from now: what arrived before was fed by the view that showed it, or not at all.
    const since = prev?.key !== key ? b.live : b.live < prev.live ? 0 : prev.live;
    fed.current = { key, live: b.live };
    const fresh = liveIndices(b.events.length, b.live, since);
    if (fresh.length) feedLive(c, key, b.events, fresh, b.stale);
  }, [c, key, b.events, b.live, b.stale, b.status]);
  const snap = useConversation(c);
  const on = !!key && !!snap.state.sessions[key]?.on;
  const mine = snap.note && (snap.note.session === key || (snap.note.session === null && on)) ? snap.note : null;
  const note = mine?.code ?? null;
  const noteParams = mine?.params ?? null;
  // Shown while the announced start can still be confirmed: until a later note replaces it, or the mode ends.
  const start = on && mine?.code === "start.announced" ? (mine.start ?? null) : null;
  return {
    insertRef,
    control: key
      ? { on, note, noteParams, start, onToggle: () => c.setMode(key, latest.current.name, !on), onSpeak: () => c.speak(key), onHold: (held: boolean) => c.hold(held) }
      : undefined,
  };
}

export function ChatView({ b, sessionKey, tab, findFiles, worktreeOf, stopKbd, title, brake = null, readImage = ipc.timelineImage, conversation = windowConversation, fileInSpace }: { /** File in Space on each message (road-to-a-memory-that-travels-with-its-owner 3.3); absent: none. */ fileInSpace?: (text: string) => void; /** The window's conversation controller (tests pass their own). */ conversation?: Conversation; /** The chat tab this view shows: it stays when a new chat gets its agent's own key. The composer's draft (text, attachments) belongs to it; absent: the session key. */ tab?: string; /** The protection brake on the session's account: a bar says so, and sending waits for another account. */ brake?: Brake | null; /** Reads one image of a history message from the transcript. */ readImage?: typeof ipc.timelineImage; /** The session's title, for the editor sub-view's "Back to …". */ title?: string; /** The stop key's label (keys.stopTurn). */ stopKbd?: string; b: BridgeState & BridgeActions; /** The chat's key before the agent names its own; says which agent asks. */ sessionKey?: string; findFiles?: (query: string) => Promise<string[]>; worktreeOf?: (agentId: string) => string | null }) {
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
  const voiceKey = b.session?.key ?? sessionKey ?? null;
  const talk = useConversationWiring(conversation, b, voiceKey, title ?? voiceKey ?? "");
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
        {t("sessions.chat.startFailed", { error: b.error ?? "" })}
      </p>
    ) : b.status === "closed" ? (
      <p role="status" className="shrink-0 border-b border-ac-line bg-ac-raise px-4 py-1.5 text-xs text-ac-muted">
        {t("sessions.chat.ended")}
      </p>
    ) : b.notice ? (
      <p role={b.notice.error ? "alert" : "status"} className={cn("shrink-0 border-b border-ac-line px-4 py-1.5 text-xs", b.notice.error ? "bg-ac-alert-tint text-ac-alert-text" : "bg-ac-raise text-ac-muted")}>
        {b.notice.text}
      </p>
    ) : b.clearWaiting ? (
      <ClearWaitingNote waiting />
    ) : b.status === "starting" ? (
      <p role="status" className="shrink-0 border-b border-ac-line bg-ac-raise px-4 py-1.5 text-xs text-ac-muted">
        {t("sessions.chat.connecting")}
      </p>
    ) : null;
  return (
    <div ref={zone} data-chat-drop="" className="relative flex min-h-0 flex-1 flex-col">
      {dropOver && !editing && <DropOverlay label={t("sessions.chat.dropToAttach")} />}
      {editing && (
        <ImageEditor
          key={editing.draftKey}
          src={editing.src}
          name={editing.name}
          parentTitle={title ?? t("sessions.chat.parent")}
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
        on={b.status === "ready" ? { approve: b.approve, deny: b.deny, answer: b.answer, skip: (id) => b.deny(id, SKIPPED), worktreeOf, stale: b.stale, imagesOf, openImage: openSent, loadImage, ...(agent === "Claude" && (b.session?.key ?? chatKey) && pins.available ? { pin: pins } : {}), ...(fileInSpace ? { file: fileInSpace } : {}) } : { worktreeOf, stale: b.stale, imagesOf, openImage: openSent, loadImage, unanswerable: b.status === "starting" ? t("sessions.chat.connecting") : t("sessions.chat.notConnected"), ...(fileInSpace ? { file: fileInSpace } : {}) }}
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
        onSlash={clearsContext(agent.toLowerCase()) && chatKey ? (name) => runSlash(chatKey, name, handle) : undefined}
        drafts={b.drafts}
        onDraftsTaken={b.takeDrafts}
        sessionKey={sessionKey ?? null}
        insertRef={talk.insertRef}
        conversation={talk.control}
      />
      </div>
    </div>
  );
}
