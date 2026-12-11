/**
 * The move preview in the Files window (road-to-a-project-tree-that-keeps-its-references 4.1–4.4): the edits a move
 * would need, grouped by repository, from `files move-plan` (a plain search, no model). Apply is offered only when the
 * plan's gate (R9) is open; the window has no switch for it (AI council 2026-12-10: the CLI sets it). Closed, ticking
 * changes the view and nothing else, and the gate's reason is said in words from the plan, never the CLI's English.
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

/** The state of "Apply move": running, refused (stale names what changed), or done with the CLI's result. */
export type MoveApply = null | "applying" | { failed: string } | { stale: NonNullable<ipc.FileRefusal["changed"]> } | { done: ipc.MoveApplyJson; undone?: boolean };

/** Why the gate is closed, from the plan itself (mirrors src/files/apply-gate.ts `gateFor`); `unknown` when the plan names no languages. Pure. */
export function gateClass(p: Pick<ipc.MovePlan, "from" | "complete" | "timedOut" | "truncated" | "gate">): "folder" | "incomplete" | "php" | "text" | "off" | "unknown" {
  const langs = p.gate.languages;
  if (!langs) return "unknown";
  if (p.from.kind !== "file") return "folder";
  if (!p.complete || p.timedOut || p.truncated > 0) return "incomplete";
  if (langs.includes("php")) return "php";
  if (!langs.includes("typescript")) return "text";
  return "off";
}

const LANGUAGE_NAME: Record<string, string> = { typescript: "TypeScript", php: "PHP" };
const languageName = (l: string) => LANGUAGE_NAME[l] ?? (l === "text" ? t("files.movePlan.language.text") : l);

/** The CLI command that switches TypeScript apply on; the window offers no switch (AI council 2026-12-10). A command, not translated. */
const APPLY_ON_COMMAND = "agent-nexus files settings set apply-typescript on";

/**
 * The approved checks of the roots a move may touch (R10), read with `files checks --root R --json` before Apply:
 * reading, unreadable, or the commands per root exactly as stored.
 */
export type ApprovedChecks = "loading" | "failed" | { root: string; commands: string[] }[];

/** An edit can be ticked for apply: not stored data and it has new text. */
const tickable = (e: ipc.MoveEdit) => !e.locked && e.after !== null;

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

function EditRow({ e, on, live, onToggle, onOpen }: { e: ipc.MoveEdit; on: boolean; live: boolean; onToggle: () => void; onOpen: (root: string, path: string, line?: number) => void }) {
  const spot = where(e);
  // With apply open an edit without new text cannot be ticked; closed, the ticks are view state as before.
  const off = live ? !tickable(e) : e.locked;
  return (
    <div data-move-edit={spot} data-ref-class={e.class} className="flex min-w-0 items-start gap-2 rounded-md px-2 py-1 hover:bg-ac-raise">
      <input type="checkbox" aria-label={t("files.movePlan.select", { where: spot })} checked={off ? false : on} disabled={off} onChange={onToggle} className="mt-0.5 size-3.5 shrink-0 accent-ac-soft" />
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
export function MovePreviewView({
  name,
  to,
  state,
  check,
  apply = null,
  approved = null,
  onCheck,
  onRenew,
  onApply,
  onUndo,
  onOpen,
  onClose,
}: {
  name: string;
  to: string;
  state: ipc.MovePlan | { failed: string } | "loading";
  check: MoveCheck;
  apply?: MoveApply;
  /** The approved checks per root, shown before Apply (R10); null: not read (apply closed). */
  approved?: ApprovedChecks | null;
  onCheck: () => void;
  onRenew: () => void;
  onApply?: (ticks: { select: number[]; unselect: number[] }) => void;
  onUndo?: (entry: string) => void;
  onOpen: (root: string, path: string, line?: number) => void;
  onClose: () => void;
}) {
  const plan = typeof state === "object" && "schema" in state ? state : null;
  const live = !!plan?.gate.apply && !!onApply;
  // Ticks are kept per plan; a new plan starts from the engine's own selection. With apply open they are sent as
  // the difference from that selection (--select / --unselect), so the engine's exact edits need no list.
  const [ticks, setTicks] = useState<{ hash: string; on: ReadonlyMap<string, boolean> }>({ hash: "", on: new Map() });
  const tick = (k: string, e: ipc.MoveEdit) => (ticks.hash === plan?.binding.hash ? ticks.on.get(k) : undefined) ?? e.selected;
  const toggle = (k: string, e: ipc.MoveEdit) => plan && setTicks((c) => ({ hash: plan.binding.hash, on: new Map(c.hash === plan.binding.hash ? c.on : []).set(k, !tick(k, e)) }));

  const diff = (): { select: number[]; unselect: number[] } => {
    const out = { select: [] as number[], unselect: [] as number[] };
    let n = 0;
    for (const g of plan?.groups ?? [])
      g.edits.forEach((e, i) => {
        const id = e.id ?? n;
        n++;
        if (!tickable(e)) return;
        const on = tick(editKey(g.root, e, i), e);
        if (on && !e.selected) out.select.push(id);
        if (!on && e.selected) out.unselect.push(id);
      });
    return out;
  };

  // The roots `files move-apply --check` runs checks in: the move's own two, and each root with a ticked edit.
  const checkRoots = (): Set<string> => {
    const out = new Set<string>(plan ? [plan.from.root, plan.to.root] : []);
    for (const g of plan?.groups ?? []) g.edits.forEach((e, i) => tickable(e) && tick(editKey(g.root, e, i), e) && out.add(e.root));
    return out;
  };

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
                return <EditRow key={k} e={e} on={tick(k, e)} live={live} onToggle={() => toggle(k, e)} onOpen={onOpen} />;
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
          {live ? <p className="text-[11.5px] text-ac-muted">{t("files.movePlan.applyNote")}</p> : <GateNote plan={plan} />}
          {live && approved !== null && !(apply && typeof apply === "object" && "done" in apply) && <ChecksBefore approved={approved} roots={checkRoots()} />}
          {apply && typeof apply === "object" && "done" in apply ? (
            <ApplyResult plan={plan} done={apply.done} undone={!!apply.undone} onUndo={onUndo} />
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {live && !(apply && typeof apply === "object" && "done" in apply) && (
              <Button size="sm" variant="primary" disabled={apply === "applying" || check === "checking"} onClick={() => onApply?.(diff())}>
                {t(apply === "applying" ? "files.movePlan.applying" : "files.movePlan.apply")}
              </Button>
            )}
            {!(apply && typeof apply === "object" && "done" in apply) && (
              <Button size="sm" disabled={check === "checking" || apply === "applying"} onClick={onCheck}>
                {t(check === "checking" ? "files.movePlan.checking" : "files.movePlan.check")}
              </Button>
            )}
            {check === "current" && <span role="status" className="text-[11.5px] text-ac-ok-text">{t("files.movePlan.current")}</span>}
          </div>
          {check && typeof check === "object" && "stale" in check && <Stale changed={check.stale} onRenew={onRenew} />}
          {check && typeof check === "object" && "failed" in check && <p role="alert" className="text-[11.5px] text-ac-alert-text">{check.failed}</p>}
          {apply && typeof apply === "object" && "stale" in apply && <Stale changed={apply.stale} onRenew={onRenew} nothingMoved />}
          {apply && typeof apply === "object" && "failed" in apply && <p role="alert" className="text-[11.5px] text-ac-alert-text">{apply.failed}</p>}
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

/** R10: the approved checks that will run before and after the move, word for word, per root; Apply stays open either way. */
function ChecksBefore({ approved, roots }: { approved: ApprovedChecks; roots: ReadonlySet<string> }) {
  const shown = typeof approved === "string" ? [] : approved.filter((r) => roots.has(r.root) && r.commands.length > 0);
  let body: ReactNode;
  if (approved === "loading") body = <p>{t("files.movePlan.checksBefore.loading")}</p>;
  else if (approved === "failed") body = <p className="text-ac-warn-text">{t("files.movePlan.checksBefore.failed")}</p>;
  else if (shown.length === 0) body = <p>{t("files.movePlan.checksBefore.none")}</p>;
  else
    body = (
      <>
        <p>{t("files.movePlan.checksBefore.label")}</p>
        {shown.map((r) => (
          <div key={r.root} data-check-root={r.root} className="pl-2">
            <p className="font-semibold" title={r.root}>{baseName(r.root)}</p>
            <ul className="space-y-0.5 pl-2">
              {r.commands.map((c, i) => (
                <li key={`${c}:${i}`}>
                  <code className="whitespace-pre-wrap break-all font-ac-mono text-ac-text">{c}</code>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </>
    );
  return (
    <div data-move-checks-before="" className="space-y-0.5 text-[11.5px] text-ac-muted">
      {body}
    </div>
  );
}

function Stale({ changed, onRenew, nothingMoved = false }: { changed: NonNullable<ipc.FileRefusal["changed"]>; onRenew: () => void; nothingMoved?: boolean }) {
  return (
    <div role="alert" className="space-y-1 text-[11.5px] text-ac-warn-text">
      <p>
        {t("files.movePlan.stale")}
        {nothingMoved ? ` ${t("files.movePlan.applyStale")}` : ""}
      </p>
      <ul className="list-disc pl-4">
        {changed.length === 0 && <li>{t("files.movePlan.staleUnknown")}</li>}
        {changed.map((c, i) => (
          <li key={`${c.root}:${c.path}:${i}`}>{c.what === "head" ? t("files.movePlan.staleHead", { root: baseName(c.root) }) : t("files.movePlan.staleFile", { path: c.path })}</li>
        ))}
      </ul>
      <Button size="sm" onClick={onRenew}>{t("files.movePlan.renew")}</Button>
    </div>
  );
}

/** Why apply is closed, in words per reason class, with the languages the plan touches. */
function GateNote({ plan }: { plan: ipc.MovePlan }) {
  const cls = gateClass(plan);
  const langs = plan.gate.languages ?? [];
  return (
    <div data-move-gate="" className="space-y-0.5 text-[11.5px] text-ac-muted">
      <p>
        {t("files.movePlan.gateClosed")} {t(`files.movePlan.gateWhy.${cls}`)}
        {cls === "off" && <code className="ml-1 font-ac-mono text-ac-text">{APPLY_ON_COMMAND}</code>}
      </p>
      {langs.length > 0 && <p>{t("files.movePlan.gateLanguages", { languages: langs.map(languageName).join(", ") })}</p>}
      <p>{t("files.movePlan.gateMoveTo")}</p>
    </div>
  );
}

const OUTCOME_TONE: Record<ipc.MoveCheckOutcome, string> = {
  ok: "text-ac-ok-text",
  broke: "font-semibold text-ac-alert-text",
  "still-failing": "text-ac-warn-text",
  fixed: "text-ac-ok-text",
  "after-only": "text-ac-muted",
};

/** What the apply did: the move, the edits, what stayed and why, the built-in check, and Undo with the approved checks beside it. */
function ApplyResult({ plan, done, undone, onUndo }: { plan: ipc.MovePlan; done: ipc.MoveApplyJson; undone: boolean; onUndo?: (entry: string) => void }) {
  const edits = plan.groups.flatMap((g) => g.edits);
  const byId = (id?: number) => (id === undefined ? undefined : edits.find((e, i) => (e.id ?? i) === id));
  const applied = done.applied?.length ?? 0;
  const notApplied = done.notApplied ?? [];
  const unresolved = Array.isArray(done.unresolved) ? done.unresolved.length : plan.unresolved.length;
  const failures = done.builtinCheck?.failures ?? [];
  const checks = done.checks ?? [];
  const movedName = baseName(done.moved?.path ?? plan.from.path);
  const movedTo = done.moved?.to ?? plan.to.path;
  return (
    <section role="status" aria-label={t("files.movePlan.result.label")} data-move-result="" className="space-y-1 text-[11.5px] text-ac-text">
      <p className="font-semibold">{t("files.movePlan.result.moved", { name: movedName, to: movedTo })}</p>
      <p>{tp("files.movePlan.result.applied", applied)}</p>
      {notApplied.length > 0 && (
        <div data-move-not-applied="">
          <p className="text-ac-warn-text">{tp("files.movePlan.result.notApplied", notApplied.length)}</p>
          <ul className="list-disc pl-4 text-ac-muted">
            {notApplied.map((n, i) => {
              const e = byId(n.id);
              const path = n.path ?? e?.path ?? "";
              const line = n.line ?? e?.line;
              return (
                <li key={`${n.root ?? ""}:${path}:${n.id ?? i}`}>
                  <span className="font-ac-mono">{where({ path, line })}</span> — {t(/attach/i.test(n.reason ?? "") ? "files.movePlan.result.attach" : "files.movePlan.result.notAppliedOther")}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {unresolved > 0 && <p className="text-ac-muted">{tp("files.movePlan.result.unresolved", unresolved)}</p>}
      {done.builtinCheck && (failures.length === 0 ? (
        <p className="text-ac-ok-text">{t("files.movePlan.result.builtinOk")}</p>
      ) : (
        <div data-move-builtin="">
          <p className="text-ac-alert-text">{tp("files.movePlan.result.builtinFailed", failures.length)}</p>
          <ul className="list-disc pl-4">
            {failures.map((f, i) => (
              <li key={`${f.path ?? ""}:${f.line ?? 0}:${i}`} className="font-ac-mono">
                {where({ path: f.path ?? "", line: f.line })}
                {f.specifier ? <code className="ml-1.5 text-ac-muted">{f.specifier}</code> : null}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <div className="flex flex-wrap items-start gap-2 pt-1">
        <Button size="sm" disabled={undone || !onUndo} onClick={() => onUndo?.(done.entry)}>
          {t("files.movePlan.result.undo")}
        </Button>
        {checks.length > 0 && (
          <ul aria-label={t("files.movePlan.checks.label")} data-move-checks="" className="min-w-0 flex-1 space-y-0.5">
            {checks.map((c, i) => (
              <li key={`${c.root}:${c.command}:${i}`} data-check-outcome={c.outcome} className={`flex min-w-0 flex-wrap items-baseline gap-x-1.5 ${OUTCOME_TONE[c.outcome] ?? "text-ac-muted"}`}>
                <code className="break-all font-ac-mono">{c.command}</code>
                <span>{OUTCOME_TONE[c.outcome] ? t(`files.movePlan.checks.${c.outcome}`) : c.outcome}</span>
              </li>
            ))}
          </ul>
        )}
        {done.checksError && (
          <p data-move-checks-error="" className="min-w-0 flex-1 text-ac-alert-text">
            {t("files.movePlan.checks.error")}
          </p>
        )}
      </div>
      {undone && <p className="text-ac-muted">{t("files.movePlan.result.undone")}</p>}
    </section>
  );
}
