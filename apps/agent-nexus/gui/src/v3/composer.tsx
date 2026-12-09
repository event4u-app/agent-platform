/** The chat composer (spec §10.8), adapted from the reference board `v31.tsx`:
 *  attachment chips, the queue placeholder while a turn runs, Attach, Mode,
 *  "Stop ⌘." and "Send ↵" ("Queue ↵" while a turn runs). `@` completes repository files, `/` the agent's
 *  slash commands; pasted or dropped files become attachments. */

import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MutableRefObject } from "react";
import { ChevronDown, FileCode, Image, Paperclip, Send, Square, X } from "lucide-react";

import { cn } from "../lib/utils.js";
import { Button } from "../ui/Button.js";
import { Act } from "./kit.js";
import type { Attachment, Draft } from "./adapter/useBridge.js";
import { useFileDrop, type Dropped } from "./file-drop.js";
import { dataUrl, readImagePath } from "./image-editor/image-source.js";
import { slashAction } from "./clear-context.js";
import { getLang, t, t as tr, tp, type TKey } from "../i18n/index.js";
import { registerPicker, takePendingPick, useShotLink } from "./shot-link.js";
import { Mic, voiceReason } from "../voice/mic.js";
import { useVoice } from "../voice/use-voice.js";
import { display, insertAtCaret } from "../voice/merge.js";
import { ConversationToggle, type ConversationControl } from "../voice/conversation-toggle.js";
import type { SpokenFrom } from "../voice/conversation-store.js";
import type { AutoSendSettings, VoiceInput } from "../voice/autosend.js";

export type { Draft } from "./adapter/useBridge.js";

export type Mode = "default" | "acceptEdits" | "plan" | "auto";
export const MODE_LABEL: Record<Mode, TKey> = { default: "sessions.composer.mode.default", acceptEdits: "sessions.composer.mode.acceptEdits", plan: "sessions.composer.mode.plan", auto: "sessions.composer.mode.auto" };

export interface Chip {
  id: string;
  label: string;
  kind: "image" | "file";
  size: number | null;
  attachment: Attachment;
  /** An image's data URL: its thumbnail, and what the editor opens. A dropped path gets it once read. */
  preview?: string;
}

/** An attached image, asked to open in the editor sub-view: what it shows, and what its edited copy does. */
export interface ImageOpen {
  /** A data URL. */
  src: string;
  name: string;
  /** Swaps the edited PNG (base64) in for the chip. */
  onApply: (png: string) => void;
  /** Sends the edited PNG with a message, and takes the chip off. */
  onSend: (text: string, png: string) => void;
}

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** A File (pasted, dropped or picked) → a chip. The bridge decides what it is from its bytes. */
export async function chipOf(f: File): Promise<Chip> {
  // FileReader, not File.arrayBuffer(): older webviews lack the latter.
  const buf = new Uint8Array(
    await new Promise<ArrayBuffer>((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result as ArrayBuffer);
      r.onerror = () => rej(r.error);
      r.readAsArrayBuffer(f);
    }),
  );
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  const data = btoa(bin);
  const image = f.type.startsWith("image/");
  return { id: `${f.name}-${f.size}-${f.lastModified}`, label: f.name || t("sessions.composer.pastedImage"), kind: image ? "image" : "file", size: f.size, attachment: image ? { image: { mediaType: f.type, data } } : { file: { name: f.name, data } }, ...(image ? { preview: dataUrl(f.type, data) } : {}) };
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;

/** A dropped path → a chip; the bridge reads the file and decides what it is. Pure. */
export function chipOfPath(p: string): Chip {
  const name = p.split(/[\\/]/).pop() || p;
  return { id: `path:${p}`, label: name, kind: IMAGE_EXT.test(name) ? "image" : "file", size: null, attachment: { path: p } };
}

/** The `@word` or `/word` being typed at the caret, if any. Pure. */
export function tokenAt(text: string, caret: number): { kind: "@" | "/"; query: string; start: number } | null {
  const before = text.slice(0, caret);
  const at = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (at) return { kind: "@", query: at[1], start: caret - at[1].length - 1 };
  const slash = /^\/([^\s/]*)$/.exec(before);
  if (slash) return { kind: "/", query: slash[1], start: 0 };
  return null;
}

export function Composer({
  running,
  queued,
  mode,
  onMode,
  onSend,
  onSteer,
  onStop,
  stopKbd = "⌘.",
  commands = [],
  findFiles,
  disabled,
  nextPrompt,
  attachRef,
  onOpenImage,
  onSlash,
  drafts,
  onDraftsTaken,
  voiceSettings,
  sessionKey,
  insertRef,
  conversation,
}: {
  /** Set to the function that puts text at the caret (never sends); it returns false only when no composer is mounted. */
  insertRef?: MutableRefObject<((text: string, from?: SpokenFrom) => boolean) | null>;
  /** This session's conversation mode (3.2): the switch, its note, and the key that opens the mic inside it. */
  conversation?: ConversationControl;
  /** Clips put in from outside the window (`clip paste --into`, clips C7) not yet taken, oldest first: each is appended to what is typed, never sent from here. */
  drafts?: readonly Draft[];
  /** Every draft up to `seq` is now in the text: the queue lets go of them, so a composer mounted later does not put them in again. */
  onDraftsTaken?: (seq: number) => void;
  /** The chat this composer writes to; a spoken final started in another chat is never inserted here. */
  sessionKey?: string | null;
  /** What happens after a spoken final (insert, or auto-send with a countdown); default: insert. */
  voiceSettings?: AutoSendSettings;
  /** `/clear` or `/compact` typed alone runs the action instead of being sent: returns why it did not run (one sentence), or null when it did. Absent: they are sent as text. */
  onSlash?: (name: "clear" | "compact") => string | null;
  /** An image chip's thumbnail was clicked: open it in the editor (a sub-view of the tab). Without it the thumbnail is only shown. */
  onOpenImage?: (open: ImageOpen) => void;
  /** Set to the function that takes files dropped anywhere in the chat; the chat's own zone then replaces the input's. */
  attachRef?: MutableRefObject<((d: Dropped) => void) | null>;
  /** The agent's guess at the next prompt: greyed in the empty input, Tab or → takes it (as in the terminal). */
  nextPrompt?: string | null;
  running: boolean;
  queued: number;
  mode: Mode;
  onMode: (m: Mode) => void;
  /** `previews`: the data URLs of the images among the attachments, in order (null where none was read). */
  onSend: (text: string, attachments: Attachment[], previews: (string | null)[], input?: VoiceInput) => void;
  /** ⌥↵ while a turn runs: add to it now (Codex steering) instead of queueing. */
  onSteer?: (text: string) => void;
  /** The Stop button's click. The key (keys.stopTurn) belongs to the window, so a rebind holds here too. */
  onStop: () => void;
  /** The stop key's label, as the window binds it. */
  stopKbd?: string;
  commands?: string[];
  findFiles?: (query: string) => Promise<string[]>;
  disabled?: boolean;
}) {
  const [text, setText] = useState("");
  const [chips, setChips] = useState<Chip[]>([]);
  const [caret, setCaret] = useState(0);
  const [suggest, setSuggest] = useState<string[]>([]);
  /** The suggestion ↑/↓ point at; Enter or Tab takes it. */
  const [sel, setSel] = useState(0);
  useEffect(() => setSel(0), [suggest]);
  const [modeOpen, setModeOpen] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  // A screenshot request linked to this session's composer (road-to-one-bar 9.2): its Attach opens this picker.
  const shot = useShotLink(sessionKey);
  useEffect(() => {
    if (!sessionKey) return;
    const off = registerPicker(sessionKey, () => picker.current?.click());
    if (takePendingPick(sessionKey)) picker.current?.click();
    return off;
  }, [sessionKey]);
  const tok = tokenAt(text, caret);
  /** Shown only while the input is empty and nothing else completes; typing hides it. */
  const ghost = !text && !chips.length && !disabled && nextPrompt?.trim() ? nextPrompt.trim() : null;

  useEffect(() => {
    let alive = true;
    // An equal list keeps its identity: a caller passing a fresh array each render must not loop this effect.
    const show = (next: string[]) => setSuggest((p) => (p.length === next.length && p.every((x, i) => x === next[i]) ? p : next));
    if (!tok) return void show([]);
    if (tok.kind === "/") show(commands.filter((c) => c.toLowerCase().startsWith(tok.query.toLowerCase())).slice(0, 8));
    else if (findFiles) void findFiles(tok.query).then((f) => alive && show(f.slice(0, 8))).catch(() => alive && show([]));
    return () => {
      alive = false;
    };
    // tok is derived from text and caret.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, caret, commands, findFiles]);

  const add = async (files: Iterable<File>) => {
    const next = await Promise.all([...files].map(chipOf));
    setChips((c) => [...c, ...next.filter((n) => !c.some((x) => x.id === n.id))]);
  };
  const addDropped = (d: Dropped) => {
    if (d.files.length) void add(d.files);
    const byPath = d.paths.map(chipOfPath);
    if (byPath.length) setChips((c) => [...c, ...byPath.filter((n) => !c.some((x) => x.id === n.id))]);
  };
  useEffect(() => {
    if (!attachRef) return;
    attachRef.current = addDropped;
    return () => void (attachRef.current = null);
  });
  const box = useRef<HTMLDivElement>(null);
  const drag = useFileDrop(box, attachRef ? null : addDropped);
  // A dropped image is only a path: read it once for its thumbnail and the editor.
  const reading = useRef(new Set<string>());
  useEffect(() => {
    for (const c of chips) {
      if (c.kind !== "image" || c.preview || !("path" in c.attachment) || reading.current.has(c.id)) continue;
      reading.current.add(c.id);
      void readImagePath(c.attachment.path).then(
        (url) => setChips((all) => all.map((x) => (x.id === c.id ? { ...x, preview: url } : x))),
        () => undefined,
      );
    }
  }, [chips]);
  // The editor calls back later: send through the latest props, not those of the render that opened it.
  const sendRef = useRef(onSend);
  sendRef.current = onSend;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const edited = (c: Chip, png: string): Chip => ({ id: `${c.id}#${Date.now()}`, label: c.label.replace(/(\.[a-z0-9]+)?$/i, " (marked).png"), kind: "image", size: Math.round((png.length * 3) / 4), attachment: { image: { mediaType: "image/png", data: png } }, preview: dataUrl("image/png", png) });
  const openOf = (c: Chip): ImageOpen => ({
    src: c.preview ?? "",
    name: c.label,
    onApply: (png) => setChips((all) => all.map((x) => (x.id === c.id ? edited(c, png) : x))),
    onSend: (msg, png) => {
      if (disabledRef.current) return;
      const e = edited(c, png);
      sendRef.current(msg, [e.attachment], [e.preview ?? null]);
      setChips((all) => all.filter((x) => x.id !== c.id));
    },
  });
  const pick = (s: string) => {
    if (!tok) return;
    fromDraft.current = false;
    if (tok.kind === "@") {
      setChips((c) => [...c, { id: `@${s}`, label: `@${s}`, kind: "file", size: null, attachment: { path: s } }]);
      setText(text.slice(0, tok.start) + text.slice(caret));
    } else setText(`/${s} `);
    setSuggest([]);
    area.current?.focus();
  };
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => setRefused(null), [text]);
  // Drafts from outside go after what the person typed, never over it, in order, and are never sent from here.
  // The queue holds only drafts no composer took yet, so every one in it goes in, also on mount;
  // `took` keeps this composer from putting one in twice before the queue lets go of it.
  const took = useRef(0);
  /** The text came from a draft and the person has not typed since: never run as a local slash action. */
  const fromDraft = useRef(false);
  useEffect(() => {
    const fresh = (drafts ?? []).filter((d) => d.seq > took.current);
    if (!fresh.length) return;
    took.current = fresh[fresh.length - 1]!.seq;
    onDraftsTaken?.(took.current);
    const text = fresh.flatMap((d) => (d.text ? [d.text] : [])).join("\n");
    if (text) {
      fromDraft.current = true;
      setText((prev) => (prev ? `${prev.endsWith("\n") ? prev : `${prev}\n`}${text}` : text));
    }
    for (const a of fresh.flatMap((d) => d.attachments)) {
      // Read here into an inline image: the agent gets the picture, never a path into the clips folder.
      void readImagePath(a.path).then(
        (url) => {
          const m = /^data:([^;,]+);base64,(.*)$/.exec(url);
          if (!m) return setRefused(t("clips.draft.imageFailed", { name: a.name }));
          const chip: Chip = { id: `clip:${a.path}`, label: a.name, kind: "image", size: Math.round((m[2].length * 3) / 4), attachment: { image: { mediaType: m[1], data: m[2] } }, preview: url };
          setChips((c) => (c.some((x) => x.id === chip.id) ? c : [...c, chip]));
        },
        () => setRefused(t("clips.draft.imageFailed", { name: a.name })),
      );
    }
    // onDraftsTaken is a fresh function each render; the drafts decide when this runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drafts]);
  // The ear's lines arrive between renders: they read and write the draft through refs.
  const draftRef = useRef({ text, caret });
  draftRef.current = { text, caret };
  const voice = useVoice({
    draft: () => draftRef.current,
    setDraft: (next, at) => {
      draftRef.current = { text: next, caret: at };
      fromDraft.current = false;
      setText(next);
      setCaret(at);
      requestAnimationFrame(() => area.current?.setSelectionRange(at, at));
    },
    autoSend: (body, input) => submit(body, input),
    settings: voiceSettings,
    lang: getLang(),
    session: sessionKey ?? null,
  });
  useEffect(() => voice.draftChanged(text), [text]); // eslint-disable-line react-hooks/exhaustive-deps
  // A spoken dictation from conversation mode (D4): it goes in at the caret like any final, and is never sent.
  useEffect(() => {
    if (!insertRef) return;
    insertRef.current = (spoken, from) => {
      const put = insertAtCaret(draftRef.current.text, draftRef.current.caret, spoken);
      draftRef.current = put;
      // Sent later from here, these words are still a spoken turn (seen once they had time on screen).
      if (from) voice.inserted(from);
      setText(put.text);
      setCaret(put.caret);
      requestAnimationFrame(() => area.current?.setSelectionRange(put.caret, put.caret));
      return true;
    };
    return () => void (insertRef.current = null);
  });
  const submit = (body = text, auto?: VoiceInput) => {
    const t = body.trim();
    if ((!t && !chips.length) || disabled) return;
    const slash = onSlash && !chips.length && !fromDraft.current ? slashAction(t) : null;
    if (slash) {
      const why = onSlash!(slash);
      if (why) return setRefused(why);
      return setText("");
    }
    const input = auto ?? voice.takeInput();
    // Blank lines around the message and trailing spaces go; the first line's indent stays (a pasted code block).
    const args = [body.replace(/\s+$/, "").replace(/^(?:[ \t]*\r?\n)+/, ""), chips.map((c) => c.attachment), chips.filter((c) => c.kind === "image").map((c) => c.preview ?? null)] as const;
    fromDraft.current = false;
    if (input) onSend(...args, input);
    else onSend(...args);
    setText("");
    setChips([]);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    voice.typed();
    if (e.key === "Escape" && !suggest.length && voice.key("Escape")) return e.preventDefault();
    if (ghost && (e.key === "Tab" || e.key === "ArrowRight")) {
      e.preventDefault();
      fromDraft.current = false;
      setText(ghost);
      setCaret(ghost.length);
      return;
    }
    if (suggest.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const n = suggest.length;
      return setSel((i) => (Math.min(i, n - 1) + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
    }
    // A typed `/clear` or `/compact` is already the whole command: Enter runs it rather than completing it.
    const whole = !!onSlash && !fromDraft.current && e.key === "Enter" && !e.shiftKey && !!slashAction(text);
    if (suggest.length && !whole && (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey))) {
      e.preventDefault();
      return pick(suggest[Math.min(sel, suggest.length - 1)]);
    }
    if (suggest.length && e.key === "Escape") {
      e.preventDefault();
      return setSuggest([]);
    }
    if (e.key === "Enter" && e.altKey && running && onSteer && text.trim()) {
      e.preventDefault();
      onSteer(text.trim());
      fromDraft.current = false;
      setText("");
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...e.clipboardData.files];
    if (files.length) {
      e.preventDefault();
      void add(files);
    }
  };

  return (
    <div className="shrink-0 border-t border-ac-line bg-ac-panel px-4 pb-3 pt-2.5">
      {chips.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          {chips.map((c) => (
            <span key={c.id} className={cn("inline-flex h-6 items-center gap-1.5 rounded-md border border-ac-line2 bg-ac-raise px-2 text-[11.5px] text-ac-soft", c.label.startsWith("@") && "font-ac-mono")}>
              {c.kind === "image" && c.preview && onOpenImage ? (
                <button type="button" aria-label={t("sessions.composer.openImage", { name: c.label })} title={t("sessions.composer.openImageTitle")} onClick={() => onOpenImage(openOf(c))} className="-ml-1 inline-flex items-center gap-1.5 hover:text-ac-text">
                  <img src={c.preview} alt="" className="size-[18px] rounded object-cover" />
                  {c.label}
                </button>
              ) : c.kind === "image" && c.preview ? (
                <>
                  <img src={c.preview} alt="" className="-ml-1 size-[18px] rounded object-cover" />
                  {c.label}
                </>
              ) : (
                <>
                  {c.kind === "image" ? <Image className="size-3.5" /> : <FileCode className="size-3.5" />} {c.label}
                </>
              )}
              {c.size !== null && <span className="text-ac-faint">{kb(c.size)}</span>}
              <button type="button" aria-label={t("sessions.composer.remove", { name: c.label })} onClick={() => setChips((x) => x.filter((y) => y.id !== c.id))} className="text-ac-faint hover:text-ac-text">
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div ref={box} className={cn("relative rounded-[10px] border bg-ac-bg focus-within:border-ac-brand-line", drag ? "border-ac-brand-line" : "border-ac-line2")}>
        {suggest.length > 0 && (
          <div role="listbox" aria-label={t(tok?.kind === "/" ? "sessions.composer.commands" : "sessions.composer.files")} className="absolute bottom-full left-2 mb-1 w-[360px] rounded-xl border border-ac-line2 bg-ac-panel p-1" style={{ boxShadow: "var(--ac-shadow)" }}>
            {suggest.map((s, i) => (
              <button key={s} type="button" role="option" aria-selected={i === sel} onMouseEnter={() => setSel(i)} onMouseDown={(e) => (e.preventDefault(), pick(s))} className={cn("flex h-7 w-full items-center rounded-md px-2 text-left font-ac-mono text-[12px] text-ac-soft", i === sel ? "bg-ac-raise text-ac-text" : "hover:bg-ac-raise")}>
                {tok?.kind === "/" ? `/${s}` : s}
              </button>
            ))}
          </div>
        )}
        {shot && (
          <p role="status" data-shot-link="" className="px-3 pt-2 text-[12px] text-ac-warn-text">
            {tr("needs.shot.composer", { session: shot.label })}
          </p>
        )}
        {refused && (
          <p role="status" data-composer-refused="" className="px-3 pt-2 text-[12px] text-ac-warn-text">
            {refused}
          </p>
        )}
        {voice.partial && (
          <p aria-hidden="true" data-voice-partial="" className="px-3 pt-2 text-[13px] text-ac-soft">
            {display(text, caret, voice.partial).map((seg, i) => (
              <span key={i} className={seg.dim ? "text-ac-faint" : undefined}>
                {seg.text}
              </span>
            ))}
          </p>
        )}
        <textarea
          ref={area}
          aria-label={t("sessions.composer.message")}
          data-composer
          value={text}
          disabled={disabled}
          rows={2}
          onChange={(e) => ((fromDraft.current = false), setText(e.target.value), setCaret(e.target.selectionStart))}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKey}
          onPaste={onPaste}
          placeholder={ghost ? `${ghost}  ·  Tab` : t(running ? "sessions.composer.placeholderQueued" : "sessions.composer.placeholder")}
          className="block min-h-[54px] w-full resize-none bg-transparent px-3 py-2 text-[13px] text-ac-text outline-none placeholder:text-ac-faint"
        />
        <div className="flex items-center gap-2 px-2 pb-2">
          <input ref={picker} type="file" multiple hidden onChange={(e) => (e.target.files && void add(e.target.files), (e.target.value = ""))} />
          <Button size="sm" variant="ghost" onClick={() => picker.current?.click()}>
            <Paperclip /> {t("sessions.composer.attach")}
          </Button>
          <span className="relative">
            <button type="button" aria-haspopup="menu" aria-expanded={modeOpen} onClick={() => setModeOpen((v) => !v)} className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md px-2 text-xs text-ac-soft hover:bg-ac-raise">
              <span className="text-ac-muted">{t("sessions.composer.mode")}</span> {t(MODE_LABEL[mode])} <ChevronDown className="size-3 text-ac-faint" />
            </button>
            {modeOpen && (
              <div role="menu" className="absolute bottom-full left-0 mb-1 w-[200px] rounded-xl border border-ac-line2 bg-ac-panel p-1" style={{ boxShadow: "var(--ac-shadow)" }}>
                {(Object.keys(MODE_LABEL) as Mode[]).map((m) => (
                  <button key={m} type="button" role="menuitemradio" aria-checked={m === mode} onClick={() => (setModeOpen(false), onMode(m))} className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-[13px] text-ac-soft hover:bg-ac-raise">
                    {t(MODE_LABEL[m])}
                  </button>
                ))}
              </div>
            )}
          </span>
          {queued > 0 && <span className="text-[11px] text-ac-muted">{tp("sessions.composer.queued", queued)}</span>}
          <span className="ml-auto flex items-center gap-1.5">
            {voice.unavailable && <span className="text-[11px] text-ac-muted">{voiceReason(voice.unavailable)}</span>}
            {conversation && <ConversationToggle {...conversation} />}
            <Mic state={voice.state} level={voice.level} seconds={voice.seconds} onPress={voice.press} onRelease={voice.release} onKey={(k) => void voice.key(k)} onDone={voice.done} />
            <Act onClick={onStop} disabled={!running}>
              <Square /> {t("sessions.composer.stop")} <span className="font-ac-mono text-[11px] opacity-70">{stopKbd}</span>
            </Act>
            <Act kind="accent" kbd="↵" onClick={() => submit()} disabled={disabled || (!text.trim() && !chips.length)}>
              <Send /> {t(running ? "sessions.composer.queue" : "sessions.composer.send")}
            </Act>
          </span>
        </div>
      </div>
    </div>
  );
}
