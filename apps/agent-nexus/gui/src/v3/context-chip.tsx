/**
 * The context chip (road-to-a-window-that-keeps-its-conversation D6, 3.3): the share the context is full, with a popover
 * that says tokens and cache and offers "Compact" and "Clear context…" — the same actions `/compact`, `/clear` and the
 * hint strip run. Clearing is for Claude and Codex chats (D9), and a hosted Claude terminal; a session in the user's own terminal is read-only.
 */

import { useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ChevronDown } from "lucide-react";

import { cn } from "../lib/utils.js";
import { t } from "../i18n/index.js";
import { formatCacheLine, type SessionCache } from "../transforms.js";
import { inShell } from "./kit.js";
import { Anchored, Menu, POPOVER_TRIGGER, type MenuItem } from "./menus.js";
import { contextAction, refusalOf, refusalText, useChatHandle, type ChatHandle } from "./clear-context.js";
import { tokensLine } from "./clear-dialog.js";
import { clearsContext, clearsInTerminal } from "./hints.js";

export interface ChipSession {
  key: string;
  hosted: boolean;
  tool?: string;
  contextPct: number | null;
  contextTokens?: number | null;
  windowTokens?: number | null;
  cache?: SessionCache | null;
}

/** What each of the two actions can do now, and why not: the popover's two rows. Pure. */
export function contextOffers(s: Pick<ChipSession, "hosted" | "tool">, h: ChatHandle | null, hasTerminal: boolean): { compact: string | null; clear: string | null } {
  const chat = clearsContext(s.tool ?? "claude");
  const terminal = clearsInTerminal(s.tool ?? "claude");
  const open = h ? refusalOf(h.work) : null;
  const busy = open ? refusalText(open) : null;
  // A chat: its bridge runs both, and refuses what is open. A hosted terminal: the terminal sheet runs them.
  if (h) {
    if (!h.ready) return { compact: t("clearctx.off.notReady"), clear: t("clearctx.off.notReady") };
    return { compact: chat ? busy : t("clearctx.off.compactProvider"), clear: chat ? busy : t("clearctx.off.provider") };
  }
  if (s.hosted && hasTerminal) return { compact: null, clear: terminal ? null : t("clearctx.off.provider") };
  return { compact: t("clearctx.off.terminal"), clear: terminal ? t("clearctx.off.terminal") : t("clearctx.off.provider") };
}

export function ContextChip({ s, moved, onTerminal }: { s: ChipSession; /** The chip left the bar (it did not fit): ⋯ offers it instead. */ moved?: boolean; /** A hosted terminal session runs the action in its terminal sheet; absent: no such road. */ onTerminal?: (kind: "clear" | "compact") => void }) {
  const [open, setOpen] = useState<{ at: HTMLElement } | null>(null);
  const h = useChatHandle(s.key);
  if (s.contextPct == null) return null;
  const pct = Math.round(s.contextPct);
  const tokens = tokensLine(s);
  const cache = s.cache ? formatCacheLine(s.cache) : "";
  const line = [t("clearctx.chip.share", { pct }), tokens].filter(Boolean).join(" · ");
  const off = contextOffers(s, h, !!onTerminal);
  const items: MenuItem[] = [
    { label: "", note: [line, cache && t("clearctx.chip.cache", { line: cache })].filter(Boolean).join("\n") },
    { divider: true, label: "" },
    { id: "compact", label: t("clearctx.compact"), disabled: off.compact !== null, why: off.compact ?? t("clearctx.compact.tip"), onClick: () => (setOpen(null), void contextAction(s.key, "compact", h, onTerminal)) },
    { id: "clear", label: t("clearctx.clear"), disabled: off.clear !== null, why: off.clear ?? t("clearctx.clear.tip"), onClick: () => (setOpen(null), void contextAction(s.key, "clear", h, onTerminal)) },
  ];
  const layer = open ? (open.at.closest("[data-v3-shell]") as HTMLElement | null) : null;
  const box = open && layer ? inShell(open.at) : null;
  const place: CSSProperties = box ? { position: "absolute", top: box.bottom + 4, left: box.left, zIndex: 20 } : { position: "fixed", top: open ? open.at.getBoundingClientRect().bottom + 4 : 0, left: open ? open.at.getBoundingClientRect().left : 0, zIndex: 20 };
  return (
    <>
      <button
        type="button"
        data-bar-chip="ctx"
        {...(moved ? { hidden: true, style: { display: "none" } } : {})}
        {...POPOVER_TRIGGER}
        title={t("clearctx.chip.tip", { line })}
        aria-haspopup="menu"
        aria-expanded={!!open}
        onClick={(e) => {
          const at = e.currentTarget;
          setOpen((o) => (o ? null : { at }));
        }}
        className={cn("ml-1 inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 font-ac-mono text-[11px]", open ? "bg-ac-raise text-ac-text shadow-[inset_0_0_0_1px_var(--ac-line2)]" : "text-ac-muted hover:bg-ac-raise hover:text-ac-text")}
      >
        <span>{t("clearctx.chip.label", { pct })}</span>
        <ChevronDown className="size-3 text-ac-muted" />
      </button>
      {open &&
        createPortal(
          <Anchored className="whitespace-pre-line" style={place} onClose={() => setOpen(null)}>
            <Menu items={items} width={280} label={t("clearctx.chip.menu")} autoFocus />
          </Anchored>,
          layer ?? document.body,
        )}
    </>
  );
}
