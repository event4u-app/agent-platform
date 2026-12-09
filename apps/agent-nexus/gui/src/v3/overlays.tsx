/**
 * The overlays of the Sessions window (spec §7.1–§7.4): the ⌘K palette, the
 * ⌃Tab switcher, the hover peek card and the inbox popover. Adapted from the
 * reference boards; the data comes in as props. The cursor row of a list has
 * the raise fill (hover language); the current pick of the switcher has the
 * Marker (where you are).
 */

import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowRight, Boxes, Check, GitBranch, Hash, Search } from "lucide-react";
import { cn } from "../lib/utils.js";
import { SessionStateIcon } from "../ui/SessionStateIcon.js";
import { Kbd } from "../ui/Typography.js";
import type { IdentityColor, SessionState } from "../vm/types.js";
import { AccountMark, Chip, Label, Marker, ago } from "./kit.js";
import { NeedRow, shotLabel, type NeedItem } from "./needs.js";
import { useModalFocus } from "./focus.js";
import { MenuSection } from "./menus.js";
import { t, tp } from "../i18n/index.js";
import { secondaryOf } from "./palette-commands.js";

/** A modal layer over the window: it takes focus, traps Tab and closes on Esc (focus.ts). */
function Overlay({ children, top = 72, onClose }: { children: ReactNode; top?: number; onClose: () => void }) {
  const scrim = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useModalFocus(scrim, box, onClose);
  return (
    <div ref={scrim} className="absolute inset-0 z-10 flex justify-center" style={{ background: "var(--ac-scrim)", paddingTop: top }} onClick={onClose}>
      <div ref={box} tabIndex={-1} onClick={(e) => e.stopPropagation()} className="h-fit outline-none">
        {children}
      </div>
    </div>
  );
}

// ---------- ⌘K palette ----------

export interface PaletteEntry {
  id: string;
  /** `projects`: a stored project (road-to-projects-that-know-their-repositories 3.5); opening it opens the Projects page on it. */
  group: "sessions" | "projects" | "branches" | "commands";
  title: string;
  meta?: string;
  /** Shown on the cursor row, e.g. "↵ Resume…" or "⌘⇧M". */
  hint?: string;
  /** What ⌘↵ (Ctrl+↵ off macOS) does on the row: `tab` opens it in a new tab, `resume` resumes the session. Absent: see `secondaryOf` (palette-commands.ts). */
  secondary?: "tab" | "resume";
  state?: SessionState;
  /** Older than a week: shown under "All" only. */
  old?: boolean;
}

const GROUP_LABEL = {
  get sessions() {
    return t("palette.groupSessions");
  },
  get projects() {
    return t("projects.stripe");
  },
  get branches() {
    return t("palette.groupBranches");
  },
  get commands() {
    return t("palette.groupCommands");
  },
};
const GROUPS = ["sessions", "projects", "branches", "commands"] as const;
type PaletteTab = "all" | PaletteEntry["group"];
const PALETTE_TABS: { id: PaletteTab; label: string }[] = [
  {
    id: "all",
    get label() {
      return t("palette.scopeAll");
    },
  },
  {
    id: "sessions",
    get label() {
      return t("palette.groupSessions");
    },
  },
  {
    id: "projects",
    get label() {
      return t("projects.stripe");
    },
  },
  {
    id: "branches",
    get label() {
      return t("palette.groupBranches");
    },
  },
  {
    id: "commands",
    get label() {
      return t("palette.groupCommands");
    },
  },
];

/** Entries matching every word of the query; `>` limits to commands. Pure. */
export function filterPalette(entries: readonly PaletteEntry[], query: string, scope: "all" | "week"): PaletteEntry[] {
  const commandsOnly = query.trimStart().startsWith(">");
  const words = query.replace(/^\s*>/, "").toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter(
    (e) => (!commandsOnly || e.group === "commands") && (scope === "all" || !e.old) && words.every((w) => `${e.title} ${e.meta ?? ""}`.toLowerCase().includes(w)),
  );
}

export function Palette({ entries, onOpen, onClose, platform = "mac" }: { entries: PaletteEntry[]; /** `secondary`: ⌘↵ asked for the row's own secondary action (resume). */ onOpen: (e: PaletteEntry, newTab: boolean, secondary?: "resume") => void; onClose: () => void; /** ⌘↵ on macOS, Ctrl+↵ elsewhere. */ platform?: "mac" | "other" }) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"all" | "week">("all");
  const [cursor, setCursor] = useState(0);
  // Tabs as in PhpStorm's Search Everywhere (owner, 2026-11-25): All, or one kind; Tab / ⇧Tab steps through them.
  const [tab, setTab] = useState<PaletteTab>("all");
  const hits = useMemo(() => filterPalette(entries, query, scope), [entries, query, scope]);
  const ordered = GROUPS.filter((g) => tab === "all" || tab === g).flatMap((g) => hits.filter((h) => h.group === g));
  const pick = (t: PaletteTab) => (setTab(t), setCursor(0));
  const key = (e: KeyboardEvent) => {
    if (e.key === "Tab") {
      const i = PALETTE_TABS.findIndex((t) => t.id === tab);
      pick(PALETTE_TABS[(i + (e.shiftKey ? PALETTE_TABS.length - 1 : 1)) % PALETTE_TABS.length].id);
    } else if (e.key === "ArrowDown") setCursor((c) => Math.min(c + 1, ordered.length - 1));
    else if (e.key === "ArrowUp") setCursor((c) => Math.max(c - 1, 0));
    else if (e.key === "Enter" && ordered[cursor]) {
      const hit = ordered[cursor];
      if (!(platform === "mac" ? e.metaKey : e.ctrlKey)) onOpen(hit, false);
      else {
        const sec = secondaryOf(hit);
        if (sec === "resume") onOpen(hit, false, "resume");
        else onOpen(hit, sec === "tab");
      }
    }
    else if (e.key === "Escape") onClose();
    else return;
    e.preventDefault();
  };
  let row = -1;
  const mod = platform === "mac" ? "⌘↵" : "Ctrl+↵";
  const onRow = ordered[cursor];
  const onRowSecondary = onRow ? secondaryOf(onRow) : null;
  return (
    <Overlay onClose={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t("palette.dialog")} className="w-[640px] overflow-hidden rounded-xl border border-ac-line2 bg-ac-panel" style={{ boxShadow: "var(--ac-shadow)" }}>
        <div className="flex h-12 items-center gap-2.5 border-b border-ac-line px-4">
          <Search className="size-4 text-ac-muted" />
          <input
            data-autofocus
            data-palette
            aria-label={t("palette.search")}
            value={query}
            onChange={(e) => (setQuery(e.target.value), setCursor(0))}
            onKeyDown={key}
            placeholder={t("palette.placeholder")}
            className="flex-1 bg-transparent text-[14px] text-ac-text outline-none placeholder:text-ac-muted"
          />
          <span className="ml-auto flex gap-1">
            <button type="button" onClick={() => setScope("all")}>
              <Chip kind={scope === "all" ? "meta" : "tag"}>{t("palette.scopeAll")}</Chip>
            </button>
            <button type="button" onClick={() => setScope("week")}>
              <Chip kind={scope === "week" ? "meta" : "tag"}>{t("palette.scopeWeek")}</Chip>
            </button>
          </span>
        </div>
        <div role="tablist" aria-label={t("palette.tabsLabel")} className="flex h-9 items-end gap-1 border-b border-ac-line px-3">
          {PALETTE_TABS.map((t) => {
            const n = t.id === "all" ? hits.length : hits.filter((h) => h.group === t.id).length;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                tabIndex={-1}
                onClick={() => pick(t.id)}
                className={cn("-mb-px inline-flex h-8 items-center gap-1.5 border-b-2 px-2.5 text-[12px]", tab === t.id ? "border-ac-brand font-medium text-ac-text" : "border-transparent text-ac-muted hover:text-ac-text")}
              >
                {t.label}
                <span className="text-[11px] tabular-nums text-ac-faint">{n}</span>
              </button>
            );
          })}
          <span className="ml-auto pb-2 text-[11px] text-ac-faint">
            <Kbd>Tab</Kbd> {t("palette.tabNext")}
          </span>
        </div>
        <div className="max-h-[520px] relative overflow-y-auto p-2">
          {GROUPS.filter((g) => tab === "all" || tab === g).map((g) => {
            const list = ordered.filter((h) => h.group === g);
            if (!list.length) return null;
            return (
              <div key={g}>
                <Label className="mt-1 px-2">{GROUP_LABEL[g]}</Label>
                {list.map((h) => {
                  row++;
                  const on = row === cursor;
                  return (
                    <div key={h.id} role="option" aria-selected={on} onClick={() => onOpen(h, false)} className={cn("flex h-9 items-center gap-2.5 rounded-md px-2.5", on && "bg-ac-raise")}>
                      <span className="inline-flex size-4 shrink-0 items-center justify-center text-ac-muted [&_svg]:size-4">
                        {h.state ? <SessionStateIcon state={h.state} /> : g === "branches" ? <Hash /> : g === "projects" ? <Boxes /> : <ArrowRight />}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[13px] text-ac-text">{h.title}</span>
                      {h.meta && <span className="shrink-0 truncate text-[11px] text-ac-muted">{h.meta}</span>}
                      {on && (h.hint ?? (secondaryOf(h) === "resume" ? `${mod} ${t("palette.hintResume")}` : null)) && <Kbd>{h.hint ?? `${mod} ${t("palette.hintResume")}`}</Kbd>}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {!ordered.length && <div className="px-2.5 py-3 text-[13px] text-ac-muted">{t("palette.nothing")}</div>}
        </div>
        <div className="flex items-center gap-3 border-t border-ac-line px-4 py-2 text-[11px] text-ac-muted">
          <span>
            <Kbd>↑↓</Kbd> {t("palette.footMove")}
          </span>
          <span>
            <Kbd>↵</Kbd> {onRow?.group === "commands" && !onRow.id.startsWith("page:") ? t("palette.footRun") : t("palette.footOpen")}
          </span>
          {onRowSecondary && (
            <span>
              <Kbd>{mod}</Kbd> {onRowSecondary === "resume" ? t("palette.secResume") : t("palette.secTab")}
            </span>
          )}
          <span className="ml-auto">
            <Kbd>{">"}</Kbd> {t("palette.footCommands")}
          </span>
        </div>
      </div>
    </Overlay>
  );
}

// ---------- ⌃Tab switcher ----------

export interface RecentSession {
  key: string;
  title: string;
  state: SessionState;
  account: string;
  color: IdentityColor;
  branch: string | null;
  needsYou: boolean;
  /** The key that picks its tab (⌘1–9); absent when it has no such tab. */
  hint?: string;
}

export function Switcher({ recent, pick, onClose }: { recent: RecentSession[]; pick: number; onClose: () => void }) {
  return (
    <Overlay top={160} onClose={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t("overlays.recent")} className="w-[520px] overflow-hidden rounded-xl border border-ac-line2 bg-ac-panel p-2" style={{ boxShadow: "var(--ac-shadow)" }}>
        <Label className="px-2 pt-1" aside={t("overlays.recentAside")}>
          {t("overlays.recent")}
        </Label>
        {recent.map((s, i) => (
          <div key={s.key} aria-current={i === pick ? "true" : undefined} className={cn("relative flex h-11 items-center gap-2.5 rounded-md px-2.5", i === pick && "bg-ac-raise")}>
            {i === pick && <Marker />}
            <SessionStateIcon state={s.state} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] text-ac-text">{s.title}</span>
              <span className="flex items-center gap-1.5 text-[11px] text-ac-muted">
                <AccountMark color={s.color} className="h-2.5" /> {s.account} · <span className="truncate font-ac-mono text-[11px]">{s.branch ?? t("overlays.noRepo")}</span>
              </span>
            </span>
            {s.needsYou && (
              <Chip kind="status" tone="warn">
                {t("overlays.needsYouChip")}
              </Chip>
            )}
            {s.hint && <span className="font-ac-mono text-[11px] text-ac-muted">{s.hint}</span>}
          </div>
        ))}
      </div>
    </Overlay>
  );
}

// ---------- hover peek ----------

export interface PeekFacts {
  title: string;
  state?: SessionState;
  /** Unknown for a subagent: the engine keeps no time of its own for one. */
  lastActiveMs: number | null;
  tool: string;
  account: string;
  color: IdentityColor;
  model: string | null;
  thinking: string | null;
  branch: string | null;
  pr: { number: number; state: string } | null;
  children: number;
  lastLine: string | null;
}

export function PeekCard({ f, nowMs }: { f: PeekFacts; nowMs: number }) {
  return (
    <div role="tooltip" className="w-[300px] rounded-xl border border-ac-line2 bg-ac-panel p-3" style={{ boxShadow: "var(--ac-shadow)" }}>
      <div className="flex items-center gap-2">
        {f.state && <SessionStateIcon state={f.state} />}
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ac-text">{f.title}</span>
        {f.lastActiveMs != null && <span className="shrink-0 text-[11px] text-ac-muted">{ago(nowMs - f.lastActiveMs)}</span>}
      </div>
      <div className="mt-1.5 space-y-1 text-xs text-ac-muted">
        <div className="flex items-center gap-2 text-ac-soft">
          <AccountMark color={f.color} /> {[f.tool, f.account, f.model, f.thinking].filter(Boolean).join(" · ")}
        </div>
        <div className="flex min-w-0 items-center gap-1.5">
          <GitBranch className="size-3.5 shrink-0" />
          <span className="truncate">
            {f.branch ?? t("overlays.noRepo")}
            {f.pr ? ` · #${f.pr.number} ${f.pr.state}` : ""}
            {f.children > 0 ? ` · ${tp("overlays.children", f.children)}` : ""}
          </span>
        </div>
        {f.lastLine && <div className="truncate font-ac-mono text-[11px]">{f.lastLine}</div>}
      </div>
    </div>
  );
}

// ---------- inbox popover ----------

export interface DoneItem {
  id: string;
  who: string;
  what: string;
  doneAt: string;
  /** The session it was about; absent: not about a session. */
  session?: string;
  /** Kept only for a screenshot ask, which the window words itself; absent: shown as the CLI wrote it. */
  kind?: string;
}

/** `always`: whether ⇧↵ (allow always) answers that item — only a chat this window runs; absent means none. */
export function InboxPopover({ items, history, focusedId, nowMs, onVerb, onDecide, onShot, canAttach, labelOf, onAllLater, always = () => false, sheet }: { items: NeedItem[]; history: DoneItem[]; focusedId: string | null; nowMs: number; onVerb: (n: NeedItem) => void; /** Accept or decline an MCP proposal in its row. */ onDecide?: (n: NeedItem, decision: "accept" | "decline") => void; /** Attach or dismiss a screenshot request in its row (9.2). */ onShot?: (n: NeedItem, op: "attach" | "dismiss") => void; canAttach?: (n: NeedItem) => boolean; labelOf?: (key: string) => string; onAllLater: () => void; always?: (n: NeedItem) => boolean; /** The whole height of the window under the title bar, as v2's notifications sheet (owner, 2026-11-24). */ sheet?: boolean; }) {
  const focus = focusedId ?? items[0]?.id ?? null;
  return (
    <div role="dialog" data-needs-zone="" aria-label={t("overlays.needsYou")} className={cn("w-[420px] bg-ac-panel p-2", sheet ? "h-full overflow-y-auto border-l border-ac-line2" : "rounded-xl border border-ac-line2")} style={{ boxShadow: "var(--ac-shadow)" }}>
      <div className="flex h-8 items-center gap-2 px-2">
        <span className="ac-caps">{t("overlays.needsYou")}</span>
        {items.length > 0 && (
          <>
            <span className="text-[11px] text-ac-muted">{t("overlays.inboxKeys")}</span>
            <button type="button" onClick={onAllLater} className="ml-auto text-[11px] text-ac-muted hover:text-ac-text">
              {t("overlays.allLater")}
            </button>
          </>
        )}
      </div>
      {items.length === 0 && <p className="px-2 py-2 text-[12px] text-ac-muted">{t("overlays.nothing")}</p>}
      {items.map((n) => (
        <NeedRow key={n.id} n={n} focused={n.id === focus} always={always(n)} onVerb={onVerb} onDecide={onDecide} onShot={onShot} canAttach={canAttach?.(n)} sessionLabel={shotLabel(n, labelOf)} />
      ))}
      {history.length > 0 && (
        <>
          <MenuSection title={t("overlays.earlier")} className="mt-1">
          {history.map((h) => (
            <div key={`${h.id}-${h.doneAt}`} className="flex h-6 items-center gap-2 px-2 text-[12px]">
              <Check className="size-3.5 text-ac-ok" />
              <span className="min-w-0 flex-1 truncate text-ac-soft">
                {h.kind === "shot" ? t("needs.shot.done", { who: h.who }) : `${h.who} ${h.what}`}
              </span>
              <span className="shrink-0 text-[11px] text-ac-faint">{ago(nowMs - Date.parse(h.doneAt))}</span>
            </div>
          ))}
          </MenuSection>
        </>
      )}
    </div>
  );
}
