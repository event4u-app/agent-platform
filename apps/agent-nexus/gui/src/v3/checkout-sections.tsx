/**
 * The Git surfaces of a session that reaches several checkouts (road-to-projects-that-know-their-repositories
 * J9, 4.2, 4.4): the bar's "+N", one line per checkout in the details and the Live flyout, one section per
 * checkout in Changes, a checkout per Review. Each names the repository and its branch; what a section shows
 * and does is that checkout's only. A session with one checkout never renders any of this.
 */
import { useEffect, useState, type ReactNode } from "react";
import { FolderGit2, GitBranch } from "lucide-react";
import { t, tp } from "../i18n/index.js";
import { Segmented } from "../ui/Segmented.js";
import { Window } from "./panels.js";
import type { Checkout } from "./checkouts.js";

/** The checkout's branch, or why it has none. Pure. */
export const branchOf = (c: Checkout): string => c.branch ?? (c.read ? t("projects.git.detached") : t("projects.checkout.unread"));

/** "web · main": how every section names its checkout. Pure. */
export const checkoutName = (c: Checkout): string => t("projects.checkout.section", { name: c.name, branch: branchOf(c) });

const names = (cs: readonly Checkout[]) => cs.map((c) => c.name).join(", ");

function StartBadge({ c }: { c: Checkout }) {
  return c.start ? (
    <span title={t("projects.checkout.startTip")} className="inline-flex h-4 shrink-0 items-center rounded border border-ac-line2 px-1 pb-px text-[10px] leading-none text-ac-soft">
      {t("projects.checkout.start")}
    </span>
  ) : null;
}

/** In the status bar, beside the start checkout's branch: "+N" when N other checkouts changed; for a session
 *  started in a parent folder (no start checkout) how many repositories it reaches. Nothing without checkouts. */
export function BarCheckouts({ checkouts }: { checkouts: readonly Checkout[] | null | undefined }) {
  if (!checkouts?.length) return null;
  if (!checkouts.some((c) => c.start))
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5" title={t("projects.checkout.reachedTip", { names: names(checkouts) })}>
        <FolderGit2 aria-hidden className="size-3.5 shrink-0" />
        {tp("projects.checkout.reached", checkouts.length)}
      </span>
    );
  const others = checkouts.filter((c) => !c.start && (c.changed ?? 0) > 0);
  if (others.length === 0) return null;
  return (
    <span className="shrink-0 font-ac-mono" title={tp("projects.checkout.others", others.length, { names: names(others) })}>
      +{others.length}
    </span>
  );
}

/** One line per checkout: name · branch · changed / ahead / behind. `onOpen` makes the changed count open that checkout's review. */
export function CheckoutList({ checkouts, onOpen }: { checkouts: readonly Checkout[]; onOpen?: (toplevel: string) => void }) {
  return (
    <ul aria-label={t("projects.checkout.group")} className="space-y-1">
      {checkouts.map((c) => {
        const changed = c.changed ? tp("projects.git.changed", c.changed) : null;
        return (
          <li key={c.toplevel} title={c.toplevel} className="flex min-w-0 items-center gap-1.5 text-xs text-ac-soft">
            <span className="shrink-0 font-medium text-ac-text">{c.name}</span>
            <GitBranch className="size-3.5 shrink-0 text-ac-muted" aria-hidden />
            <span className="min-w-0 truncate">{branchOf(c)}</span>
            <StartBadge c={c} />
            <span className="ml-auto shrink-0 text-ac-muted">
              {!c.read || c.changed == null ? null : !changed ? (
                t("projects.git.clean")
              ) : onOpen ? (
                <button type="button" aria-label={t("projects.checkout.openReview", { name: c.name, changed })} onClick={() => onOpen(c.toplevel)} className="rounded-md text-ac-warn-text underline-offset-2 hover:underline">
                  {changed}
                </button>
              ) : (
                <span className="text-ac-warn-text">{changed}</span>
              )}
              {c.ahead || c.behind ? ` · ↑${c.ahead ?? 0} ↓${c.behind ?? 0}` : ""}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The Changes window of a session with several checkouts: one section per checkout, each with its own pane
 *  (its files, Shelf and Stash, its toolbar acting on it alone). `top` stands over every section. */
export function ChangesCheckouts({ checkouts, pane, onHide, top }: { checkouts: readonly Checkout[]; pane: (c: Checkout) => ReactNode; onHide: () => void; top?: ReactNode }) {
  return (
    <Window title={t("projects.checkout.changesTitle")} aside={tp("projects.checkout.reached", checkouts.length)} onHide={onHide}>
      {top}
      {checkouts.map((c) => (
        <section key={c.toplevel} aria-label={checkoutName(c)} className="border-b border-ac-line last:border-b-0">
          <div className="flex h-8 min-w-0 items-center gap-1.5 px-3.5 pt-2 text-xs" title={c.toplevel}>
            <FolderGit2 aria-hidden className="size-3.5 shrink-0 text-ac-muted" />
            <span className="shrink-0 font-semibold text-ac-text">{c.name}</span>
            <GitBranch aria-hidden className="size-3.5 shrink-0 text-ac-muted" />
            <span className="min-w-0 truncate font-ac-mono text-[11.5px] text-ac-soft">{branchOf(c)}</span>
            <StartBadge c={c} />
          </div>
          {pane(c)}
        </section>
      ))}
    </Window>
  );
}

/** The Review page of a session with several checkouts: a choice of checkout over the one being reviewed.
 *  An open from a checkout's section (`focusRepo`) picks that checkout; otherwise the start one, else the first. */
export function ReviewCheckouts({ checkouts, focusRepo, focusSeq, render }: { checkouts: readonly Checkout[]; focusRepo?: string; /** Each open, so the same checkout opened again is picked again. */ focusSeq?: number; render: (c: Checkout) => ReactNode }) {
  const [picked, setPicked] = useState<string | undefined>(focusRepo);
  useEffect(() => {
    if (focusRepo) setPicked(focusRepo);
  }, [focusRepo, focusSeq]);
  const shown = checkouts.find((c) => c.toplevel === picked) ?? checkouts.find((c) => c.start) ?? checkouts[0];
  if (!shown) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-ac-line bg-ac-panel px-3 py-1.5">
        <Segmented<string>
          label={t("projects.checkout.pick")}
          size="xs"
          dense
          value={shown.toplevel}
          onChange={setPicked}
          options={checkouts.map((c) => ({ value: c.toplevel, label: c.changed ? `${checkoutName(c)} · ${tp("projects.git.changed", c.changed)}` : checkoutName(c) }))}
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{render(shown)}</div>
    </div>
  );
}
