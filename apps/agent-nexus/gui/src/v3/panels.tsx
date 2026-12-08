/**
 * The right tool windows (spec §9): Summary, Changes, Children. One open at a
 * time (frame.tsx); each says where its facts come from in the section's
 * tooltip. Adapted from the reference boards; data and actions come in as props.
 */

import type { ReactNode } from "react";
import { CircleX, ExternalLink, FolderGit2, GitBranch, GitPullRequest, Minus } from "lucide-react";
import { cn } from "../lib/utils.js";
import { IconButton } from "../ui/Button.js";
import { Act } from "./kit.js";
import { ChildGroups, ChildLine, type ChildModel } from "./sessions.js";
import { moreFiles } from "./review.js";
import { CheckoutList } from "./checkout-sections.js";
import type { Checkout } from "./checkouts.js";
import { t } from "../i18n/index.js";

export function Window({ title, aside, onHide, children }: { title: string; aside?: ReactNode; onHide: () => void; children: ReactNode }) {
  return (
    <aside aria-label={title} className="flex w-[340px] shrink-0 flex-col overflow-hidden bg-ac-panel">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-ac-line px-3">
        <span className="text-[12px] font-semibold text-ac-text">{title}</span>
        <span className="ml-auto flex items-center gap-1">
          {aside && <span className="text-[11px] text-ac-muted">{aside}</span>}
          <IconButton label={t("panels.hide")} className="size-7" onClick={onHide}>
            <Minus />
          </IconButton>
        </span>
      </div>
      <div className="min-h-0 flex-1 relative overflow-y-auto">{children}</div>
    </aside>
  );
}

function Sect({ title, source, children }: { title: string; source?: string; children: ReactNode }) {
  return (
    <section className="px-3.5 py-2.5">
      <div className="mb-1 flex h-5 items-center">
        <span className="text-[11px] font-semibold text-ac-soft" title={source}>
          {title}
        </span>
      </div>
      {children}
    </section>
  );
}

// ---------- Summary (spec §9.1) ----------

export interface SummaryFacts {
  next: { text: string; action: string } | null;
  pr: { number: number; url: string; ci: string; lifecycle: string; mergeable: string; review: string; failingChecks: string[] } | null;
  git: { branch: string | null; worktree: boolean; changed: number; ahead: number | null; behind: number | null } | null;
  /** The checkouts the session reaches, when it reaches several or its folder holds repositories (4.2, 4.4): a line each. */
  checkouts?: Checkout[];
  /** Only when the account is near its limit. */
  limit: ReactNode | null;
  more: { id: string; host: string; library: string; children: string };
}

const REVIEW_KEYS = { REVIEW_REQUIRED: "panels.pr.review.REVIEW_REQUIRED", APPROVED: "panels.pr.review.APPROVED", CHANGES_REQUESTED: "panels.pr.review.CHANGES_REQUESTED" } as const;
const LIFECYCLE_KEYS = { open: "panels.pr.lifecycle.open", merged: "panels.pr.lifecycle.merged", closed: "panels.pr.lifecycle.closed", draft: "panels.pr.lifecycle.draft" } as const;

/** "open · conflict · changes requested": lifecycle, mergeability, review — no review word when none is asked for. Pure. */
export function prLine(pr: { lifecycle: string; mergeable: string; review: string }): string {
  const merge = pr.mergeable === "CONFLICTING" ? t("panels.pr.conflict") : pr.mergeable === "MERGEABLE" ? t("panels.pr.mergeable") : pr.mergeable === "UNKNOWN" || !pr.mergeable ? "" : pr.mergeable.toLowerCase();
  const life = pr.lifecycle.toLowerCase();
  const reviewKey = REVIEW_KEYS[pr.review as keyof typeof REVIEW_KEYS];
  return [life in LIFECYCLE_KEYS ? t(LIFECYCLE_KEYS[life as keyof typeof LIFECYCLE_KEYS]) : life, merge, reviewKey ? t(reviewKey) : ""].filter(Boolean).join(" · ");
}

export function SummaryWindow({ f, nextBlocked, onNext, onCreatePr, onOpenPr, onHide, moreOpen, onToggleMore, onReview, onReviewCheckout }: { f: SummaryFacts; /** Why the next step cannot run now (the engine is stopped); absent: it can. */ nextBlocked?: string | null; onNext: () => void; onCreatePr: () => void; onOpenPr: () => void; onHide: () => void; moreOpen: boolean; onToggleMore: () => void; /** Opens the review; absent: the count stays plain text. */ onReview?: () => void; /** Opens one checkout's review (`f.checkouts`). */ onReviewCheckout?: (toplevel: string) => void }) {
  return (
    <Window title={t("panels.summary")} onHide={onHide}>
      {f.next && (
        <div className="m-3 rounded-[10px] border border-ac-line bg-ac-bg p-3">
          <p className="text-[12.5px] leading-snug text-ac-text">{f.next.text}</p>
          <div className="mt-2">
            <Act kind="accent" blocked={nextBlocked} onClick={onNext}>
              {f.next.action}
            </Act>
          </div>
        </div>
      )}
      <Sect title={t("panels.pr.title")} source={t("panels.pr.source")}>
        {f.pr ? (
          <>
            <div className="flex min-w-0 items-center gap-1.5 text-xs">
              {f.pr.ci === "FAILURE" && <CircleX className="size-3.5 shrink-0 text-ac-alert" />}
              <span className="text-ac-text">#{f.pr.number}</span>
              <span className={f.pr.ci === "FAILURE" ? "text-ac-alert-text" : "text-ac-soft"}>{f.pr.ci === "FAILURE" ? t("panels.pr.ciFailing") : t("panels.pr.ci", { status: f.pr.ci.toLowerCase() })}</span>
              <button type="button" aria-label={t("panels.pr.openOnGithub")} title={t("panels.pr.openOnGithub")} onClick={onOpenPr} className="ml-auto inline-flex shrink-0 text-ac-muted hover:text-ac-text">
                <ExternalLink className="size-3.5" />
              </button>
            </div>
            <div className="pl-5 text-xs text-ac-muted">{prLine(f.pr)}</div>
            {f.pr.failingChecks.map((c) => (
              <div key={c} className="mt-1 truncate pl-5 text-xs text-ac-alert-text">
                {t("panels.pr.checkFailed", { name: c })}
              </div>
            ))}
          </>
        ) : (
          <div className="flex items-center gap-2 text-xs text-ac-muted">
            {t("panels.pr.none")}
            <Act kind="ghost" onClick={onCreatePr}>
              {t("panels.pr.create")}
            </Act>
          </div>
        )}
      </Sect>
      {(f.git || f.checkouts) && (
        <Sect title={t("panels.git.title")} source={f.checkouts ? t("projects.checkout.source") : t("panels.git.source")}>
          {f.checkouts ? (
            <CheckoutList checkouts={f.checkouts} onOpen={onReviewCheckout} />
          ) : f.git && (
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-ac-soft">
            <GitBranch className="size-3.5 shrink-0 text-ac-muted" aria-hidden />
            <span className="truncate">{f.git.branch ?? t("panels.git.detached")}</span>
            {f.git.worktree && <FolderGit2 className="size-3.5 shrink-0 text-ac-muted" aria-label={t("panels.git.worktree")} />}
            <span className="ml-auto shrink-0 text-ac-muted">
              {!f.git.changed ? (
                t("panels.git.clean")
              ) : onReview ? (
                <button type="button" aria-label={t("panels.git.changedOpen", { n: String(f.git.changed) })} onClick={onReview} className="rounded-md text-ac-warn-text underline-offset-2 hover:underline">
                  {t("panels.git.changed", { n: String(f.git.changed) })}
                </button>
              ) : (
                <span className="text-ac-warn-text">{t("panels.git.changed", { n: String(f.git.changed) })}</span>
              )}
              {f.git.ahead || f.git.behind ? ` · ↑${f.git.ahead ?? 0} ↓${f.git.behind ?? 0}` : ""}
            </span>
          </div>
          )}
        </Sect>
      )}
      {f.limit && <Sect title={t("panels.limit")}>{f.limit}</Sect>}
      <Sect title={t("panels.more.title")}>
        <button type="button" aria-expanded={moreOpen} onClick={onToggleMore} className="text-xs text-ac-muted hover:text-ac-text">
          {t("panels.more.toggle")}
        </button>
        {moreOpen && (
          <dl className="mt-1.5 space-y-0.5 text-xs">
            {(
              [
                [t("panels.more.id"), f.more.id],
                [t("panels.more.host"), f.more.host],
                [t("panels.more.library"), f.more.library],
                [t("panels.more.children"), f.more.children],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="grid grid-cols-[72px_1fr] gap-2">
                <dt className="text-ac-muted">{k}</dt>
                <dd className="truncate text-ac-soft">{v}</dd>
              </div>
            ))}
          </dl>
        )}
      </Sect>
    </Window>
  );
}

// ---------- Changes (spec §9.2) ----------

export interface ChangedFile {
  status: "A" | "M" | "D" | "R" | "?";
  path: string;
  added: number;
  removed: number;
}

export const REVIEW_LATER = "Review arrives with the next version";

/** `onReview(path)` opens the review at that file; without a path, at the first. `more`: changed files past the list's cap. */
/** `git diff --numstat` + `git status --porcelain` lines → rows. Pure. */
export function changedFiles(numstat: string, porcelain: string): ChangedFile[] {
  const counts = new Map<string, [number, number]>();
  for (const l of numstat.split("\n").filter(Boolean)) {
    const [a, r, p] = l.split("\t");
    counts.set(p, [Number(a) || 0, Number(r) || 0]);
  }
  return porcelain
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const code = l.slice(0, 2);
      const p = l.slice(3).split(" -> ").pop()!;
      const status: ChangedFile["status"] = code.includes("?") ? "?" : code.includes("A") ? "A" : code.includes("D") ? "D" : code.includes("R") ? "R" : "M";
      const [added, removed] = counts.get(p) ?? [0, 0];
      return { status, path: p, added, removed };
    });
}

// ---------- Children (spec §9.3) ----------

/** `onOpen`: a row opens what its tree row opens — a child session, or a subagent's transcript. */
export function ChildrenWindow({ noun, children, onHide, onOpen, subagents = true }: { noun: string; children: ChildModel[]; onHide: () => void; onOpen?: (c: ChildModel) => void; subagents?: boolean }) {
  return (
    <Window title={t("panels.children")} aside={noun} onHide={onHide}>
      <div className="px-3.5 py-2">
        <ChildGroups kids={children} render={(c) => <ChildLine c={c} onOpen={onOpen} subagents={subagents} />} />
      </div>
      <p className="px-3.5 pb-3 text-[11px] leading-relaxed text-ac-muted">
        {t("panels.children.note")}
      </p>
    </Window>
  );
}
