/**
 * Settings (spec §10.5): the left nav, Appearance, Open in, Agents and Remote
 * (v3.2). The other sections are the 2.11 settings screens, passed in by section.
 */

import type { CSSProperties, ReactNode } from "react";
import { useContext, useEffect, useState } from "react";
import { Check, Cpu, ExternalLink, Globe, KeyRound, Lock, Monitor, Moon, Plus, Server, Sun, Wifi } from "lucide-react";
import { t, tp, type TKey } from "../i18n/index.js";
import { tx } from "../i18n/react.js";
import { cn } from "../lib/utils.js";
import { AcRoot } from "../ui/AcRoot.js";
import { Button } from "../ui/Button.js";
import { Segmented } from "../ui/Segmented.js";
import { Select } from "../ui/Select.js";
import { SessionStateIcon } from "../ui/SessionStateIcon.js";
import { Switch } from "../ui/Switch.js";
import type { PetMotion } from "../pet/model.js";
import { getArenaExchange, getBoardFigures, getMotion, onArenaExchangeChange, onBoardFiguresChange, onMotionChange, setArenaExchange, setBoardFigures, setMotionFlag, type ArenaExchange, type BoardFigures } from "../settings-store.js";
import { Chip, Marker, PageHeader } from "./kit.js";
import { Anchored, monogram } from "./menus.js";
import { WebSeatsContext } from "./web-seat.js";
import { onWindows } from "./platform.js";
import { THEMES, themeById, type ThemeDef, type ThemeGroup } from "./themes/registry.js";
import { resolveTheme, type Accent, type Appearance } from "./themes/resolve.js";

export const SETTINGS_NAV = ["General", "Appearance", "Sign-ins", "Login mail", "Protection", "Distribution", "Notifications", "Desktop pet", "Clips", "Voice", "Providers", "Claude Code", "Open in", "Agents", "Remote", "Environments", "Updates", "Advanced"] as const;
export type SettingsSection = (typeof SETTINGS_NAV)[number];

/** The section ids stay English (they are identifiers); the nav shows the translated name. */
const NAV_KEY: Record<SettingsSection, TKey> = {
  General: "settings.group.general",
  Appearance: "settings.v3.nav.appearance",
  "Sign-ins": "settings.group.signIns",
  "Login mail": "settings.v3.nav.loginMail",
  Protection: "settings.group.protection",
  Distribution: "settings.group.distribution",
  Notifications: "settings.group.notifications",
  "Desktop pet": "settings.group.pet",
  Clips: "settings.v3.nav.clips",
  Voice: "settings.v3.nav.voice",
  Providers: "settings.group.providers",
  "Claude Code": "settings.group.claude",
  "Open in": "settings.v3.nav.openIn",
  Agents: "settings.v3.nav.agents",
  Remote: "settings.v3.nav.remote",
  Environments: "settings.v3.nav.environments",
  Updates: "settings.group.updates",
  Advanced: "settings.group.advanced",
};

export function SettingsPage({ current, onSection, children }: { current: SettingsSection; onSection: (s: SettingsSection) => void; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1">
      <nav aria-label={t("settings.v3.nav.label")} className="w-[220px] shrink-0 space-y-0.5 relative overflow-y-auto border-r border-ac-line bg-ac-panel p-3">
        {SETTINGS_NAV.map((n) => (
          <button key={n} type="button" aria-current={n === current ? "page" : undefined} onClick={() => onSection(n)} className={cn("relative flex h-8 w-full items-center rounded-md px-2.5 text-left text-[13px]", n === current ? "bg-ac-raise font-medium text-ac-text" : "text-ac-muted hover:text-ac-text")}>
            {n === current && <Marker />}
            {t(NAV_KEY[n])}
          </button>
        ))}
      </nav>
      <div className="min-h-0 min-w-0 flex-1 relative overflow-y-auto">
        <div className="mx-auto max-w-[920px] px-8 pb-10 pt-6">
          <PageHeader title={t(NAV_KEY[current])} />
          {children}
        </div>
      </div>
    </div>
  );
}

export function Group({ title, detail, children }: { title: string; detail?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-6">
      <h2 className="text-[15px] font-semibold text-ac-text">{title}</h2>
      {detail && <p className="mt-0.5 text-xs text-ac-muted">{detail}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function Row({ title, detail, children }: { title: ReactNode; detail?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-ac-line py-3 last:border-b-0">
      <div className="min-w-0">
        <div className="text-[13px] text-ac-text">{title}</div>
        {detail && <div className="mt-0.5 text-xs text-ac-muted">{detail}</div>}
      </div>
      <div className="flex shrink-0 items-center">{children}</div>
    </div>
  );
}

const Card = ({ children }: { children: ReactNode }) => <div className="rounded-[10px] border border-ac-line bg-ac-panel px-4">{children}</div>;

// ---------- Appearance ----------

/** Fixed sample lines for the mini preview (the boards' terminal, lines 5–12): colours only, no session data. */
const SAMPLE: [text: string, ansi: number | null, bold?: boolean][][] = [
  [["> ", 8], ["dedupe events per producer, then add the projection rebuild test", null]],
  [[" ", null]],
  [["● ", 7], ["Read", null, true], ["(src/engine/store.ts)", 8]],
  [["  ⎿  Read 214 lines", 8]],
  [["● ", 7], ["Update", null, true], ["(src/engine/ingest.ts)", 8]],
  [["  ⎿  Updated src/engine/ingest.ts with ", 8], ["+38", 2], [" ", 8], ["-6", 1]],
  [["      42 ", 8], ["+  const key = `${e.producer}:${e.seq}`;", 2]],
  [["      43 ", 8], ["+  if (seen.has(key)) return { deduped: true };", 2]],
];

/** A themed miniature: the theme's real tokens on a fixed sample (spec §10.5). */
export function Swatch({ def, accent, selected }: { def: ThemeDef; accent: Accent; selected?: boolean }) {
  const vars = resolveTheme(def, accent).vars;
  return (
    <AcRoot mode={def.mode} style={vars as CSSProperties} className="rounded-[10px]">
      <div className={cn("overflow-hidden rounded-[10px] border", selected ? "border-ac-brand shadow-[0_0_0_2px_var(--ac-brand-line)]" : "border-ac-line")} style={{ background: "var(--ac-bg)" }}>
        <div className="flex h-5 items-center gap-1 border-b border-ac-line bg-ac-panel px-2">
          <span className="size-1.5 rounded-full bg-ac-alert" />
          <span className="size-1.5 rounded-full bg-ac-warn" />
          <span className="size-1.5 rounded-full bg-ac-ok" />
          <span className="ml-2 h-2.5 w-10 rounded bg-ac-brand-tint shadow-[inset_0_0_0_1px_var(--ac-brand-line)]" />
          <span className="ml-auto h-3 w-9 rounded bg-ac-brand" />
        </div>
        <div className="flex h-[92px]">
          <div className="w-[30%] shrink-0 space-y-1 border-r border-ac-line bg-ac-rail p-1.5">
            {(["needs-you", "working", "idle"] as const).map((st, i) => (
              <div key={st} className={cn("flex items-center gap-1 rounded px-1 py-0.5 [&_svg]:size-2", i === 0 && "bg-ac-brand-tint")}>
                <SessionStateIcon state={st} />
                <span className="h-1.5 flex-1 rounded-full bg-ac-muted opacity-60" />
              </div>
            ))}
          </div>
          <div aria-hidden className="min-w-0 flex-1 overflow-hidden px-2 py-1.5 font-ac-mono text-[7.5px] leading-[1.45]" style={{ background: "var(--as-term-bg)", color: "var(--as-term-fg)" }}>
            {SAMPLE.map((segs, i) => (
              <div key={i} className="whitespace-pre">
                {segs.map(([t, a, bold], j) => (
                  <span key={j} className={bold ? "font-semibold" : undefined} style={{ color: a != null ? `var(--as-ansi-${a})` : undefined }}>
                    {t}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </AcRoot>
  );
}

const GROUPS: { id: ThemeGroup; key: TKey | null }[] = [
  { id: "jetbrains", key: null },
  { id: "agent-switch", key: null },
  { id: "popular", key: "settings.v3.appearance.groupPopular" },
  { id: "accessible", key: "settings.v3.appearance.groupAccessible" },
];

/** Product names stay as they are; the other groups are translated. */
function groupName(g: { id: ThemeGroup; key: TKey | null }): string {
  if (g.key) return t(g.key);
  return g.id === "jetbrains" ? "JetBrains" : "Agent Nexus";
}

/** Picking a theme sets the slot of its own mode; "Sync with OS" keeps one per mode. Pure. */
export function pickTheme(a: Appearance, def: ThemeDef): Appearance {
  const slot = def.mode === "dark" ? { dark: def.id } : { light: def.id };
  return { ...a, ...slot, mode: a.mode === "system" ? "system" : def.mode };
}

/** The one motion setting (boards and pet), the same key the pet's settings screen writes. */
function MotionRow() {
  const [motion, setMotion] = useState<PetMotion>(getMotion);
  useEffect(() => onMotionChange(() => setMotion(getMotion())), []);
  return (
    <Row title={t("settings.v3.appearance.motion")} detail={t("settings.v3.appearance.motionDetail")}>
      <Segmented<PetMotion>
        size="sm"
        label={t("settings.v3.appearance.motion")}
        value={motion}
        onChange={(m) => {
          setMotion(m);
          setMotionFlag(m);
        }}
        options={[
          { value: "auto", label: t("settings.pet.motionAuto") },
          { value: "on", label: t("common.on") },
          { value: "off", label: t("common.off") },
        ]}
      />
    </Row>
  );
}

/** What the arena boards show of the exchange a run recorded; off keeps them as they were. */
function ArenaExchangeRow() {
  const [mode, setMode] = useState<ArenaExchange>(getArenaExchange);
  useEffect(() => onArenaExchangeChange(() => setMode(getArenaExchange())), []);
  return (
    <Row title={t("settings.v3.appearance.arenaExchange")} detail={t("settings.v3.appearance.arenaExchangeDetail")}>
      <Segmented<ArenaExchange>
        size="sm"
        label={t("settings.v3.appearance.arenaExchange")}
        value={mode}
        onChange={(m) => {
          setMode(m);
          setArenaExchange(m);
        }}
        options={[
          { value: "off", label: t("common.off") },
          { value: "after-verdict", label: t("settings.v3.appearance.arenaExchangeAfter") },
          { value: "live", label: t("settings.v3.appearance.arenaExchangeLive") },
        ]}
      />
    </Row>
  );
}

/** The pet on council seat and arena line cards (roadmap 4.1, an experiment); off draws nothing. */
function BoardFiguresRow() {
  const [mode, setMode] = useState<BoardFigures>(getBoardFigures);
  useEffect(() => onBoardFiguresChange(() => setMode(getBoardFigures())), []);
  return (
    <Row title={t("settings.v3.appearance.boardFigures")} detail={t("settings.v3.appearance.boardFiguresDetail")}>
      <Segmented<BoardFigures>
        size="sm"
        label={t("settings.v3.appearance.boardFigures")}
        value={mode}
        onChange={(m) => {
          setMode(m);
          setBoardFigures(m);
        }}
        options={[
          { value: "off", label: t("common.off") },
          { value: "on", label: t("common.on") },
        ]}
      />
    </Row>
  );
}

export function AppearanceSettings({ a, prefersDark, onChange }: { a: Appearance; prefersDark: boolean; onChange: (a: Appearance) => void }) {
  const currentId = a.mode === "light" || (a.mode === "system" && !prefersDark) ? a.light : a.dark;
  const current = themeById(currentId);
  const lights = THEMES.filter((th) => th.mode === "light").length;
  return (
    <>
      <Group title={t("settings.v3.appearance.theme")} detail={t("settings.v3.appearance.themeDetail")}>
        <div className="mb-4 flex items-center gap-3">
          <Segmented
            label={t("settings.v3.appearance.mode")}
            value={a.mode}
            onChange={(mode) => onChange({ ...a, mode })}
            options={[
              { value: "dark", label: <span className="inline-flex items-center gap-1.5"><Moon className="size-3.5" />{t("settings.general.themeDark")}</span> },
              { value: "light", label: <span className="inline-flex items-center gap-1.5"><Sun className="size-3.5" />{t("settings.general.themeLight")}</span> },
              { value: "system", label: <span className="inline-flex items-center gap-1.5"><Monitor className="size-3.5" />{t("settings.v3.appearance.sync")}</span> },
            ]}
          />
          <span className="text-xs text-ac-muted">
            {tx("settings.v3.appearance.syncHint", { dark: <span className="text-ac-text">{themeById(a.dark).name}</span>, light: <span className="text-ac-text">{themeById(a.light).name}</span> })}
          </span>
        </div>
        {GROUPS.map((g) => (
          <div key={g.id} className="mb-4">
            <div className="ac-caps mb-2">{groupName(g)}</div>
            <div className="grid grid-cols-4 gap-3">
              {THEMES.filter((th) => th.group === g.id).map((th) => {
                const selected = a.mode === "system" ? th.id === a.dark || th.id === a.light : th.id === currentId;
                return (
                  <button key={th.id} type="button" aria-pressed={selected} onClick={() => onChange(pickTheme(a, th))} className="min-w-0 text-left">
                    <Swatch def={th} accent={a.accent} selected={selected} />
                    <div className="mt-1.5 flex items-center gap-1.5">
                      {selected && <Check className="size-3.5 shrink-0 text-ac-brand-text" />}
                      {/* Keyed on the weight, see SessionRow: the ellipsis must be decided again. */}
                      <span key={selected ? "on" : "off"} className={cn("truncate text-[13px]", selected ? "font-semibold text-ac-text" : "text-ac-soft")}>{th.name}</span>
                      {th.id === "darcula" && <Chip>{t("settings.v3.appearance.default")}</Chip>}
                    </div>
                    <div className="truncate text-[11px] text-ac-muted">{th.note}</div>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
        <p className="text-[11px] text-ac-muted">
          {t("settings.v3.appearance.summary", { light: lights, dark: THEMES.length - lights, name: current.name })}
        </p>
      </Group>
      <Group title={t("settings.v3.appearance.details")}>
        <Card>
          <Row title={t("settings.v3.appearance.accent")} detail={t("settings.v3.appearance.accentDetail")}>
            <Segmented size="sm" label={t("settings.v3.appearance.accent")} value={a.accent} onChange={(accent) => onChange({ ...a, accent })} options={[{ value: "theme", label: t("settings.v3.appearance.accentTheme") }, { value: "agent-switch", label: <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-[#ff8c2a]" />Agent Nexus</span> }]} />
          </Row>
          <Row title={t("settings.v3.appearance.terminalFollows")} detail={t("settings.v3.appearance.terminalFollowsDetail")}>
            <Switch checked={a.terminalFollows} onChange={(terminalFollows) => onChange({ ...a, terminalFollows })} label={t("settings.v3.appearance.terminalFollows")} />
          </Row>
          <MotionRow />
          <ArenaExchangeRow />
          <BoardFiguresRow />
          <Row title={t("settings.v3.appearance.contrast")} detail={t("settings.v3.appearance.contrastDetail")}>
            <span className="text-xs text-ac-muted">{t("settings.v3.appearance.alwaysOn")}</span>
          </Row>
          <Row title={t("settings.v3.appearance.about", { name: current.name })} detail={current.source.label}>
            <a href={current.source.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-ac-info-text">
              {t("settings.v3.appearance.source")} <ExternalLink className="size-3" />
            </a>
          </Row>
        </Card>
      </Group>
    </>
  );
}

// ---------- Open in ----------

/** One row of `agent-nexus open-targets <session> --json`. */
export interface OpenTarget {
  target: string;
  label: string;
  kind: "editor" | "files" | "terminal" | "agent-app";
  installed: boolean;
  /** Where it was found: the app bundle and the launcher on PATH. */
  app?: string | null;
  launcher?: string | null;
}

/** "/Applications/PhpStorm.app · phpstorm launcher", or the launcher's path alone. Pure. */
export function targetWhere(target: OpenTarget): string {
  if (!target.installed) return t("settings.v3.openIn.notInstalled");
  const name = target.launcher ? target.launcher.split("/").pop()! : null;
  if (target.app && name) return t("settings.v3.openIn.where", { app: target.app, launcher: name });
  return target.app ?? target.launcher ?? (target.kind === "files" || target.kind === "terminal" ? t("settings.v3.openIn.builtIn") : "");
}

/** The default select's value while no default is set (an option value cannot be empty). */
const NO_DEFAULT = "none";

export function OpenInSettings({ targets, agentApps = [], defaultTarget, perRepo, focusTerminal, linksAsAccount = false, windows = onWindows(), terminalSync = null, terminal = null, terminals = [], on }: { targets: OpenTarget[]; agentApps?: { id: string; label: string; tool: string }[]; defaultTarget: string | null; perRepo: Record<string, string>; focusTerminal: boolean; /** A session's links open in its account's browser (default off). */ linksAsAccount?: boolean; /** Windows: `browser open` is not supported there, so the links switch is not offered. */ windows?: boolean; /** `terminal-sync`, as last read; null before the first read. */ terminalSync?: boolean | null; terminal?: string | null; terminals?: { id: string; name: string; installed: boolean }[]; on: { setDefault: (target: string, repo?: string) => void; setTerminal?: (id: string) => void; focusTerminal: (v: boolean) => void; terminalSync?: (v: boolean) => void; linksAsAccount?: (v: boolean) => void } }) {
  // A CLI without `browser` (older-cli.ts) cannot open a link as the account: the switch is not offered.
  const browserAbsent = useContext(WebSeatsContext)?.absent === true;
  const usable = targets.filter((x) => x.installed);
  const installedTerminals = terminals.filter((x) => x.installed);
  const options = usable.map((u) => ({ value: u.target, label: u.label }));
  return (
    <>
      <Group title={t("settings.v3.openIn.targets")} detail={t("settings.v3.openIn.targetsDetail")}>
        <Card>
          {agentApps.map((a) => (
            <Row key={a.id} title={<TargetTitle mono={monogram(a.id, a.label)} label={a.label} />} detail={<span className="font-ac-mono">{t("settings.v3.openIn.toolSessions", { tool: a.tool === "codex" ? "Codex" : "Claude" })}</span>}>
              <span className="text-xs text-ac-soft">{t("settings.v3.openIn.found")}</span>
            </Row>
          ))}
          {/* Terminal and Finder are built in; the list names what has to be found (board "editors"). */}
          {targets.filter((x) => x.kind === "editor").map((e) => (
            <Row key={e.target} title={<TargetTitle mono={monogram(e.target, e.label)} label={e.label} />} detail={<span className="font-ac-mono">{targetWhere(e)}</span>}>
              <span className={cn("text-xs", e.installed ? "text-ac-soft" : "text-ac-muted")}>{e.installed ? t("settings.v3.openIn.found") : t("settings.v3.openIn.hidden")}</span>
            </Row>
          ))}
        </Card>
      </Group>
      <Group title={t("settings.v3.openIn.defaultTitle")}>
        <Card>
          <Row title={t("settings.v3.openIn.allRepos")} detail={t("settings.v3.openIn.allReposDetail")}>
            {/* No default is shown as such, never offered as a choice: the CLI has no "ask" default to set. */}
            <Select ariaLabel={t("settings.v3.openIn.allReposAria")} value={defaultTarget ?? NO_DEFAULT} onChange={(v) => v !== NO_DEFAULT && on.setDefault(v)} options={[...(defaultTarget ? [] : [{ value: NO_DEFAULT, label: t("settings.v3.openIn.notSet"), disabled: true }]), ...options]} />
          </Row>
          {Object.entries(perRepo).map(([repo, target]) => (
            <Row key={repo} title={<span className="font-ac-mono text-xs">{repo}</span>} detail={t("settings.v3.openIn.perRepo")}>
              <Select ariaLabel={t("settings.v3.openIn.repoAria", { repo })} value={target} onChange={(v) => on.setDefault(v, repo)} options={options} />
            </Row>
          ))}
          {installedTerminals.length > 0 && on.setTerminal && (
            <Row title={t("settings.v3.openIn.terminal")} detail={t("settings.v3.openIn.terminalDetail")}>
              <Select ariaLabel={t("settings.v3.openIn.terminalAria")} value={terminal ?? installedTerminals[0]!.id} onChange={(v) => on.setTerminal!(v)} options={installedTerminals.map((x) => ({ value: x.id, label: x.name }))} />
            </Row>
          )}
          {terminalSync !== null && on.terminalSync && (
            <Row title={t("settings.v3.openIn.terminalSync")} detail={t("settings.v3.openIn.terminalSyncDetail")}>
              <Switch checked={terminalSync} onChange={on.terminalSync} label={t("settings.v3.openIn.terminalSync")} />
            </Row>
          )}
          <Row title={t("settings.v3.openIn.focusTerminal")} detail={t("settings.v3.openIn.focusTerminalDetail")}>
            <Switch checked={focusTerminal} onChange={on.focusTerminal} label={t("settings.v3.openIn.focusTerminal")} />
          </Row>
          {on.linksAsAccount && !browserAbsent && !windows && (
            <Row title={t("settings.openIn.linksAsAccount.title")} detail={t("settings.openIn.linksAsAccount.detail")}>
              <Switch checked={linksAsAccount} onChange={on.linksAsAccount} label={t("settings.openIn.linksAsAccount.title")} />
            </Row>
          )}
        </Card>
        <p className="mt-2 text-[11px] text-ac-muted">{t("settings.v3.openIn.footnote")}</p>
      </Group>
    </>
  );
}

function TargetTitle({ mono, label }: { mono: string; label: string }) {
  return (
    <span className="flex items-center gap-2.5">
      <span className="inline-flex w-4 shrink-0 justify-center font-ac-mono text-[11px] font-semibold text-ac-soft">{mono}</span>
      {label}
    </span>
  );
}

// ---------- Agents (v3.2) ----------

export interface AgentRowView {
  id: string;
  name: string;
  binary: string;
  cls: "deep" | "acp" | "terminal";
  enabled: boolean;
  version: string | null;
  local: { runner: string; model: string } | null;
}

export interface AgentSuggestionView {
  id: string;
  name: string;
  install: string[];
}

const CLASSES: Record<AgentRowView["cls"], { labelKey: TKey; detailKey: TKey }> = {
  deep: { labelKey: "settings.v3.agents.classDeep", detailKey: "settings.v3.agents.classDeepDetail" },
  acp: { labelKey: "settings.v3.agents.classAcp", detailKey: "settings.v3.agents.classAcpDetail" },
  terminal: { labelKey: "settings.v3.agents.classTerminal", detailKey: "settings.v3.agents.classTerminalDetail" },
};

const RUNNER: Record<string, string> = { ollama: "Ollama", lmstudio: "LM Studio" };
const COLS = "grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_120px_minmax(0,1.3fr)_56px]";

/** Settings › Agents (spec §10.5): one row per agent with its class and a switch. */
export function AgentsSettings({ agents, suggestions, on }: { agents: AgentRowView[]; suggestions: AgentSuggestionView[]; on: { toggle: (id: string, value: boolean) => void; install: (id: string) => void } }) {
  const [adding, setAdding] = useState(false);
  return (
    <Group title={t("settings.v3.agents.title")} detail={t("settings.v3.agents.detail")}>
      <div className="rounded-[10px] border border-ac-line bg-ac-panel">
        <div className={cn("grid gap-3 border-b border-ac-line px-4 py-2 text-[11px] font-medium text-ac-muted", COLS)}>
          <span>{t("settings.v3.agents.colAgent")}</span>
          <span>{t("settings.v3.agents.colBinary")}</span>
          <span>{t("settings.v3.agents.colClass")}</span>
          <span>{t("settings.v3.agents.colModel")}</span>
          <span />
        </div>
        {agents.map((a) => (
          <div key={a.id} className={cn("grid items-center gap-3 border-b border-ac-line px-4 py-2.5 last:border-b-0", COLS)}>
            <span className="truncate text-[13px] text-ac-text">{a.name}</span>
            <span className="truncate font-ac-mono text-xs text-ac-soft" title={a.version ? `${a.binary} ${a.version}` : t("settings.v3.agents.binaryTitle", { binary: a.binary })}>
              {a.binary}
            </span>
            <span title={t(CLASSES[a.cls].detailKey)}>
              <Chip>{t(CLASSES[a.cls].labelKey)}</Chip>
            </span>
            <span className="min-w-0">
              {a.local ? (
                <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-ac-ok-text">
                  <Cpu className="size-3.5 shrink-0" />
                  <span className="truncate">
                    {t("settings.v3.agents.localModel", { runner: RUNNER[a.local.runner] ?? a.local.runner, model: a.local.model })}
                  </span>
                </span>
              ) : (
                <span className="text-xs text-ac-faint">{t("settings.v3.agents.providerDefault")}</span>
              )}
            </span>
            <span className="flex justify-end">
              <Switch checked={a.enabled} onChange={(v) => on.toggle(a.id, v)} label={t("settings.v3.agents.use", { name: a.name })} />
            </span>
          </div>
        ))}
      </div>
      <div className="relative mt-2 flex items-center gap-2">
        <Button size="sm" data-popover-trigger="" onClick={() => setAdding((v) => !v)} aria-expanded={adding} disabled={!suggestions.length}>
          <Plus /> {t("settings.v3.agents.add")}
        </Button>
        <span className="text-[11px] text-ac-muted">{t("settings.v3.agents.addHint")}</span>
        {adding && (
          <Anchored onClose={() => setAdding(false)} className="absolute left-0 top-9 z-20">
          <div role="menu" aria-label={t("settings.v3.agents.add")} className="w-[320px] rounded-xl border border-ac-line2 bg-ac-panel p-1" style={{ boxShadow: "var(--ac-shadow)" }}>
            {suggestions.map((s) => (
              <button key={s.id} type="button" role="menuitem" onClick={() => (setAdding(false), on.install(s.id))} className="flex w-full flex-col items-start rounded-md px-2.5 py-1.5 text-left hover:bg-ac-raise">
                <span className="text-[13px] text-ac-text">{s.name}</span>
                <span className="font-ac-mono text-[11px] text-ac-muted">{s.install.join(" ")}</span>
              </button>
            ))}
          </div>
          </Anchored>
        )}
      </div>
    </Group>
  );
}

// ---------- Remote (v3.2) ----------

function Stage({ title, detail, icon: Icon, state, onToggle, children }: { title: string; detail: string; icon: typeof Globe; state: "on" | "off" | "later"; onToggle?: (v: boolean) => void; children?: ReactNode }) {
  return (
    <div className={cn("rounded-[10px] border bg-ac-panel p-4", state === "on" ? "border-ac-brand-line" : "border-ac-line", state === "later" && "opacity-75")}>
      <div className="flex items-start gap-3">
        <span className={cn("inline-flex size-8 shrink-0 items-center justify-center rounded-md", state === "on" ? "bg-ac-brand-tint text-ac-brand-text" : "bg-ac-raise text-ac-muted")}>
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[13.5px] font-semibold text-ac-text">{title}</span>
            {state === "later" && <span className="text-[11px] text-ac-muted">{t("settings.v3.remote.notYet")}</span>}
          </div>
          <p className="mt-0.5 text-xs text-ac-muted">{detail}</p>
          {children}
        </div>
        {state !== "later" && onToggle && <Switch checked={state === "on"} onChange={onToggle} label={title} />}
      </div>
    </div>
  );
}

/**
 * Settings › Remote (spec §10.5). Every stage is off until turned on. R1's
 * devices are Anthropic's to manage; an SSH login is the owner; the tailnet
 * phone client and its paired devices come later (council review 2026-11-03).
 */
/** One SSH door as Settings › Remote shows it (`remote --json` doors). */
export interface RemoteDoorView {
  name: string;
  scopes: string[];
  titles: boolean;
}

/** The remote-start settings (`remote --json` start); every switch off until turned on (OQ-V1). */
export interface RemoteStartView {
  projects: string[];
  productionProjects: string[];
  production: boolean;
  unknown: boolean;
  elevated: boolean;
}

export type RemoteStartSwitch = "production" | "unknown" | "elevated";

const SCOPE_KEY: Readonly<Record<string, TKey>> = {
  view: "settings.v3.remote.scope.view",
  later: "settings.v3.remote.scope.later",
  answer: "settings.v3.remote.scope.answer",
  approve: "settings.v3.remote.scope.approve",
  send: "settings.v3.remote.scope.send",
  start: "settings.v3.remote.scope.start",
};

/** The door list, the start settings and what was refused (voice roadmap 6.1–6.4): rendered where `doors` is given. */
function RemoteDoors({ doors, start, projects, refused, on }: { doors: RemoteDoorView[]; start: RemoteStartView; projects: { id: string; name: string }[]; refused: number; on: RemoteDoorActions }) {
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
  const switches: [RemoteStartSwitch, TKey, TKey][] = [
    ["production", "settings.v3.remote.production", "settings.v3.remote.productionDetail"],
    ["unknown", "settings.v3.remote.unknown", "settings.v3.remote.unknownDetail"],
    ["elevated", "settings.v3.remote.elevated", "settings.v3.remote.elevatedDetail"],
  ];
  const listed = [...new Set([...start.projects, ...projects.map((p) => p.id)])];
  return (
    <>
      <Group title={t("settings.v3.remote.doors")} detail={t("settings.v3.remote.doorsDetail")}>
        <Card>
          {doors.length === 0 ? (
            <Row title={t("settings.v3.remote.noDoors")} detail={<span className="font-ac-mono text-[11px]">{t("settings.v3.remote.noDoorsDetail")}</span>}>
              <span />
            </Row>
          ) : (
            doors.map((d) => (
              <Row key={d.name} title={<span className="font-ac-mono">{d.name}</span>} detail={`${d.scopes.length ? d.scopes.map((x) => (SCOPE_KEY[x] ? t(SCOPE_KEY[x]!) : x)).join(" · ") : t("settings.v3.remote.noScope")} — ${d.titles ? t("settings.v3.remote.withTitles") : t("settings.v3.remote.numbersOnly")}`}>
                <div className="flex items-center gap-3">
                  <Switch checked={d.titles} onChange={(v) => on.doorTitles(d.name, v)} label={t("settings.v3.remote.titles", { door: d.name })} />
                  <Button size="sm" onClick={() => on.doorRemove(d.name)} aria-label={t("settings.v3.remote.removeDoorLabel", { door: d.name })}>
                    {t("settings.v3.remote.removeDoor")}
                  </Button>
                </div>
              </Row>
            ))
          )}
        </Card>
        {refused > 0 && (
          <div className="mt-2 flex items-center justify-between gap-3 text-[11px] text-ac-muted">
            <span>
              {tp("settings.v3.remote.refused", refused, { count: refused })} {t("settings.v3.remote.refusedDetail")}
            </span>
            <Button size="sm" onClick={on.notesClear}>
              {t("settings.v3.remote.clearNotes")}
            </Button>
          </div>
        )}
      </Group>
      <Group title={t("settings.v3.remote.startTitle")} detail={t("settings.v3.remote.startDetail")}>
        <div className="mb-3 flex flex-wrap gap-1.5">
          {listed.length === 0 && <span className="text-[11px] text-ac-muted">{t("settings.v3.remote.noProjects")}</span>}
          {listed.map((id) => {
            const allowed = start.projects.includes(id);
            return (
              <button key={id} type="button" onClick={() => on.startProject(id, !allowed)} aria-pressed={allowed}>
                {allowed ? (
                  <Chip kind="status" tone="ok">
                    {start.productionProjects.includes(id) ? t("settings.v3.remote.projectProduction", { project: nameOf(id) }) : t("settings.v3.remote.projectOn", { project: nameOf(id) })}
                  </Chip>
                ) : (
                  <Chip>{t("settings.v3.remote.projectOff", { project: nameOf(id) })}</Chip>
                )}
              </button>
            );
          })}
        </div>
        <Card>
          {switches.map(([which, title, detail]) => (
            <Row key={which} title={t(title)} detail={t(detail)}>
              <Switch checked={start[which]} onChange={(v) => on.startSwitch(which, v)} label={t(title)} />
            </Row>
          ))}
        </Card>
      </Group>
    </>
  );
}

export interface RemoteDoorActions {
  doorRemove: (name: string) => void;
  doorTitles: (name: string, on: boolean) => void;
  startProject: (id: string, on: boolean) => void;
  startSwitch: (which: RemoteStartSwitch, on: boolean) => void;
  notesClear: () => void;
}

export function RemoteSettings({
  claudeAccounts,
  remoteControl,
  ssh,
  on,
  doors,
}: {
  claudeAccounts: string[];
  remoteControl: string[];
  ssh: boolean;
  on: { rc: (account: string, value: boolean) => void; ssh: (value: boolean) => void };
  /** The doors and start settings; absent: the paired-devices placeholder (older-cli.ts). */
  doors?: { doors: RemoteDoorView[]; start: RemoteStartView; projects: { id: string; name: string }[]; refused: number; on: RemoteDoorActions };
}) {
  const r1 = remoteControl.length > 0;
  return (
    <>
      <Group title={t("settings.v3.remote.title")} detail={t("settings.v3.remote.detail")}>
        <div className="space-y-3">
          <Stage icon={Globe} state={r1 ? "on" : "off"} title={t("settings.v3.remote.rcTitle")} detail={t("settings.v3.remote.rcDetail")} onToggle={(v) => claudeAccounts.forEach((a) => on.rc(a, v))}>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {claudeAccounts.map((a) => (
                <button key={a} type="button" onClick={() => on.rc(a, !remoteControl.includes(a))} aria-pressed={remoteControl.includes(a)}>
                  {remoteControl.includes(a) ? (
                    <Chip kind="status" tone="ok">
                      {t("settings.v3.remote.accountOn", { account: a })}
                    </Chip>
                  ) : (
                    <Chip>{t("settings.v3.remote.accountOff", { account: a })}</Chip>
                  )}
                </button>
              ))}
              <span className="text-[11px] text-ac-muted">{t("settings.v3.remote.codexHint")}</span>
            </div>
          </Stage>
          <Stage icon={Wifi} state={ssh ? "on" : "off"} title={t("settings.v3.remote.sshTitle")} detail={t("settings.v3.remote.sshDetail")} onToggle={on.ssh}>
            <div className="mt-3 grid grid-cols-3 gap-2 text-[11px] text-ac-muted">
              <span className="inline-flex items-center gap-1.5">
                <Lock className="size-3.5" /> {t("settings.v3.remote.sshSignIn")}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <KeyRound className="size-3.5" /> {t("settings.v3.remote.noPort")}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Check className="size-3.5" /> {t("settings.v3.remote.scopes")}
              </span>
            </div>
          </Stage>
          <Stage icon={Server} state="later" title={t("settings.v3.remote.relayTitle")} detail={t("settings.v3.remote.relayDetail")} />
        </div>
      </Group>
      {doors ? (
        <RemoteDoors {...doors} />
      ) : (
        <Group title={t("settings.v3.remote.paired")}>
          <Card>
            <Row title={t("settings.v3.remote.noPaired")} detail={t("settings.v3.remote.noPairedDetail")}>
              <span />
            </Row>
          </Card>
          <p className="mt-2 text-[11px] text-ac-muted">{t("settings.v3.remote.scopesNote")}</p>
        </Group>
      )}
    </>
  );
}
