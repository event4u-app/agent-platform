/**
 * Tools (spec §10.4, tools.png): one row per tool, and its updates as
 * Needs-you items. An update installs the new version for sessions
 * started afterwards; it never restarts or touches a running session.
 */

import type { ReactNode } from "react";
import { Download, LoaderCircle, RefreshCw } from "lucide-react";
import { Button } from "../ui/Button.js";
import type { ToolStatus } from "../vm/rules.js";
import type { ToolEntry } from "../vm/types.js";
import { Act, Chip } from "./kit.js";
import type { NeedItem } from "./needs.js";
import { PageBody } from "./pages.js";
import { t } from "../i18n/index.js";

export interface ToolRowView {
  id: string;
  name: string;
  /** Path, or how it is installed, plus one fact ("· signed in"). */
  where: string | null;
  version: string | null;
  status: ToolStatus;
  latest: string | null;
  /** False: Agent Nexus has no verified install or update for it (agy); the row says how instead. Absent: it has. */
  installable?: boolean;
  /** The command the tool's own hint names, for a tool the app cannot install. */
  how?: string | null;
  /** Why an unhealthy tool needs a look (the CLI's hint), shown on its chip. */
  hint?: string | null;
}

const STATUS_CHIP = { ok: "transcript.tools.status.ok", unknown: "transcript.tools.status.unknown", attention: "transcript.tools.status.attention" } as const;

export function ToolsPage({ rows, checking, on, below }: { rows: ToolRowView[]; checking: boolean; on: { check: () => void; update: (id: string) => void; install: (id: string) => void }; below?: ReactNode }) {
  return (
    <PageBody
      title={t("transcript.tools.title")}
      sub={t("transcript.tools.sub")}
      actions={
        <Button size="sm" onClick={on.check} disabled={checking}>
          {checking ? <LoaderCircle className="animate-spin" /> : <RefreshCw />} {checking ? t("transcript.tools.checking") : t("transcript.tools.check")}
        </Button>
      }
    >
      <ul aria-label={t("transcript.tools.title")} className="overflow-hidden rounded-[10px] border border-ac-line bg-ac-panel">
        {rows.map((row) => (
          <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_130px_140px] items-center gap-3 border-b border-ac-line px-4 py-3 last:border-b-0">
            <span className="min-w-0">
              <span className="block truncate text-[13px] text-ac-text">{row.name}</span>
              {row.where && (
                <span className="mt-0.5 block truncate font-ac-mono text-[11px] text-ac-muted" title={row.where}>
                  {row.where}
                </span>
              )}
            </span>
            <span className="font-ac-mono text-xs text-ac-soft">{row.version ?? "—"}</span>
            <span className="flex justify-end">
              {row.installable === false && (row.status === "missing" || (row.status === "update" && row.latest)) ? (
                <Chip kind="meta" title={row.status === "missing" ? `${t("transcript.tools.cannotInstall")}${row.how ? ` ${t("transcript.tools.inTerminal", { how: row.how })}` : ""}` : t("transcript.tools.cannotUpdate")}>
                  {row.status === "missing" ? t("transcript.tools.notInstalled") : t("transcript.tools.available", { latest: row.latest ?? "" })}
                </Chip>
              ) : row.status === "update" && row.latest ? (
                <Act kind="accent" onClick={() => on.update(row.id)}>
                  <Download /> {t("transcript.tools.updateTo", { latest: row.latest })}
                </Act>
              ) : row.status === "missing" ? (
                <Act kind="accent" onClick={() => on.install(row.id)}>
                  <Download /> {t("transcript.tools.install")}
                </Act>
              ) : (
                <Chip tone={row.status === "attention" ? "warn" : undefined} kind={row.status === "attention" ? "status" : "meta"} title={row.status === "attention" ? (row.hint ?? undefined) : undefined}>
                  {STATUS_CHIP[row.status as keyof typeof STATUS_CHIP] ? t(STATUS_CHIP[row.status as keyof typeof STATUS_CHIP]) : row.status}
                </Chip>
              )}
            </span>
          </li>
        ))}
      </ul>
      {below && <div className="mt-6">{below}</div>}
    </PageBody>
  );
}

/** The whole Needs-you queue: the CLI's items, then one update per outdated tool. The one count the window and the tray show (5.3). Pure. */
export function allNeeds(d: { needs: readonly NeedItem[]; tools: readonly ToolEntry[]; nowMs: number; held?: Readonly<Record<string, string>> }): NeedItem[] {
  return [...d.needs, ...updateNeeds(d.tools, new Date(d.nowMs).toISOString(), d.held)];
}

/** One "update" item per installed tool behind its latest version; one put off with Later (`held`: id → version) stays away until the next version. Pure. */
export function updateNeeds(tools: readonly ToolEntry[], since: string, held: Readonly<Record<string, string>> = {}): NeedItem[] {
  return tools
    .filter((tool) => tool.present && tool.version && tool.latest && tool.latest !== tool.version && held[`update:${tool.id}`] !== tool.latest)
    .map((tool) => ({
      id: `update:${tool.id}`,
      kind: "update",
      subject: `tool:${tool.id}`,
      who: tool.name,
      what: `${tool.version} → ${tool.latest}`,
      detail: t("transcript.tools.updateDetail"),
      verb: "Update",
      since,
      version: tool.latest!,
    }));
}
