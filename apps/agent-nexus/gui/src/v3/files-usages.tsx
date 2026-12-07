/**
 * What refers to a file or folder (road-to-a-project-tree-that-keeps-its-references 3.1, 3.2): the results view
 * in the Files window and the same list inside the Move-to-trash confirmation. The facts come from
 * `files usages` (a plain search, no model); this only lays them out and never says "all usages found".
 */

import type { ReactNode } from "react";
import { X } from "lucide-react";

import { cn } from "../lib/utils.js";
import { IconButton } from "../ui/Button.js";
import { t, tp, type TKey } from "../i18n/index.js";
import type * as ipc from "../ipc.js";

const baseName = (p: string) => p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1) || p;

const CLASS_WORD: Record<ipc.RefClass, TKey> = { exact: "files.usages.class.exact", loose: "files.usages.class.loose", persisted: "files.usages.class.persisted", unresolved: "files.usages.class.unresolved" };
const CLASS_TONE: Record<ipc.RefClass, string> = {
  exact: "border-ac-line2 text-ac-soft",
  loose: "border-ac-line2 text-ac-muted",
  persisted: "border-ac-warn bg-ac-warn-tint text-ac-text",
  unresolved: "border-ac-line2 border-dashed text-ac-muted",
};

/** Whether the person has anything to weigh before the delete: a reference, an unresolved spot, or an incomplete search. Pure. */
export const hasUsages = (u: ipc.UsagesResult) => u.refs.length > 0 || u.unresolved.length > 0 || !u.complete || u.timedOut || u.truncated > 0 || u.roots.some((r) => r.state !== "searched");

/** Refs grouped by the root they were found in, in the order the search returned them. Pure. */
export function groupByRoot(refs: readonly ipc.UsageRef[]): { root: string; refs: ipc.UsageRef[] }[] {
  const groups = new Map<string, ipc.UsageRef[]>();
  for (const r of refs) groups.set(r.root, [...(groups.get(r.root) ?? []), r]);
  return [...groups].map(([root, list]) => ({ root, refs: list }));
}

export function ClassBadge({ cls }: { cls: ipc.RefClass }) {
  return (
    <span data-ref-class={cls} className={cn("shrink-0 rounded-full border px-1.5 text-[10.5px]", CLASS_TONE[cls])}>
      {t(CLASS_WORD[cls])}
    </span>
  );
}

const UNRESOLVED_KINDS = ["ts-unresolved-import", "php-dynamic-class", "file-skipped", "root-unreadable", "deadline", "limit"] as const;
/** An unresolved entry in words, from its kind; the CLI's English `reason` is never shown. Pure. */
export const unresolvedText = (r: ipc.UsageRef): string => t((UNRESOLVED_KINDS as readonly string[]).includes(r.kind) ? (`files.usages.unresolvedKind.${r.kind}` as TKey) : "files.usages.unresolvedKind.other");

const where = (r: ipc.UsageRef) => (r.path ? `${r.path}${r.line ? `:${r.line}` : ""}` : "");

/** What the search could not promise: unreadable roots, the time limit, refs cut by the limit, files not all looked at. */
export function Completeness({ u }: { u: ipc.UsagesResult }) {
  const lines: string[] = [];
  for (const r of u.roots) if (r.state === "unreadable") lines.push(t("files.usages.unreadable", { root: baseName(r.root) }));
  if (u.timedOut) lines.push(t("files.usages.timedOut"));
  else if (!u.complete) lines.push(t("files.usages.incomplete"));
  if (u.truncated > 0) lines.push(tp("files.usages.truncated", u.truncated));
  if (!lines.length) return null;
  return (
    <p role="note" data-usages-incomplete="" className="text-[11.5px] text-ac-warn-text">
      {lines.join(" · ")}
    </p>
  );
}

export function CountsLine({ u }: { u: ipc.UsagesResult }) {
  return <p data-usages-counts="" className="text-[11.5px] text-ac-muted">{t("files.usages.counts", { exact: u.counts.exact, loose: u.counts.loose, persisted: u.counts.persisted, unresolved: u.counts.unresolved })}</p>;
}

function RefLine({ r, onOpen }: { r: ipc.UsageRef; onOpen?: (root: string, path: string, line?: number) => void }) {
  const inner = (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <ClassBadge cls={r.class} />
        <span className="truncate text-[12px] text-ac-text">
          {where(r) || (r.class === "unresolved" ? unresolvedText(r) : "")}
        </span>
      </span>
      {r.class === "persisted" && <span className="text-[11px] text-ac-warn-text">{t("files.usages.persistedWhy")}</span>}
      {r.class === "unresolved" && where(r) && <span className="text-[11px] text-ac-muted">{unresolvedText(r)}</span>}
      {r.preview && <span className="truncate font-ac-mono text-[11px] text-ac-muted">{r.preview}</span>}
    </>
  );
  if (onOpen && r.path)
    return (
      <button type="button" data-usage-ref={r.path} onClick={() => onOpen(r.root, r.path, r.line)} title={r.path} className="flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1 text-left hover:bg-ac-raise">
        {inner}
      </button>
    );
  return (
    <div data-usage-ref={r.path} className="flex min-w-0 flex-col gap-0.5 px-2 py-1">
      {inner}
    </div>
  );
}

/** The results view; it replaces the tree until it is closed. */
export function UsagesView({ name, state, onOpen, onClose }: { name: string; state: ipc.UsagesResult | { failed: string } | "loading"; onOpen: (root: string, path: string, line?: number) => void; onClose: () => void }) {
  const u = typeof state === "object" && "schema" in state ? state : null;
  let body: ReactNode;
  if (state === "loading") body = <p className="px-3 py-2 text-[12px] text-ac-muted">{t("files.usages.loading")}</p>;
  else if (!u) body = <p role="alert" className="px-3 py-2 text-[12px] text-ac-alert-text">{t("files.usages.failed", { message: "failed" in (state as object) ? (state as { failed: string }).failed : "" })}</p>;
  else {
    const all = [...u.refs, ...u.unresolved];
    body = (
      <>
        <div className="space-y-0.5 px-3 py-1.5">
          <p className="text-[11.5px] text-ac-muted">{t("files.usages.plain")}</p>
          <CountsLine u={u} />
          <Completeness u={u} />
        </div>
        {all.length === 0 && <p className="px-3 py-1 text-[12px] text-ac-soft">{t("files.usages.none")}</p>}
        <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
          {groupByRoot(all).map((g) => (
            <section key={g.root} aria-label={baseName(g.root)} data-usage-root={g.root}>
              <h3 className="px-2 pt-2 text-[11.5px] font-semibold text-ac-muted" title={g.root}>
                {baseName(g.root) || t("files.usages.noRoot")}
              </h3>
              {g.refs.map((r, i) => (
                <RefLine key={`${r.path}:${r.line ?? 0}:${r.kind}:${i}`} r={r} onOpen={onOpen} />
              ))}
            </section>
          ))}
        </div>
      </>
    );
  }
  return (
    <section aria-label={t("files.usages.label")} data-usages-view="" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-ac-line px-3">
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-ac-text" title={name}>
          {t("files.usages.title", { name })}
        </span>
        <IconButton label={t("files.usages.close")} className="size-6" onClick={onClose}>
          <X />
        </IconButton>
      </div>
      {body}
    </section>
  );
}

const SHOWN = 8;

/** The confirmation body of a delete when something refers to the target (3.2). */
export function UsagesConfirmBody({ name, u }: { name: string; u: ipc.UsagesResult }) {
  const order: ipc.RefClass[] = ["persisted", "exact", "loose"];
  const refs = [...u.refs].sort((a, b) => order.indexOf(a.class) - order.indexOf(b.class));
  const shown = refs.slice(0, SHOWN);
  const rest = refs.length - shown.length;
  return (
    <div className="space-y-2 text-[12.5px]" data-delete-usages="">
      <p>{u.refs.length > 0 ? tp("files.delete.refersTo", u.refs.length, { name }) : t("files.delete.notSure", { name })}</p>
      {u.counts.persisted > 0 && <p data-persisted-warning="" className="rounded-md border border-ac-warn bg-ac-warn-tint px-2 py-1 text-[12px]">{tp("files.delete.persisted", u.counts.persisted)}</p>}
      {groupByRoot(shown).map((g) => (
        <div key={g.root}>
          <p className="text-[11.5px] font-semibold text-ac-muted">{baseName(g.root)}</p>
          <ul className="space-y-0.5">
            {g.refs.map((r, i) => (
              <li key={`${r.path}:${r.line ?? 0}:${i}`} className="flex items-center gap-1.5">
                <ClassBadge cls={r.class} />
                <span className="truncate font-ac-mono text-[11.5px]" title={where(r)}>
                  {where(r)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {rest > 0 && <p className="text-ac-muted">{tp("files.delete.more", rest)}</p>}
      {u.unresolved.length > 0 && (
        <div data-delete-unresolved="">
          <p className="text-[11.5px] font-semibold text-ac-muted">{tp("files.delete.unresolved", u.unresolved.length)}</p>
          <ul className="space-y-0.5">
            {u.unresolved.slice(0, SHOWN).map((r, i) => (
              <li key={`${r.path}:${i}`} className="text-[11.5px] text-ac-soft">
                {where(r) ? <span className="font-ac-mono">{where(r)}</span> : null}
                {where(r) ? <span className="text-ac-muted"> — {unresolvedText(r)}</span> : <span>{unresolvedText(r)}</span>}
              </li>
            ))}
          </ul>
          {u.unresolved.length > SHOWN && <p className="text-ac-muted">{tp("files.delete.more", u.unresolved.length - SHOWN)}</p>}
        </div>
      )}
      <Completeness u={u} />
      <p className="text-ac-muted">{t("files.delete.undoable")}</p>
    </div>
  );
}
