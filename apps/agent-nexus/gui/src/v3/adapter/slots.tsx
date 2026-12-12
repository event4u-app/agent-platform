/** The pieces of the v3 window that come from elsewhere: the session body
 *  (hosted terminal or the user's own terminal) and the
 *  2.11 settings sections v3 keeps. */

import { useCallback, useMemo, useState, type ReactNode } from "react";
import * as ipc from "../../ipc.js";

import { tauriBackend } from "../../terminal.js";
import type { SessionRow } from "../../transforms.js";
import { AdvancedSettings } from "../../redesign/screens/settings/advanced.js";
import { ClaudeSettings } from "../../redesign/screens/settings/claude.js";
import { DistributionSettings } from "../../redesign/screens/settings/distribution.js";
import { GeneralSettings } from "../../redesign/screens/settings/general.js";
import { NotificationSettings } from "../../redesign/screens/settings/notifications.js";
import { PetSettings } from "../../redesign/screens/settings/pet.js";
import { ProtectionSettings } from "../../redesign/screens/settings/protection.js";
import { ProvidersSettings } from "../../redesign/screens/settings/providers.js";
import { SignInSettings } from "../../redesign/screens/settings/sign-ins.js";
import { LoginMailSettings } from "../login-mail.js";
import { EnvironmentSettings } from "../environment-settings.js";
import { CapacitySetting } from "../capacity.js";
import { ClipsSettings } from "../settings-clips.js";
import { VoiceSettingsPage } from "../settings-voice.js";
import { UpdatesSettings } from "../../redesign/screens/settings/updates.js";
import type { SettingsSection } from "../settings.js";
import { LinkScope } from "../markdown/link-menu.js";
import { ChatTimeline, EarlierTurns, PromptStrip, copyRows, promptContext, promptNamed } from "../chat.js";
import { useCopySource } from "../copy-source.js";
import { TranscriptTerminal } from "../transcript-terminal.js";
import { EarlierNotShown } from "../subagent-view.js";
import { fold } from "../timeline.js";
import { ExternalBody, HostedTerminal } from "../workbench.js";
import { useTimeline, type TimelineState } from "./useTimeline.js";
import { worktreeOf } from "./data.js";
import { modelLabel } from "../model-label.js";
import { AgentConfigCard, INSTALLABLE_TOOLS, copyCommand, NoAgentConfigCard, agentConfigMissing, forgetFailedReleaseLookups, isolatedLabel, sortTools, useAgentConfigLatest } from "../../redesign/screens/tools.js";
import { useAS } from "../../vm/store.js";
import { t as tr } from "../../i18n/index.js";
import { getDevMode } from "../../settings-store.js";
import { toolStatus } from "../../vm/rules.js";
import { ToolsPage, type ToolRowView } from "../tools.js";

/** The 2.11 settings screens behind the v3 settings nav. Appearance, Open in,
 *  Agents and Remote are v3's own and never reach this function. */
export function settingsSection(section: SettingsSection, nav: SettingsNav = {}): ReactNode {
  const screen = legacyScreen(section, nav);
  // The 2.11 screens leave their spacing to the parent column, as in 2.11's Settings.
  return screen && <div className="flex min-w-0 flex-col gap-5">{screen}</div>;
}

/** The v3 window's own navigation the 2.11 screens may call (they cannot reach
 *  its pages through the 2.11 store). */
export interface SettingsNav {
  /** Open Accounts › pools. */
  accountsPools?: () => void;
}

function legacyScreen(section: SettingsSection, nav: SettingsNav): ReactNode {
  switch (section) {
    case "General":
      // v3's own Appearance page themes the window; the 2.11 Light/Dark/System row would not.
      return <GeneralSettings appearance={false} />;
    case "Sign-ins":
      return <SignInSettings />;
    case "Login mail":
      return <LoginMailSettings />;
    case "Protection":
      return <ProtectionSettings />;
    case "Distribution":
      return <DistributionSettings onProjectsAndPools={nav.accountsPools} />;
    case "Notifications":
      return <NotificationSettings />;
    case "Desktop pet":
      return <PetSettings />;
    case "Clips":
      return <ClipsSettings />;
    case "Voice":
      return <VoiceSettingsPage />;
    case "Providers":
      return <ProvidersSettings />;
    case "Claude Code":
      return <ClaudeSettings />;
    case "Environments":
      return <EnvironmentSettings />;
    case "Updates":
      return <UpdatesSettings />;
    case "Advanced":
      return (
        <>
          <AdvancedSettings />
          <CapacitySetting />
        </>
      );
    case "Appearance":
    case "Open in":
    case "Agents":
    case "Remote":
      return null;
  }
}

/** The session body: Agent Nexus's own terminal for a hosted session, the
 *  facts and a focus button for one in the user's terminal (D-mirror). */
export function SessionBody({ sessionKey, row, hosted, ownView = "chat", vars, followTheme, where, onFocus, onExit }: { sessionKey: string; row: SessionRow | undefined; hosted: boolean; ownView?: "terminal" | "chat"; vars: Record<string, string>; followTheme: boolean; where: string; /** Focus reaches its terminal: the read-only view says so where it cannot answer. Focus and Take over themselves are in ⋯ (proposal C). */ onFocus: (() => void) | null; onExit: () => void }) {
  if (hosted) return <HostedTerminal sessionKey={sessionKey} vars={vars} followTheme={followTheme} backend={tauriBackend} onExit={onExit} title={row?.summary ?? undefined} promptStrip={(line) => <TerminalPromptStrip sessionKey={sessionKey} line={line} />} />;
  const facts = row ? (
    <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1">
      <dt className="text-ac-faint">{tr("seatSlots.folder")}</dt>
      <dd className="truncate font-ac-mono text-[12px]">{row.cwd ?? ""}</dd>
      <dt className="text-ac-faint">{tr("seatSlots.branch")}</dt>
      <dd>{row.git?.branch ?? ""}</dd>
      <dt className="text-ac-faint">{tr("seatSlots.model")}</dt>
      <dd title={row.context?.model ?? undefined}>{modelLabel(row.context?.model) ?? ""}</dd>
      <dt className="text-ac-faint">{tr("seatSlots.account")}</dt>
      <dd>{row.profile}</dd>
    </dl>
  ) : null;
  return <ExternalSession sessionKey={sessionKey} row={row} view={ownView} where={row?.surface === "desktop-app" ? "Claude Desktop" : where} facts={facts} onFocus={onFocus} />;
}

function ExternalSession({ sessionKey, row, view, where, facts, onFocus }: { sessionKey: string; row: SessionRow | undefined; view: "terminal" | "chat"; where: string; facts: ReactNode; onFocus: (() => void) | null }) {
  const t = useTimeline(sessionKey);
  // Copy conversation sits in the session's ⋯ menu (proposal C).
  const rows = useMemo(() => fold(t.events).rows, [t.events]);
  useCopySource(sessionKey, rows.length ? () => copyRows(rows, t.earlier ? () => t.earlier!.all().then((all) => fold(all).rows) : undefined) : null);
  return <ExternalBody facts={facts} lastLine={null} timeline={<LinkScope sessionKey={sessionKey}><ReadOnlyTimeline t={t} row={row} where={where} focusable={!!onFocus} terminal={view === "terminal"} copyBar={false} /></LinkScope>} />;
}

/** In a hosted terminal, the prompt Claude Code's sticky top line names — shown only while it does, i.e.
 *  while that prompt is scrolled out of view — in the app's strip, with its context from the transcript
 *  (owner, 2026-11-29). A line no prompt matches still shows as it reads. */
export function TerminalPromptStrip({ sessionKey, line, read }: { sessionKey: string; line: string | null; read?: Parameters<typeof useTimeline>[1] }) {
  const t = useTimeline(sessionKey, read);
  const rows = useMemo(() => fold(t.events).rows, [t.events]);
  const named = useMemo(() => (line ? promptNamed(rows, line) : null), [rows, line]);
  if (!line) return null;
  // A line no prompt matches is read as the last one: Claude Code's sticky line names the prompt it is answering.
  const earlier = t.earlier;
  const context = named ? promptContext(rows, named, earlier?.prompts ?? 0) : { recent: [line], first: null, latest: true, numbers: undefined };
  const loadFirst = earlier && context.first == null ? () => earlier.all().then((all) => fold(all).rows.find((r) => r.k === "user")?.text ?? null) : undefined;
  return <PromptStrip key={named?.id ?? line} recent={context.recent} first={context.first} latest={context.latest} numbers={context.numbers} loadFirst={loadFirst} />;
}

/** 7.7: one subagent's transcript, polled while it is on screen like a session's. */
export function SubagentTranscript({ parent, agentId, read = ipc.subagentTimeline }: { parent: string; agentId: string; read?: typeof ipc.subagentTimeline }) {
  const readOne = useCallback((key: string) => read(key, agentId), [read, agentId]);
  const t = useTimeline(parent, readOne);
  return <ReadOnlyTimeline t={t} sayEarlier />;
}

/** The read-only timeline of a session running elsewhere (ADR-010). Falls back
 *  to the facts while it loads or when it cannot be read. `sayEarlier`: say so when only the end was read. */
export function ReadOnlyTimeline({ t, row, where, focusable = false, terminal, sayEarlier = false, copyBar = true }: { t: TimelineState; row?: SessionRow; /** false: the session's ⋯ menu copies it (proposal C); a subagent's view keeps its own bar. */ copyBar?: boolean; /** Where the session runs, for "answer it there". */ where?: string; /** A Focus terminal button is offered next to it. */ focusable?: boolean; terminal?: boolean; /** Say so when only the end was read (a subagent's view). */ sayEarlier?: boolean }) {
  if (!t.loaded) return <p className="m-auto text-[13px] text-ac-muted">{tr("seatSlots.reading")}</p>;
  const earlier = sayEarlier && t.cut ? <EarlierNotShown /> : null;
  const state = t.error ? (
    <p role="status" className="shrink-0 border-b border-ac-line bg-ac-warn-tint px-4 py-1.5 text-xs text-ac-warn-text">
      {tr("seatSlots.unreadable", { error: t.error })}
    </p>
  ) : t.newerThanFixtures && getDevMode() ? (
    <p role="status" className="shrink-0 border-b border-ac-line bg-ac-info-tint px-4 py-1.5 text-xs text-ac-info-text">
      {tr("seatSlots.newer", { version: t.version ?? "" })}
    </p>
  ) : null;
  const notice = earlier || state ? (
    <>
      {earlier}
      {state}
    </>
  ) : null;
  if (terminal)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {notice}
        {t.earlier && <EarlierTurns prompts={t.earlier.prompts} load={t.earlier.load} />}
        <TranscriptTerminal events={t.events} />
      </div>
    );
  return <ChatTimeline events={t.events} notice={notice} earlier={t.earlier} copyBar={copyBar} agent={row?.provider === "codex" ? "Codex" : "Claude"} on={{ worktreeOf: worktreeOf(row), ...(where ? { unanswerable: focusable ? tr("seatSlots.answerFocus", { where }) : tr("seatSlots.answer", { where }) } : {}) }} />;
}

/** Tools on the store: the board's rows, then the 2.11 agent-config card
 *  (spec §11). agent-config's latest comes from its releases, as in 2.11. */
export function ToolsSlot() {
  const s = useAS();
  const [checking, setChecking] = useState(false);
  useAgentConfigLatest(s);
  const rows: ToolRowView[] = sortTools(s.tools).map((t) => ({
    id: t.id,
    name: t.name,
    where: [t.present ? t.path : null, isolatedLabel(t.id, s.accounts)].filter(Boolean).join(" · ") || null,
    version: t.present ? t.version : null,
    status: toolStatus(t),
    latest: t.latest,
    // Only tools with a verified `tooling install|upgrade` get a button (2.11 rule).
    installable: INSTALLABLE_TOOLS.has(t.id),
    how: INSTALLABLE_TOOLS.has(t.id) ? null : copyCommand(t),
    hint: t.healthy ? null : t.hint || null,
  }));
  const terminal = (toolId: string, action: "install" | "update") => INSTALLABLE_TOOLS.has(toolId) && s.open({ kind: "terminal", toolId, action });
  return (
    <ToolsPage
      rows={rows}
      checking={checking}
      on={{
        check: () => {
          forgetFailedReleaseLookups();
          setChecking(true);
          void Promise.resolve(s.act.recheckTools?.()).finally(() => setChecking(false));
        },
        update: (id) => terminal(id, "update"),
        install: (id) => terminal(id, "install"),
      }}
      below={agentConfigMissing(s) ? <NoAgentConfigCard /> : <AgentConfigCard />}
    />
  );
}
