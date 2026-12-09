/**
 * The move preview in the Files window (road-to-a-project-tree-that-keeps-its-references 4.1, preview half): the
 * edits a move would need, grouped by repository, from `files move-plan` (a plain search, no model). Apply is
 * closed (R9's gate table does not exist), so this only lays the plan out: ticking changes the view and nothing else.
 */

import { useState, type ReactNode } from "react";
import { X } from "lucide-react";

import { IconButton, Button } from "../ui/Button.js";
import { t, tp } from "../i18n/index.js";
import type * as ipc from "../ipc.js";
import { ClassBadge, unresolvedText } from "./files-usages.js";

const baseName = (p: string) => p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1) || p;
const where = (e: { path: string; line?: number }) => `${e.path}${e.line ? `:${e.line}` : ""}`;

/** The state of "Check again": the plan re-run bound to its token. */
export type MoveCheck = null | "checking" | "current" | { stale: NonNullable<ipc.FileRefusal["changed"]> } | { failed: string };

/** What a plan can still not promise, in words; always at least the "can still miss" line. Pure. */
export function planCompleteness(p: Pick<ipc.MovePlan, "complete" | "timedOut" | "truncated">): string[] {
  const lines: string[] = [];
  if (p.timedOut) lines.push(t("files.usages.timedOut"));
  else if (!p.complete) lines.push(t("files.usages.incomplete"));
  if (p.truncated > 0) lines.push(tp("files.usages.truncated", p.truncated));
  if (!lines.length) lines.push(t("files.movePlan.completeNote"));
  return lines;
}

const afterWord = (e: ipc.MoveEdit): string => t(e.class === "persisted" ? "files.movePlan.after.persisted" : e.kind === "ts-barrel" ? "files.movePlan.after.barrel" : "files.movePlan.after.stays");

const UNRESOLVED_FIND = ["ts-unresolved-import", "php-dynamic-class", "file-skipped", "root-unreadable", "deadline", "limit"];
/** An unresolved spot in words, from its kind; the CLI's English reason is never shown. Pure. */
const unresolvedWord = (r: ipc.UsageRef): string => (UNRESOLVED_FIND.includes(r.kind) ? unresolvedText(r) : t("files.movePlan.unresolvedKind.compute"));

const editKey = (root: string, e: ipc.MoveEdit, i: number) => `${root}\u0000${e.path}:${e.line}:${e.column}:${e.kind}:${i}`;

function EditRow({ e, on, onToggle, onOpen }: { e: ipc.MoveEdit; on: boolean; onToggle: () => void; onOpen: (root: string, path: string, line?: number) => void }) {
  const spot = where(e);
  return (
    <div data-move-edit={spot} data-ref-class={e.class} className="flex min-w-0 items-start gap-2 rounded-md px-2 py-1 hover:bg-ac-raise">
      <input type="checkbox" aria-label={t("files.movePlan.select", { where: spot })} checked={e.locked ? false : on} disabled={e.locked} onChange={onToggle} className="mt-0.5 size-3.5 shrink-0 accent-ac-soft" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <button type="button" title={e.path} onClick={() => onOpen(e.root, e.path, e.line)} className="flex min-w-0 items-center gap-1.5 text-left">
          <ClassBadge cls={e.class} />
          <span className="truncate text-[12px] text-ac-text">{spot}</span>
          {e.insert && <span className="shrink-0 text-[11px] text-ac-soft">{t("files.movePlan.insert")}</span>}
        </button>
        {e.class === "persisted" && <span className="text-[11px] text-ac-warn-text">{t("files.usages.persistedWhy")}</span>}
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 font-ac-mono text-[11px]">
          {e.before !== "" && <code className="break-all text-ac-muted">{e.before}</code>}
          {e.before !== "" && <span aria-hidden className="text-ac-soft">→</span>}
          {e.after === null ? <span className="font-sans text-ac-soft">{afterWord(e)}</span> : <code className="break-all text-ac-text">{e.after}</code>}
        </span>
      </div>
    </div>
  );
}

/** The preview; it replaces the tree until it is closed. */
export function MovePreviewView({ name, to, state, check, onCheck, onRenew, onOpen, onClose }: { name: string; to: string; state: ipc.MovePlan | { failed: string } | "loading"; check: MoveCheck; onCheck: () => void; onRenew: () => void; onOpen: (root: string, path: string, line?: number) => void; onClose: () => void }) {
  const plan = typeof state === "object" && "schema" in state ? state : null;
  // Ticks are view state only, kept per plan; a new plan starts from the engine's own selection.
  const [ticks, setTicks] = useState<{ hash: string; on: ReadonlyMap<string, boolean> }>({ hash: "", on: new Map() });
  const tick = (k: string, e: ipc.MoveEdit) => (ticks.hash === plan?.binding.hash ? ticks.on.get(k) : undefined) ?? e.selected;
  const toggle = (k: string, e: ipc.MoveEdit) => plan && setTicks((c) => ({ hash: plan.binding.hash, on: new Map(c.hash === plan.binding.hash ? c.on : []).set(k, !tick(k, e)) }));

  let body: ReactNode;
  if (state === "loading") body = <p className="px-3 py-2 text-[12px] text-ac-muted">{t("files.movePlan.loading")}</p>;
  else if (!plan) body = <p role="alert" className="px-3 py-2 text-[12px] text-ac-alert-text">{(state as { failed: string }).failed}</p>;
  else {
    const edits = plan.groups.reduce((n, g) => n + g.edits.length, 0);
    body = (
      <>
        <div className="space-y-0.5 px-3 py-1.5">
          <p className="text-[11.5px] text-ac-muted">{t("files.movePlan.plain")}</p>
          <p data-move-counts="" className="text-[11.5px] text-ac-muted">{t("files.movePlan.counts", plan.counts)}</p>
          <p role="note" data-move-completeness="" className="text-[11.5px] text-ac-warn-text">{planCompleteness(plan).join(" · ")}</p>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
          {edits === 0 && plan.unresolved.length === 0 && <p className="px-2 py-1 text-[12px] text-ac-soft">{t("files.movePlan.none")}</p>}
          {plan.groups.map((g) => (
            <section key={g.root} aria-label={baseName(g.root)} data-move-root={g.root}>
              <h3 className="flex items-baseline gap-2 px-2 pt-2 text-[11.5px] font-semibold text-ac-muted" title={g.root}>
                <span>{baseName(g.root)}</span>
                <span className="font-normal font-ac-mono">{g.head ? t("files.movePlan.head", { head: g.head.slice(0, 7) }) : t("files.movePlan.noGit")}</span>
              </h3>
              {g.edits.map((e, i) => {
                const k = editKey(g.root, e, i);
                return <EditRow key={k} e={e} on={tick(k, e)} onToggle={() => toggle(k, e)} onOpen={onOpen} />;
              })}
            </section>
          ))}
          {plan.unresolved.length > 0 && (
            <section data-move-unresolved="" className="px-2 pt-2">
              <h3 className="text-[11.5px] font-semibold text-ac-muted">{tp("files.movePlan.unresolved", plan.unresolved.length)}</h3>
              <ul className="space-y-0.5">
                {plan.unresolved.map((r, i) => (
                  <li key={`${r.path}:${r.line ?? 0}:${i}`} className="text-[11.5px] text-ac-soft">
                    {r.path ? <span className="font-ac-mono">{where(r)}</span> : null}
                    {r.path ? <span className="text-ac-muted"> — {unresolvedWord(r)}</span> : <span>{unresolvedWord(r)}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <div className="shrink-0 space-y-1.5 border-t border-ac-line px-3 py-2">
          <p data-move-gate="" className="text-[11.5px] text-ac-muted">{t("files.movePlan.gate")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={check === "checking"} onClick={onCheck}>
              {t(check === "checking" ? "files.movePlan.checking" : "files.movePlan.check")}
            </Button>
            {check === "current" && <span role="status" className="text-[11.5px] text-ac-ok-text">{t("files.movePlan.current")}</span>}
          </div>
          {check && typeof check === "object" && "stale" in check && (
            <div role="alert" className="space-y-1 text-[11.5px] text-ac-warn-text">
              <p>{t("files.movePlan.stale")}</p>
              <ul className="list-disc pl-4">
                {check.stale.length === 0 && <li>{t("files.movePlan.staleUnknown")}</li>}
                {check.stale.map((c, i) => (
                  <li key={`${c.root}:${c.path}:${i}`}>{c.what === "head" ? t("files.movePlan.staleHead", { root: baseName(c.root) }) : t("files.movePlan.staleFile", { path: c.path })}</li>
                ))}
              </ul>
              <Button size="sm" onClick={onRenew}>{t("files.movePlan.renew")}</Button>
            </div>
          )}
          {check && typeof check === "object" && "failed" in check && <p role="alert" className="text-[11.5px] text-ac-alert-text">{check.failed}</p>}
        </div>
      </>
    );
  }
  return (
    <section aria-label={t("files.movePlan.label")} data-move-preview="" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-ac-line px-3">
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-ac-text" title={`${name} → ${to}`}>
          {t("files.movePlan.title", { name, to })}
        </span>
        <IconButton label={t("files.movePlan.close")} className="size-6" onClick={onClose}>
          <X />
        </IconButton>
      </div>
      {body}
    </section>
  );
}

