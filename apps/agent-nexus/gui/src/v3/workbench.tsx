/**
 * The workbench (spec §6): tab strip, session bar, blocker strip, the hosted
 * terminal, the view of a session in the user's own terminal, and the system
 * banner. Adapted from the reference boards; data and actions come in as props.
 */

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { ArrowDown, ArrowLeft, ArrowDownRight, ArrowRight, ArrowUp, ArrowUpRight, Check, ChevronDown, CircleX, Ellipsis, Eye, Folder, FolderGit2, GitBranch, Lightbulb, Lock, MessageSquareText, Server, SquareTerminal, TriangleAlert, X } from "lucide-react";
import { cn } from "../lib/utils.js";
import { IconButton } from "../ui/Button.js";
import { SessionStateIcon } from "../ui/SessionStateIcon.js";
import type { IdentityColor, SessionState } from "../vm/types.js";
import { Act, AccountMark, Chip, inShell, Strip } from "./kit.js";
import { Segmented } from "../ui/Segmented.js";
import { tone } from "./limits.js";
import { XtermBox } from "../redesign/screens/terminal-sheet.js";
import type { TermBackend } from "../terminal.js";
import type { SessionCache } from "../transforms.js";
import { ContextChip } from "./context-chip.js";
import { ClearDialogHost } from "./clear-dialog.js";
import { useAutoClear } from "./clear-context.js";
import { sessionHints, type Hint, type HintAction } from "./hints.js";
import { DropOverlay, shellPath, useFileDrop } from "./file-drop.js";
import { ImageEditor } from "./image-editor/ImageEditor.js";
import { readImagePath, saveEditedImage } from "./image-editor/image-source.js";
import { TerminalImageStrip, addTerminalImages, type TerminalImage } from "./terminal-images.js";
import { MenuSection, POPOVER_TRIGGER } from "./menus.js";
import type { Terminal as XTerm } from "@xterm/xterm";
import { bindBangLinks } from "./terminal-bang-links.js";
import { CommandMenu } from "./command-menu.js";
import { emptyPrompt } from "./bang-commands.js";
import { t, t as tr, tp } from "../i18n/index.js";
import { TrustChip, type SessionTrustView } from "./trust-chip.js";
import { BrowserChip, type SessionBrowserView } from "./browser-chip.js";
import { BarCheckouts } from "./checkout-sections.js";
import type { Checkout } from "./checkouts.js";

// ---------- tab strip ----------

/** Tab: rounded top corners; the active one is framed with a 2 px accent top edge and joins the content below (spec §3.2). */
/** Why the model and thinking cannot change from the window. */
export const terminalLockedWhy = (): string => t("actions.lock.terminal");
export const TAB = "relative flex h-[33px] min-w-0 items-center gap-2 rounded-t-md border-x border-t-2 px-3 text-xs";
/** The open tab takes the colour of what sits right under it (owner, 2026-11-27): a session's bar, a page's body. */
export const TAB_ON = "border-ac-line border-t-ac-brand bg-ac-bg text-ac-text";
const TAB_ON_SESSION = "border-ac-line border-t-ac-brand bg-ac-panel text-ac-text";

export type TabItem = { kind: "page"; id: string; label: string; icon: ReactNode; /** A bar in the session bar's colour sits under it (a review's way back): the open tab takes that colour. */ bar?: boolean } | { kind: "session"; id: string; title: string; state: SessionState };

/** Two letters for a pinned session tab: the first letters of its first two words ("Signing arena: …" → "SA"). */
export const monogram = (title: string): string => {
  const w = title.match(/[\p{L}\p{N}]+/gu) ?? [];
  const [a = "?", b] = w;
  return (b ? a.charAt(0) + b.charAt(0) : a.slice(0, 2)).toUpperCase();
};

/** Pointer travel before a press on a tab becomes a drag. */
const DRAG_PX = 4;
/** The key that closes a focused tab (the ARIA key name, not copy). */
const CLOSE_KEY = "Delete";

export function TabStrip({
  tabs,
  activeId,
  onSelect,
  onClose,
  pinned,
  onMenu,
  onMove,
  mainId,
}: {
  /** The main tab: always first, fixed at the left; everything opens there, so it has no close and does not move (owner, 2026-11-25/26). */
  mainId?: string | null;
  tabs: TabItem[];
  activeId: string;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  /** Pinned tabs: right after the main tab, icon only, no close button (owner, 2026-11-26, after the elvau tabs). */
  pinned?: ReadonlySet<string>;
  /** Right click: the tab's menu at the pointer (window coordinates). */
  onMenu?: (id: string, at: { x: number; y: number }) => void;
  /** A tab dragged onto another one. */
  onMove?: (id: string, target: string, side: "before" | "after") => void;
}) {
  const isPin = (id: string) => !!pinned?.has(id);
  // The main tab, then pinned, then pages (spec §6.1), then sessions; the given order inside each.
  const rank = (t: TabItem) => (t.id === mainId ? -1 : isPin(t.id) ? 0 : t.kind === "page" ? 1 : 2);
  const ordered = [...tabs].sort((a, b) => rank(a) - rank(b));
  const rankOf = (id: string) => rank(ordered.find((t) => t.id === id)!);
  const [drag, setDrag] = useState<{ id: string; x0: number; moving: boolean; over: { id: string; side: "before" | "after" } | null } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const moved = useRef(false);
  const dragging = !!drag;
  useEffect(() => {
    if (!dragging) return;
    const up = () => {
      const d = dragRef.current;
      if (d?.moving && d.over && d.over.id !== d.id && rankOf(d.over.id) === rankOf(d.id)) onMove?.(d.id, d.over.id, d.over.side);
      moved.current = !!d?.moving;
      setDrag(null);
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => (window.removeEventListener("pointerup", up), window.removeEventListener("pointercancel", up));
    // Bound for the length of one drag; onMove is read when it ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging]);
  // Roving tab stop (WAI-ARIA tabs): the strip is one stop; arrows move inside it.
  const [focusId, setFocusId] = useState<string | null>(null);
  const refocus = useRef<string | null>(null);
  const has = (id: string | null) => !!id && ordered.some((t) => t.id === id);
  const stop = has(focusId) ? focusId : has(activeId) ? activeId : (ordered[0]?.id ?? null);
  const focusTab = (strip: Element | null, id: string | undefined) => {
    if (!id) return;
    setFocusId(id);
    Array.from(strip?.querySelectorAll<HTMLElement>("[data-tab-id]") ?? []).find((el) => el.dataset.tabId === id)?.focus();
  };
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The open tab stays in view when the strip has scrolled.
    const el = Array.from(stripRef.current?.querySelectorAll<HTMLElement>("[data-tab-id]") ?? []).find((x) => x.dataset.tabId === activeId);
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeId]);
  // The open tab takes the colour of what sits right under it (owner, 2026-11-27/29): a session's bar, a review's
  // way back, Settings' side list, a page's body — wherever the tab stands. Read from the window after layout;
  // until then (and where nothing can be read, as in tests) the class colour holds.
  const [under, setUnder] = useState<string | null>(null);
  useEffect(() => {
    let raf = 0;
    const read = () => {
      const el = Array.from(stripRef.current?.querySelectorAll<HTMLElement>("[data-tab-id]") ?? []).find((x) => x.dataset.tabId === activeId);
      if (!el || typeof document.elementFromPoint !== "function") return setUnder(null);
      const r = el.getBoundingClientRect();
      let at = document.elementFromPoint(r.left + Math.min(24, r.width / 2), r.bottom + 2) as HTMLElement | null;
      let bg = "";
      while (at && at !== document.body && ((bg = getComputedStyle(at).backgroundColor) === "rgba(0, 0, 0, 0)" || bg === "transparent")) at = at.parentElement;
      setUnder(at && at !== document.body ? bg : null);
    };
    const later = () => (cancelAnimationFrame(raf), (raf = requestAnimationFrame(() => requestAnimationFrame(read))));
    later();
    window.addEventListener("resize", later);
    return () => (cancelAnimationFrame(raf), window.removeEventListener("resize", later));
  }, [activeId, tabs]);
  useEffect(() => {
    // After a keyboard close the closed tab is gone; its neighbour keeps the focus.
    const id = refocus.current;
    if (!id || !has(id)) return;
    refocus.current = null;
    focusTab(stripRef.current, id);
  });
  // ⌘1…⌘9 follow the session tabs in the order shown.
  const num = new Map<string, number>();
  ordered.filter((t) => t.kind === "session").forEach((t, i) => num.set(t.id, i + 1));
  const main = ordered.find((t) => t.id === mainId);
  const pins = ordered.filter((t) => t.id !== mainId && isPin(t.id));
  const rest = ordered.filter((t) => t.id !== mainId && !isPin(t.id));
  const sep = (k: string) => <span key={k} aria-hidden data-tab-sep className="mx-1 mb-2 h-4 w-px shrink-0 bg-ac-line" />;
  const tab = (t: TabItem) => {
        const on = t.id === activeId;
        const pin = isPin(t.id);
        const isMain = t.id === mainId;
        const idx = num.get(t.id) ?? 0;
        const name = t.kind === "session" ? t.title : t.label;
        const dropAt = drag?.moving && drag.over?.id === t.id && drag.id !== t.id && rankOf(drag.id) === rank(t) ? drag.over.side : null;
        return (
          <div
            key={t.id}
            role="tab"
            aria-selected={on}
            tabIndex={t.id === stop ? 0 : -1}
            aria-label={pin ? name : undefined}
            aria-keyshortcuts={pin || isMain ? undefined : CLOSE_KEY}
            onFocus={() => setFocusId(t.id)}
            onKeyDown={(e) => {
              if (e.metaKey || e.ctrlKey || e.altKey) return;
              const i = ordered.findIndex((x) => x.id === t.id);
              const at = (k: number) => ordered[(k + ordered.length) % ordered.length]?.id;
              const strip = stripRef.current;
              const go =
                e.key === "ArrowRight" ? at(i + 1) : e.key === "ArrowLeft" ? at(i - 1) : e.key === "Home" ? at(0) : e.key === "End" ? at(ordered.length - 1) : null;
              if (go) focusTab(strip, go);
              else if (e.key === "Enter" || e.key === " ") onSelect(t.id);
              else if ((e.key === "Delete" || e.key === "Backspace") && !pin && !isMain) {
                refocus.current = ordered.length > 1 ? (i + 1 < ordered.length ? at(i + 1) : at(i - 1)) ?? null : null;
                onClose(t.id);
              } else return;
              // Handled here: the window-wide keys (a focused Needs-you item answers to ⌫) must not see it too.
              e.preventDefault();
              e.stopPropagation();
            }}
            data-tab-id={t.id}
            style={on && under ? { backgroundColor: under } : undefined}
            data-pinned={pin || undefined}
            data-main={isMain || undefined}
            onClick={() => {
              // The click that ends a drag does not also select.
              if (moved.current) return void (moved.current = false);
              onSelect(t.id);
            }}
            onAuxClick={(e) => {
              // Middle click closes, like a browser — never a pinned tab.
              if (e.button === 1 && !pin && !isMain) (e.preventDefault(), onClose(t.id));
            }}
            onContextMenu={(e) => {
              if (!onMenu) return;
              e.preventDefault();
              onMenu(t.id, { x: e.clientX, y: e.clientY });
            }}
            onPointerDown={(e) => {
              // The main tab stays put: it does not drag.
              if (e.button !== 0 || !onMove || isMain || (e.target as HTMLElement).closest("[data-tab-close]")) return;
              moved.current = false;
              setDrag({ id: t.id, x0: e.clientX, moving: false, over: null });
            }}
            onPointerMove={(e) => {
              const d = dragRef.current;
              if (!d) return;
              const moving = d.moving || Math.abs(e.clientX - d.x0) >= DRAG_PX;
              const r = e.currentTarget.getBoundingClientRect();
              const side = e.clientX < r.left + r.width / 2 ? "before" : "after";
              if (moving !== d.moving || d.over?.id !== t.id || d.over.side !== side) setDrag({ ...d, moving, over: { id: t.id, side } });
            }}
            title={`${name}${t.kind === "session" && idx && idx <= 9 ? ` · ⌘${idx}` : ""}${pin ? " · pinned" : ""}${isMain ? " · main tab: everything opens here" : ""}`}
            className={cn(
              TAB,
              pin ? "shrink-0 justify-center gap-1.5 px-2.5" : isMain ? cn("group min-w-[120px] shrink-0", t.kind === "session" ? "max-w-[220px]" : "max-w-[300px]") : t.kind === "session" ? "group min-w-[120px] max-w-[220px] shrink" : "min-w-[120px] max-w-[300px] shrink",
              on ? (t.kind === "session" || t.bar ? TAB_ON_SESSION : TAB_ON) : "border-transparent text-ac-muted hover:bg-ac-raise hover:text-ac-text",
              drag?.moving && drag.id === t.id && "opacity-50",
              // While a tab drags, the tabs of the other groups dim: it can only land among its own.
              drag?.moving && drag.id !== t.id && rankOf(drag.id) !== rank(t) && "opacity-40",
            )}
          >
            {/* Where the dragged tab lands. */}
            {dropAt && <span aria-hidden data-drop={dropAt} className={cn("pointer-events-none absolute inset-y-1 w-0.5 rounded-full bg-ac-brand", dropAt === "before" ? "-left-px" : "-right-px")} />}
            {t.kind === "session" ? <SessionStateIcon state={t.state} /> : t.icon}
            {pin ? (
              // Pinned: compact, no close. A page shows its icon only; a session its state and a two-letter mark, so two pinned sessions tell apart.
              t.kind === "session" && <span aria-hidden className="font-ac-mono text-[10px] font-semibold">{monogram(name)}</span>
            ) : (
              <span className={cn("truncate", isMain && "font-medium")}>{name}</span>
            )}
            {pin ? null : t.kind === "session" ? (
              // The shortcut sits in the slot; hover or keyboard focus swaps it for the × (spec §6.1: closing keeps the session).
              // The × is pointer-only and hidden from the a11y tree: a tab may hold no control, and Delete closes it.
              <span className="relative ml-auto inline-flex h-4 min-w-4 shrink-0 items-center justify-end">
                {idx <= 9 && <span className={cn("font-ac-mono text-[10px] text-ac-muted", !isMain && "group-hover:invisible group-focus-visible:invisible")}>⌘{idx}</span>}
                {!isMain && <span aria-hidden data-tab-close onClick={(e) => (e.stopPropagation(), onClose(t.id))} className="absolute inset-y-0 right-0 inline-flex cursor-pointer items-center rounded opacity-0 hover:bg-ac-raise group-hover:opacity-100 group-focus-visible:opacity-100">
                  <X className="size-3 text-ac-muted hover:text-ac-text" />
                </span>}
              </span>
            ) : isMain ? null : (
              <span aria-hidden data-tab-close onClick={(e) => (e.stopPropagation(), onClose(t.id))} className="inline-flex cursor-pointer">
                <X className="size-3 text-ac-muted" />
              </span>
            )}
          </div>
        );
  };
  return (
    <div
      ref={stripRef}
      role="tablist"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusId(null);
      }}
      // The main tab is fixed at the left; pinned tabs follow, then the rest (owner, 2026-11-26, as in elvau).
      // Like browser tabs (owner, 2026-11-25): tabs shrink first, then the part after the main tab scrolls sideways;
      // it never runs past the window or under the right stripe. The base line is an inset shadow, so
      // the clipped strip still lets the open tab cover it.
      // On the island itself, no band of its own (owner, 2026-11-26, islands).
      className={cn("flex h-9 min-w-0 shrink-0 items-end px-1 shadow-[inset_0_-1px_0_var(--ac-line)]", drag?.moving && "cursor-grabbing select-none")}>
      {main && tab(main)}
      {main && (pins.length > 0 || rest.length > 0) && sep("main")}
      <div className="flex h-full min-w-0 flex-1 items-end gap-px overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {pins.map(tab)}
        {pins.length > 0 && rest.length > 0 && sep("pins")}
        {rest.map(tab)}
      </div>
    </div>
  );
}

// ---------- session bar ----------

export interface BarSession {
  key: string;
  hosted: boolean;
  /** A hosted tmux window the user's own terminal can join (`host attach`). */
  attachable?: boolean;
  /** Not hosted: the app the session runs in ("iTerm2", "Claude Desktop", "your terminal"). */
  where?: string;
  /** Not hosted: "Focus terminal" can bring its terminal tab forward (a live Claude session in Terminal.app or iTerm2). */
  focusable?: boolean;
  /** Chat exists from v3.1 on; until then the switch shows it, disabled. */
  chatAvailable: boolean;
  view: "terminal" | "chat";
  account: { name: string; color: IdentityColor; fiveH: number | null; protect: number };
  /** The model's display name ("Opus 4.7"); `modelId` is the raw id for the tooltip. */
  model: string | null;
  modelId?: string | null;
  thinking: string | null;
  contextPct: number | null;
  /** For the usage hints (road-to-a-chat-that-reads-well Phase 6). */
  tool?: string;
  contextTokens?: number | null;
  /** The model's whole context window, when known. */
  windowTokens?: number | null;
  /** When the session started (its transcript was created); the Live sessions info says how long it runs. */
  startedMs?: number | null;
  cache?: SessionCache | null;
  /** Hosted, yet model and thinking cannot change here (Codex): the chips stay locked and say why. */
  respawnWhy?: string;
  /** No terminal to switch to (a session started in the chat): the Terminal segment is off and says why. */
  terminalWhy?: string;
  /** The main checkout of the session's repository: the key of its own Open-in default. */
  repo?: string | null;
  /** Where the agent works, for the status bar under the chat (owner, 2026-11-26). */
  place?: SessionPlace | null;
  /** Taint and target (harness 8.2), when the CLI computed them; absent: no chip. */
  trust?: SessionTrustView | null;
  /** The session's browser tool (leg, account, origin count), when Nexus gave it one; absent: no chip. */
  browser?: SessionBrowserView | null;
}

export interface SessionPlace {
  /** The folder the agent runs in. */
  cwd: string | null;
  /** The project: the repository (or folder) it belongs to, as the Projects grouping labels it. */
  project: string | null;
  /** That project's full path. */
  projectRoot?: string | null;
  branch: string | null;
  /** The folder is a linked worktree, not the main checkout. */
  worktree?: boolean;
  /** Files changed, commits ahead of and behind its upstream; absent: not read. */
  changed?: number | null;
  ahead?: number;
  behind?: number;
  /** The checkouts the session reaches, when several (road-to-projects-that-know-their-repositories 4.2); absent: one. */
  checkouts?: Checkout[];
}

/**
 * The bar over a sub-view of a session — its review, a subagent's transcript — that says where you are and
 * leads back to the session (owner, 2026-11-27). Same height and colour as the session bar it stands in for.
 */
export function SubviewBar({ parentTitle, onBack, icon, label, children }: { parentTitle: string; onBack: () => void; icon?: ReactNode; label: string; children?: ReactNode }) {
  return (
    <div data-subview-bar="" className="flex h-10 shrink-0 items-center gap-2 overflow-hidden border-b border-ac-line bg-ac-panel px-2">
      <button type="button" onClick={onBack} className="inline-flex h-7 min-w-0 shrink items-center gap-1.5 rounded-md px-2 text-[12px] text-ac-muted hover:bg-ac-raise hover:text-ac-text">
        <ArrowLeft className="size-3.5 shrink-0" />
        <span className="truncate">{t("workbench.subview.back", { title: parentTitle })}</span>
      </button>
      <span className="h-4 w-px shrink-0 bg-ac-line" />
      {icon}
      <span className="min-w-0 truncate text-[12.5px] font-medium text-ac-text" title={label}>
        {label}
      </span>
      {children}
    </div>
  );
}

/** A path with the home folder as `~`. Pure. */
export const tildePath = (p: string, home?: string | null): string => {
  const h = home ?? (/^(\/Users\/[^/]+|\/home\/[^/]+)(?=\/|$)/.exec(p)?.[1] ?? null);
  return h && (p === h || p.startsWith(h + "/")) ? "~" + p.slice(h.length) : p;
};

/**
 * The status bar under the chat (owner, 2026-11-26), like an editor's: which
 * project, which folder the agent runs in, which branch — one line, always in
 * the same place. The path copies on click.
 */
export function StatusBar({ place, home, extra }: { place: SessionPlace; /** The home folder, shown as ~; absent: read from the path. */ home?: string | null; /** Controls at its right end, such as the chat's council / arena / panel mode. */ extra?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(id);
  }, [copied]);
  const path = place.cwd ? tildePath(place.cwd, home) : null;
  const sep = <span aria-hidden className="h-3 w-px shrink-0 bg-ac-line" />;
  return (
    <footer role="contentinfo" aria-label={t("workbench.status.aria")} data-status-bar="" className="flex h-7 shrink-0 items-center gap-2.5 bg-ac-frame px-14 text-[11px] text-ac-muted">
      {place.project && (
        <span className="inline-flex min-w-0 shrink-0 items-center gap-1.5" title={place.projectRoot ? t("workbench.status.projectTitle", { root: place.projectRoot }) : t("workbench.status.project")}>
          <FolderGit2 aria-hidden className="size-3.5 shrink-0" />
          <span className="max-w-[200px] truncate font-medium text-ac-soft">{place.project}</span>
        </span>
      )}
      {place.project && path && sep}
      {path && (
        <button
          type="button"
          title={copied ? t("workbench.status.copied") : t("workbench.status.copyTitle", { cwd: place.cwd! })}
          aria-label={t("workbench.status.copyLabel", { cwd: place.cwd! })}
          onClick={() => void navigator.clipboard?.writeText(place.cwd!).then(() => setCopied(true), () => {})}
          className="inline-flex min-w-0 items-center gap-1.5 rounded px-1 hover:bg-ac-raise hover:text-ac-text"
        >
          {/* No icon that comes and goes beside it: the folder turns into a check once copied. */}
          {copied ? <Check aria-hidden className="size-3.5 shrink-0 text-ac-ok-text" /> : <Folder aria-hidden className="size-3.5 shrink-0" />}
          {/* The end of a long path says the most: it truncates at the start. */}
          <span className="truncate font-ac-mono [direction:rtl]">
            <bdi>{path}</bdi>
          </span>
        </button>
      )}
      {(place.branch || place.checkouts) && sep}
      {place.branch && (
        <span className="inline-flex min-w-0 shrink-0 items-center gap-1.5" title={place.worktree ? t("workbench.status.branchWorktree", { branch: place.branch }) : t("workbench.status.branch", { branch: place.branch })}>
          <GitBranch aria-hidden className="size-3.5 shrink-0" />
          <span className="max-w-[220px] truncate font-ac-mono">{place.branch}</span>
          {place.worktree && <span className="inline-flex h-4 items-center rounded border border-ac-line2 px-1 pb-px text-[10px] leading-none text-ac-soft">{t("workbench.status.worktree")}</span>}
          {!!place.ahead && <span title={t("workbench.status.ahead", { count: place.ahead })}>↑{place.ahead}</span>}
          {!!place.behind && <span title={t("workbench.status.behind", { count: place.behind })}>↓{place.behind}</span>}
        </span>
      )}
      <BarCheckouts checkouts={place.checkouts} />
      <span className="ml-auto flex shrink-0 items-center gap-2.5">
        {place.changed != null && place.changed > 0 && (
          <span className="shrink-0" title={tp("workbench.status.changedTitle", place.changed)}>
            {t("workbench.status.changed", { count: place.changed })}
          </span>
        )}
        {extra}
      </span>
    </footer>
  );
}

/** The bar's chips that give way when it is narrow, by what stays longest: the last leaves first, where it runs last of all (8.6). */
/** Each tool's thinking levels, least first: what the popovers offer and the arrow counts along. */
export const THINKING_LEVELS: Record<"claude" | "codex" | "antigravity", string[]> = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  codex: ["minimal", "low", "medium", "high"],
  antigravity: [],
};

/**
 * Thinking as an arrow behind the model: down for the tool's least, up for its
 * most, its levels spread evenly over the five directions between (owner,
 * 2026-11-25: Claude's five levels get five arrows). A level the tool does not
 * list keeps a fixed place on the same scale. Pure.
 */
const ARROWS = [ArrowDown, ArrowDownRight, ArrowRight, ArrowUpRight, ArrowUp] as const;
const FIXED_STEP: Record<string, number> = { minimal: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 4 };
export const thinkingStep = (level: string, tool?: string): number | null => {
  const l = level.toLowerCase();
  const levels = tool ? THINKING_LEVELS[tool as keyof typeof THINKING_LEVELS] : undefined;
  const i = levels ? levels.indexOf(l) : -1;
  if (levels && i >= 0 && levels.length > 1) return Math.round((i * (ARROWS.length - 1)) / (levels.length - 1));
  return FIXED_STEP[l] ?? null;
};
export function ThinkingArrow({ level, tool }: { level: string; /** The session's tool: its own levels set the arrow. */ tool?: string }) {
  const step = thinkingStep(level, tool);
  const name = level[0].toUpperCase() + level.slice(1);
  if (step == null) return <span className="text-ac-muted">{name}</span>;
  const Icon = ARROWS[step];
  const top = level.toLowerCase() === "max";
  return (
    <span data-thinking={level.toLowerCase()} data-step={step} aria-label={t("workbench.thinking", { level: name })} title={t("workbench.thinking", { level: name })} className={cn("inline-flex items-center", top ? "text-ac-text" : "text-ac-muted")}>
      <Icon aria-hidden className="size-3.5" strokeWidth={top ? 2.5 : 2} />
    </span>
  );
}

export const BAR_CHIPS = ["where", "account", "model", "ctx"] as const;
export type BarChipId = (typeof BAR_CHIPS)[number];
/** The ids of the two chips the bar names directly (ids, not copy). */
const CHIP = { account: BAR_CHIPS[1], model: BAR_CHIPS[2] } as const;

/** A chip that left the bar: hidden (never a clipped chip, never an invisible Tab stop). */
const away = (moved: boolean) => (moved ? { hidden: true, style: { display: "none" } } : {});

/** Session-bar chip: opens a popover; a locked chip keeps its shape and says why. */
function BarChip({ children, title, locked, open, chip, moved, onClick }: { children: ReactNode; title: string; locked?: boolean; open?: boolean; chip: BarChipId; moved: boolean; onClick: (e: MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <button
      type="button"
      data-bar-chip={chip}
      {...away(moved)}
      title={title}
      aria-disabled={locked || undefined}
      aria-expanded={locked ? undefined : !!open}
      data-popover-trigger=""
      onClick={locked ? undefined : onClick}
      className={cn(
        "inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-xs",
        open ? "bg-ac-raise text-ac-text shadow-[inset_0_0_0_1px_var(--ac-line2)]" : "text-ac-soft",
        locked ? "cursor-not-allowed opacity-60" : !open && "hover:bg-ac-raise hover:text-ac-text",
      )}
    >
      {children}
      {locked ? <Lock className="size-3 text-ac-muted" /> : <ChevronDown className="size-3 text-ac-muted" />}
    </button>
  );
}

/** A chip's left edge inside the window shell, where its popover anchors. */
const shellX = (e: MouseEvent<HTMLElement>): number => Math.round(inShell(e.currentTarget).left);

export const hostedHint = (): string => t("workbench.hosted.hint");

/**
 * Which chips leave a bar too narrow for them, rightmost first, until the rest
 * fits; measured with every chip shown. Hides them as it goes, so the caller's
 * render only confirms what the DOM already shows.
 */
function fitChips(box: HTMLElement): BarChipId[] {
  const chips = BAR_CHIPS.map((id) => [id, box.querySelector<HTMLElement>(`[data-bar-chip="${id}"]`)] as const).filter((c): c is readonly [BarChipId, HTMLElement] => !!c[1]);
  const show = (el: HTMLElement, on: boolean) => ((el.hidden = !on), (el.style.display = on ? "" : "none"));
  chips.forEach(([, el]) => show(el, true));
  const moved: BarChipId[] = [];
  for (let i = chips.length - 1; i >= 0 && box.scrollWidth > box.clientWidth + 1; i--) {
    show(chips[i][1], false);
    moved.unshift(chips[i][0]);
  }
  return moved;
}

export function SessionBar({ s, openIn, chipOpen, menuOpen, accountWhy, on }: { s: BarSession; openIn: ReactNode; chipOpen?: "model" | "thinking" | null; menuOpen?: boolean; /** Why the account chip cannot open the decision sheet now; absent: it can. */ accountWhy?: string | null; on: { view: (v: "terminal" | "chat") => void; account: () => void; model: (x: number) => void; /** Unused since model and thinking share one chip; kept so callers need not change. */ thinking?: (x: number) => void; /** `moved`: the chips that left the bar, so ⋯ offers them. */ menu: (trigger: HTMLElement, moved: BarChipId[]) => void; /** End… one click away (owner, 2026-11-25): a red ✕ beside ⋯; absent: none. */ end?: () => void; /** Ship…: commit, push and PR in one sheet; absent: none. */ ship?: () => void; /** A hosted terminal session's Compact / confirmed Clear context, run in the terminal sheet; absent: the context chip offers none there. */ context?: (kind: "clear" | "compact") => void } }) {
  useAutoClear(s);
  const t = tone(s.account.fiveH, s.account.protect);
  // 8.6: a chip that does not fit leaves the bar and moves into ⋯, never clipped.
  const clip = useRef<HTMLDivElement>(null);
  const [moved, setMoved] = useState<BarChipId[]>([]);
  useLayoutEffect(() => {
    const box = clip.current;
    if (!box) return;
    const fit = () => {
      const next = fitChips(box);
      setMoved((cur) => (cur.join() === next.join() ? cur : next));
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(fit);
    ro.observe(box);
    return () => ro.disconnect();
  }, [s, accountWhy]);
  const isMoved = (id: BarChipId) => moved.includes(id);
  // A session in the user's own terminal shows both views read-only (the
  // transcript as chat or in terminal style); only a hosted tool without a
  // chat bridge keeps the view it started in.
  const chatOff = s.hosted && !s.chatAvailable;
  const chatWhy = tr("workbench.view.chatWhy");
  return (
    <div className="flex h-10 shrink-0 items-center gap-1 overflow-hidden border-b border-ac-line bg-ac-panel px-2">
      {/* Everything but Open in and ⋯ gives way when the bar is narrow (a side panel open, a small
          window): those two stay whole and clickable, so the session's menus are always reachable. */}
      <div ref={clip} data-bar-clip="" className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
      <div role="radiogroup" aria-label={tr("workbench.view.aria")} className="mr-1 inline-flex h-7 shrink-0 items-center rounded-md border border-ac-line bg-ac-bg p-0.5">
        {(
          [
            ["terminal", tr("workbench.view.terminal"), <SquareTerminal key="t" className="size-3.5" />],
            ["chat", tr("workbench.view.chat"), <MessageSquareText key="c" className="size-3.5" />],
          ] as const
        ).map(([id, label, icon]) => {
          const why = id === "chat" ? (chatOff ? chatWhy : null) : (s.terminalWhy ?? null);
          const off = why !== null;
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={s.view === id}
              aria-disabled={off || undefined}
              title={why ?? (s.hosted ? tr("workbench.view.switches", { label }) : tr("workbench.view.readOnly", { label }))}
              onClick={off ? undefined : () => on.view(id)}
              className={cn("inline-flex h-full items-center gap-1.5 rounded-md px-2 text-xs", s.view === id ? "bg-ac-raise font-medium text-ac-text" : "text-ac-muted", off && "opacity-60")}
            >
              {icon}
              {label}
            </button>
          );
        })}
      </div>
      <span className="mx-1 h-4 w-px shrink-0 bg-ac-line" />
      <BarChip title={accountWhy ?? tr("workbench.account.title", { name: s.account.name })} locked={!!accountWhy} chip={CHIP.account} moved={isMoved("account")} onClick={on.account}>
        <AccountMark color={s.account.color} />
        {s.account.name}
        <span className="ml-1 inline-flex items-center gap-1">
          <span className="relative h-1.5 w-8 rounded-full bg-ac-raise">
            <span className={cn("absolute inset-y-0 left-0 rounded-full", t === "alert" ? "bg-ac-alert" : t === "warn" ? "bg-ac-warn" : "bg-ac-ok")} style={{ width: `${s.account.fiveH ?? 0}%` }} />
          </span>
          {s.account.fiveH != null && <span className={cn("font-ac-mono text-[10.5px]", t === "ok" || t === "none" ? "text-ac-muted" : t === "warn" ? "text-ac-warn-text" : "text-ac-alert-text")}>{s.account.fiveH}%</span>}
        </span>
      </BarChip>
      {/* One chip for model and thinking (owner, 2026-11-24): both opened the same popover. The arrow says the thinking level. */}
      <BarChip title={s.respawnWhy ?? (s.hosted ? tr("actions.lock.modelNext") : tr("actions.lock.terminalModel"))} locked={!s.hosted || !!s.respawnWhy} open={chipOpen === "model" || chipOpen === "thinking"} chip={CHIP.model} moved={isMoved("model")} onClick={(e) => on.model(shellX(e))}>
        {/* Unknown: the field's name, muted — never a dash (gap §5b). */}
        {s.model ? <span title={s.modelId ?? undefined}>{s.model}</span> : <span className="text-ac-muted">{tr("workbench.model")}</span>}
        {s.thinking && <ThinkingArrow level={s.thinking} tool={s.tool ?? s.key.split("/")[0]} />}
      </BarChip>
      {/* The chip is the clear control (D6): share, tokens and cache in its popover, with Compact and Clear context…. */}
      <ContextChip s={s} moved={isMoved("ctx")} onTerminal={on.context} />
      {s.trust && (
        <span className="ml-2 inline-flex shrink-0">
          <TrustChip trust={s.trust} />
        </span>
      )}
      {s.browser && (
        <span className="ml-2 inline-flex shrink-0">
          <BrowserChip browser={s.browser} />
        </span>
      )}
      {/* Where it runs, always visible; the hint gives way first when the bar is narrow. */}
      {s.hosted ? (
        <>
          <span data-bar-chip="where" {...away(isMoved("where"))} className="ml-2 inline-flex shrink-0">
            <Chip kind="status" tone="info" icon={<Server />} title={tr("workbench.hosted.title", { hint: hostedHint() })}>
              {tr("workbench.hosted.chip")}
            </Chip>
          </span>
          {/* The hint belongs to the chip: it leaves with it. */}
          <span {...away(isMoved("where"))} className="ml-1.5 min-w-0 flex-1 truncate text-[11px] text-ac-muted">{hostedHint()}</span>
        </>
      ) : (
        <>
          {/* Proposal C: where it runs is this chip; Focus terminal and Take over are in ⋯. */}
          <span data-bar-chip="where" {...away(isMoved("where"))} className="ml-2 inline-flex shrink-0">
            <Chip kind="meta" icon={<SquareTerminal />} title={tr("workbench.external.title", { where: s.where ?? tr("workbench.external.whereDefault") })}>
              {tr("workbench.external.chip", { where: s.where ?? tr("workbench.external.chipDefault") })}
            </Chip>
          </span>
          <span className="flex-1" />
        </>
      )}
      </div>
      {on.ship && (
        <button type="button" title={tr("ship.openTip")} onClick={on.ship} className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-ac-line bg-ac-bg px-2 text-xs text-ac-soft hover:bg-ac-raise">
          <GitBranch className="size-3.5" />
          {tr("ship.open")}
        </button>
      )}
      {openIn}
      <IconButton {...POPOVER_TRIGGER} label={tr("workbench.bar.actions")} aria-haspopup="menu" aria-expanded={!!menuOpen} className="size-7" onClick={(e) => on.menu(e.currentTarget, moved)}>
        <Ellipsis />
      </IconButton>
      {on.end && (
        <IconButton label={tr("workbench.bar.end")} className="size-7 text-ac-alert-text hover:bg-ac-alert-tint hover:text-ac-alert-text" onClick={on.end}>
          <X />
        </IconButton>
      )}
      <ClearDialogHost s={s} onTerminal={on.context} />
    </div>
  );
}

// ---------- model popover ----------

export interface ModelChoices {
  models: { id: string; label: string; hint: string }[];
  /** The model the session runs, as an id from `models`, when it is one of them. */
  current: string | null;
  thinking: string[];
  currentThinking: string | null;
  /** The thinking level cannot change here (a chat sets it when it starts). */
  thinkingWhy?: string;
}

/** Under the model chip (spec §7.6): the models with only the chosen one checked, thinking as a segmented control. */
export function ModelPopover({ c, tool, onModel, onThinking }: { c: ModelChoices; /** The session's tool (its key's first part); the closing line names it. */ tool?: string; onModel: (id: string) => void; onThinking: (level: string) => void }) {
  return (
    <div role="dialog" aria-label={t("workbench.model.dialog")} className="w-[320px] rounded-xl border border-ac-line2 bg-ac-panel p-3" style={{ boxShadow: "var(--ac-shadow)" }}>
      <MenuSection title={t("workbench.model.section")} className="px-0 pt-0">
      {c.models.map((m) => (
        <button key={m.id} type="button" role="menuitemradio" aria-checked={m.id === c.current} onClick={() => onModel(m.id)} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-ac-raise">
          <span className="inline-flex size-4 items-center justify-center">{m.id === c.current && <Check className="size-3.5 text-ac-brand-text" />}</span>
          <span className="text-[13px] text-ac-text">{m.label}</span>
          <span className="ml-auto text-[11px] text-ac-muted">{m.hint}</span>
        </button>
      ))}
      </MenuSection>
      {c.thinking.length > 0 && (
        <MenuSection title={t("workbench.model.thinking")} className="px-0 pt-3">
          {c.thinkingWhy ? (
            <p className="text-[11px] leading-snug text-ac-muted">{c.thinkingWhy}</p>
          ) : (
            <Segmented size="sm" fill label={t("workbench.model.thinking")} value={c.currentThinking ?? ""} onChange={onThinking} options={c.thinking.map((t) => ({ value: t, label: t[0].toUpperCase() + t.slice(1) }))} />
          )}
        </MenuSection>
      )}
      <p className="mt-2.5 text-[11px] leading-snug text-ac-muted">
        {t("workbench.model.applies")} {tool === "codex" ? t("workbench.model.levels.codex") : tool === "claude" ? t("workbench.model.levels.claude") : t("workbench.model.levels.tool")}
      </p>
    </div>
  );
}

// ---------- blocker strip ----------

/** Only while Summary is closed; with Summary open the same next step shows there, never twice (spec §6.3). */
export function BlockerStrip({ text, action, blocked, summaryOpen, onAction, onDismiss }: { text: string; action: string; /** Why the action cannot run now (the engine is stopped); absent: it can. */ blocked?: string | null; summaryOpen: boolean; onAction: () => void; onDismiss: () => void }) {
  if (summaryOpen) return null;
  return (
    <Strip
      role="alert"
      icon={<CircleX className="text-ac-alert" />}
      end={
        <>
          <Act kind="accent" blocked={blocked} onClick={onAction}>
            {action}
          </Act>
          <IconButton label={t("workbench.dismiss")} className="size-6" onClick={onDismiss}>
            <X />
          </IconButton>
        </>
      }
    >
      {text}
    </Strip>
  );
}

/**
 * The most pressing usage hint for the session (Phase 6): clear or compact a
 * full context, reply while the cache is warm, move before the limit. One at a
 * time, re-read every few seconds (the cache hint counts down); a dismissed hint
 * stays away until its situation changes.
 */
export function HintStrip({ s, dismissed, onDismiss, onAction, canCompact = true, canClear = true, actionWhy }: { s: BarSession; dismissed: ReadonlySet<string>; onDismiss: (stateKey: string) => void; /** `kind`: which of the hint's buttons was pressed (Clear, Compact, Move). */ onAction: (h: Hint, kind?: HintAction) => void; /** Compact reaches only sessions Agent Nexus hosts: elsewhere the hint keeps its words (/compact) and offers no button. */ canCompact?: boolean; /** Clear context reaches Claude chats this window hosts; elsewhere the hint keeps its words (/clear) and offers no button. */ canClear?: boolean; /** Why a hint's action cannot run now; absent: it can. */ actionWhy?: (h: Hint) => string | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(id);
  }, []);
  const hints = sessionHints({ tool: s.tool ?? "", contextPct: s.contextPct, contextTokens: s.contextTokens ?? null, cache: s.cache ?? null, account: { name: s.account.name, fiveH: s.account.fiveH, protect: s.account.protect }, nowMs: now }).filter((h) => !dismissed.has(`${s.key}|${h.stateKey}`));
  const h = hints[0];
  if (!h) return null;
  return (
    <div role="status" data-hint={h.id} className={cn("flex shrink-0 items-center gap-3 border-b border-ac-line px-4 py-1.5", h.tone === "warn" ? "bg-ac-warn-tint" : "bg-ac-panel")}>
      <Lightbulb className={cn("size-4 shrink-0", h.tone === "warn" ? "text-ac-warn-text" : "text-ac-info-text")} />
      <span className="min-w-0 flex-1 text-xs leading-snug text-ac-soft">{h.text}</span>
      {hints.length > 1 && <span className="shrink-0 text-[11px] text-ac-faint">+{hints.length - 1}</span>}
      {(h.actions ?? (h.action ? [h.action] : [])).filter((a) => (a.kind !== "compact" || canCompact) && (a.kind !== "clear" || canClear)).map((a, i) => (
        <Act key={a.kind} kind={i === 0 ? "accent" : undefined} blocked={actionWhy?.(h)} onClick={() => onAction(h, a.kind)}>
          {a.label}
        </Act>
      ))}
      <IconButton label={t("workbench.dismissHint")} className="size-6" onClick={() => onDismiss(`${s.key}|${h.stateKey}`)}>
        <X />
      </IconButton>
    </div>
  );
}

// ---------- a session in the user's own terminal ----------

/**
 * Spec §6.5 with D-mirror (owner, 2026-11-02): Agent Nexus cannot read a
 * terminal it does not host, so instead of a mirror the body shows the
 * session's facts and its last transcript line; a full read-only view comes
 * with the v3.1 timeline reader.
 */
/**
 * Proposal C: no strip of its own. Where it runs is the session bar's chip;
 * Focus terminal, Take over and Copy conversation are in the session's ⋯ menu.
 */
export function ExternalBody({ facts, lastLine, timeline }: { facts: ReactNode; lastLine: string | null; timeline?: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* v3.1: the read-only timeline replaces the facts once it can be read (D-mirror). */}
      {timeline ?? (
        <div className="min-h-0 flex-1 space-y-3 relative overflow-y-auto px-5 py-4 text-[12.5px] text-ac-soft">
          {facts}
          {lastLine && (
            <div className="rounded-[10px] border border-ac-line px-3 py-2 font-ac-mono text-[12px]" style={{ background: "var(--as-term-bg)", color: "var(--as-term-fg)" }}>
              {lastLine}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- system banner ----------

export function SystemBanner({ children, action }: { children: ReactNode; action: ReactNode }) {
  return (
    <div role="alert" className="flex shrink-0 items-center gap-3 border-b border-ac-alert bg-ac-alert-tint px-4 py-2 text-xs text-ac-alert-text">
      <TriangleAlert className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  );
}


/** Why "After this turn" waits: the background service is what switches when the turn
 *  ends. A switch now, a take-over and a send go through the CLI and do not wait. */
export const afterTurnDownWhy = (): string => t("workbench.afterTurnDownWhy");

/** "The engine stopped 2 min ago. Hosted sessions keep running in tmux; Agent Nexus reconnects when it is back."
 *  When the background service belongs to another install, waiting cannot help: the text says so. Pure. */
export function engineDownText(sinceMs: number, nowMs: number, hostedRunning: number, elsewhere?: boolean): string {
  if (elsewhere) return hostedRunning ? tp("workbench.engine.elsewhere.hosted", hostedRunning) : t("workbench.engine.elsewhere.plain");
  const mins = Math.max(1, Math.round((nowMs - sinceMs) / 60_000));
  return hostedRunning ? tp("workbench.engine.down.hosted", hostedRunning, { mins }) : t("workbench.engine.down.plain", { mins });
}

/** The line for a running engine older than this version (1.6): what it cannot do, or that it
 *  does not say, and the restart — the window's form of the CLI's `capabilityNote`. Pure. */
export function olderEngineText(missing: readonly string[] | null): string {
  const command = "agent-nexus engine restart";
  return missing ? t("engines.older.missing", { missing: missing.join(", "), command }) : t("engines.older.unknown", { command });
}

// ---------- terminal look ----------

/** The resolved theme's terminal tokens as an xterm theme (spec §2, §6.4). Pure. */
export function xtermTheme(vars: Record<string, string>, followTheme: boolean): Record<string, string> {
  const names = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"];
  const base = { background: vars["--as-term-bg"], foreground: vars["--as-term-fg"] };
  // Off: the agent's own ANSI colours on the theme's background.
  if (!followTheme) return base;
  return { ...base, ...Object.fromEntries(names.map((n, i) => [n, vars[`--as-ansi-${i}`]]).filter(([, v]) => v)) };
}

/** The boards' terminal type: IBM Plex Mono 12.5 px on a 1.5 CSS line (spec §6.4). */
export const TERMINAL_LOOK = { fontSize: 12.5, lineHeight: 1.5, fontFamily: '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace' } as const;

/**
 * The hosted session's real PTY: `agent-nexus host attach <key>` in xterm (the
 * pty only runs agent-nexus). Closing it ends this view only — tmux keeps the
 * session (spec §6.4: never re-rendered or summarised).
 */
/** How a hosted terminal reads a dropped image and saves an edited one: the app's own commands by default. */
export interface TerminalImageIo {
  read: (path: string) => Promise<string>;
  /** Saves an edited PNG (base64) and resolves to the path the agent is given. */
  save: (png: string) => Promise<string>;
}
/** The image editor draft key of an edited terminal image starts with this (a key, not copy). */
const DRAFT_PREFIX = "term:";
const APP_IMAGE_IO: TerminalImageIo = { read: readImagePath, save: saveEditedImage };

export function HostedTerminal({ sessionKey, vars, followTheme, backend, onExit, promptStrip, onViewTop, title, imageIo = APP_IMAGE_IO }: { sessionKey: string; vars: Record<string, string>; followTheme: boolean; backend: TermBackend; onExit: (code: number | null) => void; /** The strip for the prompt Claude Code's sticky line names (null: no such line now); it replaces that line. */ promptStrip?: (line: string | null) => ReactNode; /** The buffer row at the top of the view (the canvas's long chat). */ onViewTop?: (row: number) => void; /** The session's title, for the image editor's "Back to …". */ title?: string; imageIo?: TerminalImageIo }) {
  const [sticky, setSticky] = useState<string | null>(null);
  // A file dropped anywhere on the terminal is typed as its path, as a terminal app does: the agent attaches it.
  // An image among them also lands in the strip above, to be looked at again or marked up (owner, 2026-11-30).
  const zone = useRef<HTMLDivElement>(null);
  const paste = useRef<((text: string, submit?: boolean) => void) | null>(null);
  const dropOver = useFileDrop(zone, (d) => {
    if (!d.paths.length) return;
    addTerminalImages(sessionKey, d.paths);
    paste.current?.(`${d.paths.map(shellPath).join(" ")} `);
  });
  // The editor opens as a sub-view in place of the terminal, which stays attached underneath.
  const [editing, setEditing] = useState<(TerminalImage & { src: string }) | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const hand = (png: string, message: string, submit: boolean) => {
    setEditing(null);
    imageIo.save(png).then(
      (path) => {
        setSaveError(null);
        addTerminalImages(sessionKey, [path]);
        // The path and the text typed; Return only on ⌘↵. With no text, a space after the path to write on.
        paste.current?.(message ? `${shellPath(path)} ${message}` : `${shellPath(path)} `, submit);
      },
      (e: unknown) => setSaveError(e instanceof Error ? e.message : String(e)),
    );
  };
  // `! <command>` on screen: a click or right-click opens its menu; running it types `!` (Claude Code's bash
  // mode, which a paste does not switch on), then the command, then Return — what the person would type.
  const termRef = useRef<XTerm | null>(null);
  const [cmdMenu, setCmdMenu] = useState<{ command: string; at: { x: number; y: number }; anchor: Element } | null>(null);
  const extend = (term: XTerm, host: HTMLElement) => {
    termRef.current = term;
    const links = bindBangLinks(term, host, (command, at) => setCmdMenu({ command, at, anchor: host }));
    return {
      dispose() {
        links.dispose();
        termRef.current = null;
      },
    };
  };
  const [cmdNote, setCmdNote] = useState<string | null>(null);
  useEffect(() => {
    if (!cmdNote) return;
    const id = setTimeout(() => setCmdNote(null), 4000);
    return () => clearTimeout(id);
  }, [cmdNote]);
  const typeCommand = (command: string, submit: boolean) => {
    const term = termRef.current;
    if (!term) return;
    // Only into an empty prompt: typed onto an unsent draft, Return would send the draft with the command.
    const b = term.buffer.active;
    if (!emptyPrompt(b.getLine(b.baseY + b.cursorY)?.translateToString(true) ?? "")) return setCmdNote(t("ui.command.promptBusy"));
    term.input("!", true);
    term.paste(command);
    if (submit) term.input("\r", true);
    term.focus();
  };
  const draftKey = editing ? `${DRAFT_PREFIX}${sessionKey}#${editing.path}` : "";
  return (
    <>
      {/* Its own slot: a strip keyed by the session would share the terminal's key in this fragment, and React
          then keeps every old strip — one more per session switch (owner, 2026-11-29). */}
      <Fragment key="prompt-strip">{!editing && promptStrip?.(sticky)}</Fragment>
      <TerminalImageStrip key="image-strip" session={sessionKey} read={imageIo.read} openPath={editing?.path} onOpen={(image, src) => (setSaveError(null), setEditing({ ...image, src }))} />
      {editing && (
        <ImageEditor
          key={draftKey}
          src={editing.src}
          name={editing.name}
          parentTitle={title ?? t("workbench.terminal.default")}
          draftKey={draftKey}
          onBack={() => setEditing(null)}
          target="terminal"
          onApply={(png) => hand(png, "", false)}
          onSend={(message, png, submit) => hand(png, message, submit)}
        />
      )}
      {cmdNote && !editing && (
        <p key="command-note" role="status" className="shrink-0 border-b border-ac-line bg-ac-raise px-4 py-1.5 text-xs text-ac-muted">
          {cmdNote}
        </p>
      )}
      {saveError && !editing && (
        <p key="save-error" role="alert" className="shrink-0 border-b border-ac-line bg-ac-alert-tint px-4 py-1.5 text-xs text-ac-alert-text">
          {t("workbench.terminal.saveError", { error: saveError })}
        </p>
      )}
      <div key="terminal-drop" ref={zone} data-terminal-drop="" aria-hidden={editing ? true : undefined} className={cn("relative min-h-0 w-full flex-1", editing ? "hidden" : "flex")}>
        {dropOver && <DropOverlay label={t("workbench.terminal.drop")} />}
        <XtermBox key={sessionKey} args={["host", "attach", sessionKey]} backend={backend} onExit={onExit} look={{ theme: xtermTheme(vars, followTheme), ...TERMINAL_LOOK }} onStickyPrompt={promptStrip ? setSticky : undefined} onViewTop={onViewTop} pasteRef={paste} extend={extend} />
      </div>
      {cmdMenu && (
        <CommandMenu
          key="command-menu"
          command={cmdMenu.command}
          at={cmdMenu.at}
          anchor={cmdMenu.anchor}
          onClose={() => setCmdMenu(null)}
          act={{
            run: () => typeCommand(cmdMenu.command, true),
            insert: () => typeCommand(cmdMenu.command, false),
            copy: () => void navigator.clipboard?.writeText(cmdMenu.command).catch(() => {}),
          }}
        />
      )}
    </>
  );
}
