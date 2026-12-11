/**
 * v3 kit — the few primitives every board shares, so one element looks the
 * same everywhere (UX review round 2):
 *  - Chip: three kinds only (status = tinted, meta = outlined, tag = plain).
 *  - AccountMark: identity as a coloured tick, never a dot (dots = state).
 *  - Act: action buttons with an accent budget — filled only for the one
 *    primary of a surface; everything else outline/ghost.
 *  - PageHeader, BatchBar, Later, Disclosure.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Archive, Check, ChevronDown, ChevronRight, Clock, FolderMinus, Pin, X } from "lucide-react";
import { t } from "../i18n/index.js";
import { cn } from "../lib/utils.js";
import { identityColor } from "../ui/AccountDot.js";
import { Button, IconButton } from "../ui/Button.js";
import type { IdentityColor } from "../vm/types.js";

type Tone = "ok" | "warn" | "alert" | "info";
const STATUS: Record<Tone, string> = {
  ok: "bg-ac-ok-tint text-ac-ok-text",
  warn: "bg-ac-warn-tint text-ac-warn-text",
  alert: "bg-ac-alert-tint text-ac-alert-text",
  info: "bg-ac-info-tint text-ac-info-text",
};

export function Chip({ kind = "meta", tone = "warn", icon, children, title }: { kind?: "status" | "meta" | "tag"; tone?: Tone; icon?: ReactNode; children: ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[11px] font-medium leading-none [&_svg]:size-3",
        kind === "status" && STATUS[tone],
        kind === "meta" && "border border-ac-line2 text-ac-soft",
        kind === "tag" && "bg-ac-raise text-ac-soft",
      )}
    >
      {icon}
      {children}
    </span>
  );
}

/** Corner rule (one scale, everywhere):
 *  0      — window regions that tile edge to edge (title bar, panels, tab strip, terminal)
 *  4px    — small marks: chips, kbd, checkboxes, monograms  (`rounded`)
 *  6px    — everything you click: buttons, rows, tabs, inputs, menu items  (`rounded-md`)
 *  10px   — containers inside a page: cards, boxes, bars  (`rounded-[10px]`)
 *  12px   — floating layers: menus, popovers, dialogs  (`rounded-xl`)
 *  pill   — only dots and meters
 *  State language: hover / keyboard cursor = raise fill only; chosen option in a list = check;
 *  where you are (tab, row, rail button, nav item) = the Marker.
 *  Selection is always the same Marker: a rounded frame whose leading edge is the accent — left on items, top on tabs, never an inset shadow. */
/** `neutral` is kept for callers that want no accent; the session list and the limits mark where you are in the accent (owner, 2026-11-24). */
export function Marker({ side = "left", tone = "brand" }: { side?: "left"; tone?: "brand" | "warn" | "neutral" }) {
  const lead = tone === "warn" ? "border-l-ac-warn" : tone === "neutral" ? "border-l-ac-text" : "border-l-ac-brand";
  void side;
  const bar = tone === "warn" ? "bg-ac-warn" : tone === "neutral" ? "bg-ac-text" : "bg-ac-brand";
  // Same frame as the active tab, turned 90°: a 1px line around the rounded item, its left side in the
  // tone, plus a straight 2px bar inside it (owner, 2026-11-24): a thick border bent around the corners
  // thinned out at the top and bottom and read as cut off.
  return (
    <span aria-hidden className={cn("pointer-events-none absolute inset-0 rounded-md border border-ac-line", lead)}>
      <span className={cn("absolute -left-px bottom-1 top-1 w-[2px] rounded-full", bar)} />
    </span>
  );
}

/** Account identity: a 3×12 tick in the account colour (never a dot). */
export function AccountMark({ color, className }: { color: IdentityColor; className?: string }) {
  return <span aria-hidden data-account-mark="" className={cn("inline-block h-3 w-[3px] shrink-0 rounded-full", className)} style={{ background: identityColor(color) }} />;
}

/** Action button. `primary` = the one filled button of a surface; `accent` = outline in accent text. */
export function Act({
  kind = "secondary",
  children,
  className,
  title,
  kbd,
  onClick,
  disabled,
  blocked,
  expanded,
}: {
  kind?: "primary" | "accent" | "secondary" | "ghost" | "danger";
  children: ReactNode;
  className?: string;
  title?: string;
  kbd?: string;
  onClick?: () => void;
  disabled?: boolean;
  /** Why the control cannot act now: it stays focusable and says so (tooltip, accessible description). */
  blocked?: string | null;
  /** A toggle: whether what it unfolds is open (aria-expanded). */
  expanded?: boolean;
}) {
  const off = { ...(blocked ? { "aria-disabled": true, "aria-description": blocked } : {}), ...(expanded === undefined ? {} : { "aria-expanded": expanded }) };
  if (blocked) {
    title = blocked;
    onClick = undefined;
  }
  if (kind === "accent")
    return (
      <button
        type="button"
        title={title}
        onClick={onClick}
        disabled={disabled}
        {...off}
        className={cn(
          "inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-ac-brand-line px-2.5 text-xs font-medium text-ac-brand-text hover:bg-ac-brand-tint [&_svg]:size-3.5",
          blocked && "cursor-default opacity-70 hover:bg-transparent",
          className,
        )}
      >
        {children}
        {kbd && <span className="font-ac-mono text-[11px] opacity-70">{kbd}</span>}
      </button>
    );
  return (
    <Button size="sm" variant={kind} className={cn("[&_svg]:size-3.5", blocked && "cursor-default opacity-70", className)} title={title} onClick={onClick} disabled={disabled} {...off}>
      {children}
      {kbd && <span className="font-ac-mono text-[11px] opacity-70">{kbd}</span>}
    </Button>
  );
}

/** One page header for every page (Accounts, Library, Sessions, Review, Settings, Tools). */
export function PageHeader({ eyebrow, title, sub, actions }: { eyebrow?: string; title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow && <div className="mb-1 text-xs text-ac-muted">{eyebrow}</div>}
        <h1 className="text-[20px] font-semibold leading-7 tracking-tight text-ac-text">{title}</h1>
        {sub && <p className="mt-1 text-[13px] text-ac-muted">{sub}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

/** The same batch bar in the Sessions window and the sessions table. */
export interface BatchActions {
  onClear: () => void;
  onPin: () => void;
  onArchive: () => void;
  onClean: () => void;
  onEnd: () => void;
}

/**
 * A tooltip that shows at once on hover and keyboard focus, under its control, right-aligned
 * (owner, 2026-11-25: the native title shows late or not at all inside the design canvas).
 */
const TIP_BOX = "pointer-events-none w-max max-w-[220px] rounded-md border border-ac-line2 bg-ac-panel px-2 py-1 text-[11px] leading-snug text-ac-text shadow-[var(--ac-shadow)]";

/**
 * A tooltip under a control, right-aligned to it. While shown it sits on the window shell, not in the
 * pane, so a pane that scrolls or clips (a tool window's list) never cuts it (owner, 2026-11-27); it
 * stays inside the window, shifted left or right as needed. Outside a shell (tests) it stays inline.
 */
// Focus opens a tip only when the keyboard moved it there: focus the app sets (restoring an opener, the window
// coming forward) is not the user asking what a control does.
let keyboard = false;
if (typeof window !== "undefined") {
  document.addEventListener("keydown", (e) => void (!e.metaKey && !e.ctrlKey && !e.altKey && (keyboard = true)), true);
  document.addEventListener("pointerdown", () => void (keyboard = false), true);
  window.addEventListener("blur", () => void (keyboard = false));
}

export function Tip({ text, children }: { text: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [at, setAt] = useState<{ shell: HTMLElement; top: number; right: number; left: number; width: number } | null>(null);
  const show = () => {
    const el = ref.current;
    const shell = el?.closest("[data-v3-shell]") as HTMLElement | null;
    if (!el || !shell) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const r = inShell(el);
      setAt({ shell, top: r.bottom + 4, right: r.right, left: r.left, width: r.width });
    }, 150);
  };
  const hide = () => {
    if (timer.current) clearTimeout(timer.current);
    setAt(null);
  };
  return (
    <span ref={ref} className="group/tip relative inline-flex" onMouseEnter={show} onMouseLeave={hide} onFocus={() => keyboard && show()} onBlur={hide}>
      {children}
      {at ? (
        createPortal(<TipOnShell text={text} at={at} />, at.shell)
      ) : (
        <span role="tooltip" className={cn(TIP_BOX, "absolute right-0 top-full z-30 mt-1 opacity-0", !ref.current?.closest("[data-v3-shell]") && "transition-opacity delay-150 group-focus-within/tip:opacity-100 group-hover/tip:opacity-100")}>
          {text}
        </span>
      )}
    </span>
  );
}

function TipOnShell({ text, at }: { text: string; at: { top: number; right: number; left: number; width: number } }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [left, setLeft] = useState<number | null>(null);
  useLayoutEffect(() => {
    const w = ref.current?.offsetWidth ?? 0;
    // Right-aligned to the control; kept 4 px inside the window on both sides.
    setLeft(Math.max(4, Math.min(at.right - w, at.width - w - 4)));
  }, [at, text]);
  return (
    <span ref={ref} role="tooltip" className={cn(TIP_BOX, "absolute z-50")} style={{ top: at.top, left: left ?? at.right, visibility: left == null ? "hidden" : undefined }}>
      {text}
    </span>
  );
}

/** A count in a pill, as the Sessions window's tabs show it ("Needs you 6"); warn pulses softly. */
export function CountBadge({ n, tone }: { n: number; tone?: "warn" }) {
  return <span className={cn("ml-1 inline-flex h-4 min-w-[18px] items-center justify-center rounded-full px-1.5 text-[11px] font-normal tabular-nums leading-none", tone === "warn" ? "ac-nudge bg-ac-warn-tint text-ac-warn-text" : "bg-ac-line text-ac-soft")}>{n}</span>;
}

export function BatchBar({ count, compact, className, actions }: { count: number; compact?: boolean; className?: string; actions: BatchActions }) {
  const none = count === 0;
  // The list's bar (owner, 2026-11-25): no End here, each icon says what it does and waits for a selection.
  const icon = (label: string, onClick: () => void, glyph: ReactNode) => (
    <Tip text={none ? t("kit.batch.selectFirst", { label }) : label}>
      <IconButton label={label} className="size-7 disabled:cursor-not-allowed disabled:opacity-70 disabled:hover:bg-transparent" disabled={none} onClick={onClick}>
        {glyph}
      </IconButton>
    </Tip>
  );
  return (
    <div className={cn("flex items-center gap-1.5 rounded-[10px] border border-ac-line2 bg-ac-raise px-2 py-1.5", className)}>
      <IconButton label={t("kit.batch.clear")} className="size-6" onClick={actions.onClear}>
        <X />
      </IconButton>
      <span className="mr-auto whitespace-nowrap text-xs text-ac-text">{t("kit.batch.selected", { count })}</span>
      {compact ? (
        <>
          {icon(count ? t("kit.batch.pinCount", { count }) : t("kit.batch.pinSelected"), actions.onPin, <Pin />)}
          {icon(count ? t("kit.batch.archiveCount", { count }) : t("kit.batch.archiveSelected"), actions.onArchive, <Archive />)}
          {icon(t("kit.batch.cleanTip"), actions.onClean, <FolderMinus />)}
        </>
      ) : (
        <>
          <Act onClick={actions.onPin}>
            <Pin /> {t("kit.batch.pin")}
          </Act>
          <Act onClick={actions.onArchive}>
            <Archive /> {t("kit.batch.archive")}
          </Act>
          <Act title={t("kit.batch.cleanTitle")} onClick={actions.onClean}>
            <FolderMinus /> {t("kit.batch.clean")}
          </Act>
          <Act kind="danger" onClick={actions.onEnd}>
            {t("kit.batch.end")}
          </Act>
        </>
      )}
    </div>
  );
}

export function Later({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" title={t("kit.later")} onClick={onClick} className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-ac-muted hover:bg-ac-raise hover:text-ac-text">
      <Clock className="size-3.5" />
    </button>
  );
}

export function Disclosure({ open, label, children, onToggle }: { open?: boolean; label: ReactNode; children?: ReactNode; onToggle: () => void }) {
  return (
    <div>
      <button type="button" aria-expanded={!!open} onClick={onToggle} className="inline-flex items-center gap-1 text-xs text-ac-muted hover:text-ac-text">
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        {label}
      </button>
      {open && <div className="mt-1.5">{children}</div>}
    </div>
  );
}

/** Small caps section label — the only label style inside tool windows and sheets. */
export function Label({ children, aside, className }: { children: ReactNode; aside?: ReactNode; className?: string }) {
  return (
    <div className={cn("mb-1.5 flex h-5 items-center gap-2", className)}>
      <span className="ac-caps shrink-0 whitespace-nowrap">{children}</span>
      {aside && (
        <span className="ml-auto min-w-0 truncate text-[11px] text-ac-muted" title={typeof aside === "string" ? aside : undefined}>
          {aside}
        </span>
      )}
    </div>
  );
}

/** Percent/time formatting: "94%", "5h", "1h 18m" — one format everywhere (spec §3.6). */
export const pct = (n: number | null | undefined) => (n == null ? "—" : `${Math.round(n)}%`);

/** "45s", "5m", "5h", "1h 18m", "2d 5h": the two largest units, the second only when it is not zero. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const u = (k: "d" | "h" | "m" | "s", n: number) => t(`kit.dur.${k}`, { n });
  if (d) return h ? `${u("d", d)} ${u("h", h)}` : u("d", d);
  if (h) return m ? `${u("h", h)} ${u("m", m)}` : u("h", h);
  if (m) return u("m", m);
  return u("s", s);
}

/** How long ago: "now" under a minute, else "21m ago", "1h 18m ago" — the one relative time of rows, peek and table. */
export const ago = (ms: number) => (ms < 60_000 ? t("ui.ago.now") : t("ui.ago.ago", { age: duration(ms) }));

/** "↻ 1h 18m" until a window resets. */
export const resetIn = (ms: number) => `↻ ${duration(ms)}`;

/** "14m old" for stale data; "checked 1m ago" for a fresh reading. */
export const age = (ms: number) => t("kit.age", { age: duration(ms) });
export const checkedAgo = (ms: number) => (ms < 60_000 ? t("kit.checked.now") : t("kit.checked.ago", { age: duration(ms) }));

/** The box of a checkbox: neutral fill and a check when on, so on and off never read alike at any size. */
export function CheckMark({ checked, size = 16, className, role }: { checked: boolean; size?: 14 | 16; className?: string; role?: "checkbox" }) {
  return (
    <span role={role} aria-checked={role ? checked : undefined} aria-hidden={role ? undefined : true} className={cn("inline-flex shrink-0 items-center justify-center rounded border text-ac-bg", size === 14 ? "size-3.5" : "size-4", checked ? "border-ac-text bg-ac-text" : "border-ac-line2", className)}>
      {checked && <Check strokeWidth={3} className={size === 14 ? "size-2.5" : "size-3"} />}
    </span>
  );
}

/** The one checkbox (boards "decide", "table", "new"): a rounded square, filled with the neutral text colour when on — orange means "needs you" (5.1). */
export function CheckBox({ checked, onChange, label, size = 16, children }: { checked: boolean; onChange: () => void; label?: string; size?: 14 | 16; children?: ReactNode }) {
  return (
    <label className={cn("inline-flex shrink-0 cursor-pointer items-center gap-2", children && "text-xs text-ac-soft")} onClick={(e) => e.stopPropagation()}>
      <input type="checkbox" className="peer sr-only" aria-label={label} checked={checked} onChange={onChange} />
      <CheckMark checked={checked} size={size} className="peer-focus-visible:ring-2 peer-focus-visible:ring-ac-brand-line" />
      {children}
    </label>
  );
}

/**
 * An element's box in its window shell's own pixels. A zoomed view (the design
 * canvas, browser zoom on a transformed parent) scales what the screen measures,
 * but the shell places its layers in unscaled pixels: without this a layer
 * lands too far up and left wherever the window is drawn smaller. Pure on the DOM.
 */
export function inShell(el: Element): { top: number; left: number; bottom: number; right: number; width: number } {
  const shell = el.closest("[data-v3-shell]") as HTMLElement | null;
  const r = el.getBoundingClientRect();
  const box = shell?.getBoundingClientRect();
  if (!shell || !box) return { top: r.top, left: r.left, bottom: r.bottom, right: r.right, width: r.width };
  const k = shell.offsetWidth ? box.width / shell.offsetWidth || 1 : 1;
  return { top: (r.top - box.top) / k, left: (r.left - box.left) / k, bottom: (r.bottom - box.top) / k, right: (r.right - box.left) / k, width: shell.offsetWidth || box.width };
}

/** The IDE strip under the session bar (owner, 2026-11-27): icon · one or two lines of text ·
 *  its controls at the end; `below` unfolds under the row. The blocker strip and the last-message
 *  strip are both this, so they look alike. */
export function Strip({ icon, children, end, below, role, label }: { icon: ReactNode; children: ReactNode; end?: ReactNode; below?: ReactNode; role?: "alert" | "note"; label?: string }) {
  return (
    <div role={role} aria-label={label} className="shrink-0 border-b border-ac-line bg-ac-panel">
      <div className="flex items-center gap-3 px-4 py-2">
        <span className="inline-flex shrink-0 [&_svg]:size-4">{icon}</span>
        <div className="min-w-0 flex-1 text-xs leading-snug text-ac-soft">{children}</div>
        {end}
      </div>
      {below}
    </div>
  );
}
