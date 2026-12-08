/**
 * Council, arena, panel (owner, 2026-11-26): whether the agent offers one of them when a question warrants it,
 * runs the fitting one itself, or leaves them out. agent-config owns the setting; Agent Nexus sets it for
 * everyone (Settings › Agents) and for one chat (the status bar), like the model.
 */

import { useState } from "react";
import { ChevronDown, Scale } from "lucide-react";

import { cn } from "../lib/utils.js";
import { t } from "../i18n/index.js";
import { Segmented } from "../ui/Segmented.js";
import { Anchored, Menu, POPOVER_TRIGGER } from "./menus.js";
import { Group, Row } from "./settings.js";

export type DeliberationMode = "off" | "offer" | "auto";
export interface DeliberationState {
  mode: DeliberationMode;
  source: "session" | "global" | "default";
}

/** One mode's words, in the language shown now. */
export const modeText = (m: DeliberationMode): { label: string; detail: string } => ({
  label: t(`settings.agents.delib.${m}.label`),
  detail: t(`settings.agents.delib.${m}.detail`),
});

/** Settings › Agents: the one setting every chat starts from. `error`: agent-config cannot answer (missing or too old). */
export function DeliberationSettings({ state, error, lacking, onChange }: { state: DeliberationState | null; error?: string | null; lacking?: boolean; onChange: (mode: DeliberationMode) => void }) {
  return (
    <Group title={t("settings.agents.delib.name")} detail={t("settings.agents.delib.groupDetail")}>
      <div className="rounded-[10px] border border-ac-line bg-ac-panel px-4">
        <Row title={t("settings.agents.delib.rowTitle")} detail={lacking ? t("settings.agents.deliberationLacking") : error ? t("settings.agents.delib.notAvailable", { error }) : state ? modeText(state.mode).detail : t("settings.agents.delib.reading")}>
          <Segmented
            label={t("settings.agents.delib.name")}
            value={state?.mode ?? "off"}
            onChange={onChange}
            options={(["off", "offer", "auto"] as const).map((m) => ({ value: m, label: modeText(m).label, disabled: !state || !!error || !!lacking, why: lacking ? undefined : (error ?? undefined) }))}
          />
        </Row>
      </div>
    </Group>
  );
}

/**
 * The status bar's control for one chat: what it runs with, and a menu to change it — Off, Offer, Auto, or back
 * to the global setting. Hidden when agent-config cannot answer.
 */
export function DeliberationChip({ state, global, onChange }: { state: DeliberationState; global: DeliberationMode | null; onChange: (mode: DeliberationMode | "inherit") => void }) {
  const [open, setOpen] = useState(false);
  const own = state.source === "session";
  const cur = modeText(state.mode);
  return (
    <span className="relative inline-flex shrink-0">
      <button
        type="button"
        {...POPOVER_TRIGGER}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t(own ? "settings.agents.delib.chipAriaOwn" : "settings.agents.delib.chipAria", { mode: cur.label })}
        title={t(own ? "settings.agents.delib.chipTitleOwn" : "settings.agents.delib.chipTitleGlobal", { mode: cur.label, detail: cur.detail })}
        onClick={() => setOpen((o) => !o)}
        className={cn("inline-flex h-5 items-center gap-1 rounded px-1.5 hover:bg-ac-raise hover:text-ac-text", own && "text-ac-soft", open && "bg-ac-raise text-ac-text")}
      >
        <Scale aria-hidden className="size-3.5" />
        <span>{cur.label}</span>
        {own && <span aria-hidden className="size-1 rounded-full bg-ac-brand" />}
        <ChevronDown aria-hidden className="size-3" />
      </button>
      {open && (
        <Anchored onClose={() => setOpen(false)} className="absolute bottom-full right-0 z-30 mb-1">
          <Menu
            label={t("settings.agents.delib.menuLabel")}
            autoFocus
            width={300}
            items={[
              { section: t("settings.agents.delib.menuSection"), label: "" },
              ...(["off", "offer", "auto"] as const).map((m) => ({ id: m, label: modeText(m).label, hint: modeText(m).detail, checked: own && state.mode === m, onClick: () => (setOpen(false), onChange(m)) })),
              { divider: true, label: "" },
              { id: "inherit", label: global ? t("settings.agents.delib.sameAsGlobalMode", { mode: modeText(global).label }) : t("settings.agents.delib.sameAsGlobal"), checked: !own, onClick: () => (setOpen(false), onChange("inherit")) },
            ]}
          />
        </Anchored>
      )}
    </span>
  );
}
