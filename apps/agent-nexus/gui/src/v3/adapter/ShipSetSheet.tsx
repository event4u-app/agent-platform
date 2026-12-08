/** Ship over several repositories (road-to-projects-that-know-their-repositories 4.3, J11, J12): one sheet with a
 *  tick, a short preview and an editable order per checkout, and one confirmation naming the count. The order shown
 *  is the order run; there is no main-last default. Every change of the ticks or the order reads the plan again, an
 *  edit of the message after a short pause (the hash binds its text), and the confirmation sends exactly the
 *  toplevels, order, message and `expectSet` of the preview shown. A guard that says no keeps the sheet open with
 *  the reason inline.
 *  The session key and the checkouts are taken once, when the sheet opens: switching the project scope, the selected
 *  tab or the project record while it is open changes nothing it acts on (J12). */
import { createElement, useSyncExternalStore } from "react";

import { CliLacksCommand, repoListSeparator, type ShipNext, type ShipPlanJson, type ShipSetAnswerJson, type ShipSetOutcome, type ShipSetResultJson } from "../../ipc.js";
import { t, tp, type TKey } from "../../i18n/index.js";
import { Button } from "../../ui/Button.js";
import type { Checkout } from "../checkouts.js";
import type { DispatchDeps } from "./actions.js";
import { ShipLaterDetails, ShipPushLine, shipTodo } from "./ShipSheet.js";

const DO: Record<ShipNext, TKey> = {
  "commit-push-pr": "ship.do.commit-push-pr",
  "commit-push": "ship.do.commit-push",
  "push-pr": "ship.do.push-pr",
  push: "ship.do.push",
  pr: "ship.do.pr",
  view: "ship.do.view",
  nothing: "ship.set.nothing",
};
const OUTCOME: Record<ShipSetOutcome, TKey> = {
  shipped: "ship.set.outcome.shipped",
  nothing: "ship.set.outcome.nothing",
  refused: "ship.set.outcome.refused",
  failed: "ship.set.outcome.failed",
  "not attempted": "ship.set.outcome.not attempted",
};

/** How long a message edit waits before the plan is read again. */
const MESSAGE_PAUSE_MS = 400;

/** A plan with something left to ship. Pure. */
export const shipsSomething = (p: ShipPlanJson | undefined): boolean => !!p && p.next !== "view" && p.next !== "nothing" && !p.problem;

interface Row {
  toplevel: string;
  name: string;
  branch: string | null;
}

/** What the confirmation sends: the preview the sheet shows, as it was read — the message text included. */
interface Bound {
  toplevels: string[];
  expectSet: string;
  message: string;
}

/** A plan whose push needs the owner: what they acknowledge is shown under its row. Pure. */
const needsOwner = (p: ShipPlanJson | undefined): boolean => !!p && (!!p.effects || p.later.length > 0 || p.floor.verdict !== "run");

interface SetView {
  order: Row[];
  ticked: ReadonlySet<string>;
  plans: ReadonlyMap<string, ShipPlanJson>;
  bound: Bound | null;
  reading: boolean;
  /** The CLI's refusal of the whole set, shown above the plan read again. */
  refusal: string | null;
  message: string;
  acknowledged: boolean;
  /** Why the last confirm did not go out; shown inline while the sheet stays open. */
  blocked: TKey | null;
}

/** The sheet's state, shared by its body and its confirm label. */
class SetStore {
  private listeners = new Set<() => void>();
  private seq = 0;
  private pause: ReturnType<typeof setTimeout> | null = null;
  constructor(
    public view: SetView,
    private readonly read: (toplevels: string[], message: string) => Promise<{ items: { toplevel: string; plan: ShipPlanJson }[]; expectSet: string }>,
  ) {}
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  get = () => this.view;
  private set(patch: Partial<SetView>) {
    this.view = { ...this.view, ...patch };
    for (const l of this.listeners) l();
  }
  /** The ticked toplevels in the order shown. */
  chosen = (v = this.view) => v.order.filter((r) => v.ticked.has(r.toplevel)).map((r) => r.toplevel);
  /** Reads the plan for the ticked set again; only the newest read lands. */
  reread = async (): Promise<void> => {
    if (this.pause) clearTimeout(this.pause);
    this.pause = null;
    const seq = ++this.seq;
    const toplevels = this.chosen();
    const message = this.view.message;
    if (toplevels.length === 0) return this.set({ bound: { toplevels, expectSet: "", message }, reading: false });
    this.set({ bound: null, reading: true });
    try {
      const p = await this.read(toplevels, message);
      if (seq !== this.seq) return;
      const plans = new Map(this.view.plans);
      for (const i of p.items) plans.set(i.toplevel, i.plan);
      this.set({ plans, bound: { toplevels, expectSet: p.expectSet, message }, reading: false });
    } catch (e) {
      if (seq !== this.seq) return;
      this.set({ reading: false, refusal: e instanceof Error ? e.message : String(e) });
    }
  };
  tick = (toplevel: string, on: boolean) => {
    const ticked = new Set(this.view.ticked);
    if (on) ticked.add(toplevel);
    else ticked.delete(toplevel);
    this.set({ ticked, acknowledged: false, blocked: null });
    void this.reread();
  };
  move = (i: number, by: -1 | 1) => {
    const j = i + by;
    if (j < 0 || j >= this.view.order.length) return;
    const order = [...this.view.order];
    [order[i], order[j]] = [order[j]!, order[i]!];
    this.set({ order, acknowledged: false, blocked: null });
    void this.reread();
  };
  /** The hash binds the message's text: an edit drops the bound preview at once and reads it again after a pause. */
  editMessage = (message: string) => {
    ++this.seq;
    if (this.pause) clearTimeout(this.pause);
    this.set({ message, bound: null, reading: true, acknowledged: false, blocked: null });
    this.pause = setTimeout(() => void this.reread(), MESSAGE_PAUSE_MS);
  };
  acknowledge = (acknowledged: boolean) => this.set({ acknowledged, blocked: acknowledged ? null : this.view.blocked });
  /** Why a confirm cannot go out now, or null. Pure over the view. */
  guard = (v = this.view): TKey | null => {
    const b = v.bound;
    if (v.reading || !b) return "ship.set.reading";
    if (b.toplevels.length === 0) return "ship.set.noneTicked";
    const shown = b.toplevels.map((tl) => v.plans.get(tl));
    if (shown.some((p) => p && shipTodo(p.stages.commit)) && !b.message.trim()) return "ship.messageNeeded";
    if (shown.some((p) => !!p?.effects) && !v.acknowledged) return "ship.later.ackNeeded";
    return null;
  };
  /** The dialog's check: false keeps it open with the reason inline; ticks, order and message stay as they are. */
  check = (): boolean => {
    const why = this.guard();
    this.set({ blocked: why });
    return why === null;
  };
}

const useView = (s: SetStore) => useSyncExternalStore(s.subscribe, s.get);

function SetConfirmLabel({ store }: { store: SetStore }) {
  const v = useView(store);
  return <>{tp("ship.set.confirm", store.chosen(v).length)}</>;
}

function rowPreview(p: ShipPlanJson | undefined): string {
  if (!p) return t("ship.set.readingNow");
  if (p.problem) return t("ship.set.problem", { reason: `${p.problem.message} — ${p.problem.fix}` });
  if (!shipsSomething(p)) return t("ship.set.nothing");
  const parts = [t(DO[p.next])];
  if (shipTodo(p.stages.commit)) parts.push(tp("ship.set.files", p.files.length));
  if (p.effects) parts.push(t("ship.set.owner"));
  return parts.join(" · ");
}

/** What the owner acknowledges for one row: where the push goes, the PR's base, and each item that changes later. */
function OwnerDetails({ name, plan: p }: { name: string; plan: ShipPlanJson }) {
  return (
    <div className="mt-1 flex flex-col gap-1.5 rounded-md border border-ac-line2 bg-ac-panel px-2.5 py-2 text-xs">
      <p className="font-medium text-ac-warn-text">{t("ship.set.ownerDetails", { name })}</p>
      <ShipPushLine plan={p} />
      {!p.existing && shipTodo(p.stages.pr) && <p>{t("ship.pr", { repo: p.repo ?? "", base: p.base ?? "" })}</p>}
      <ShipLaterDetails plan={p} />
    </div>
  );
}

function ShipSetSheet({ store, leftOut }: { store: SetStore; leftOut: readonly string[] }) {
  const v = useView(store);
  const chosen = store.chosen(v);
  const plans = chosen.map((tl) => v.plans.get(tl));
  const commit = plans.some((p) => p && shipTodo(p.stages.commit));
  const effects = plans.some((p) => !!p?.effects);
  return (
    <div className="flex flex-col gap-3 text-[13px] text-ac-soft">
      {v.refusal && (
        <p role="alert" className="text-ac-alert-text">
          {t("ship.set.refusedSet", { reason: v.refusal })}
        </p>
      )}
      <p className="[text-wrap:pretty]">{t("ship.set.intro")}</p>
      {leftOut.map((name) => (
        <p key={name} className="text-xs text-ac-warn-text">
          {t("ship.set.leftOut", { name, sep: repoListSeparator() })}
        </p>
      ))}
      <ol className="flex flex-col gap-1.5">
        {v.order.map((r, i) => {
          const p = v.plans.get(r.toplevel);
          return (
            <li key={r.toplevel} className="flex items-start gap-2 rounded-md border border-ac-line bg-ac-bg px-2.5 py-2">
              <input type="checkbox" className="mt-0.5" aria-label={t("ship.set.tick", { name: r.name })} checked={v.ticked.has(r.toplevel)} onChange={(e) => store.tick(r.toplevel, e.target.checked)} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-ac-text">{t("ship.set.row", { name: r.name, branch: r.branch ?? t("ship.set.noBranch") })}</span>
                <span className={`text-xs ${p?.effects ? "text-ac-warn-text" : "text-ac-muted"}`}>{rowPreview(p)}</span>
                {p && v.ticked.has(r.toplevel) && needsOwner(p) && <OwnerDetails name={r.name} plan={p} />}
              </span>
              <span className="flex gap-1">
                <Button size="sm" variant="ghost" aria-label={t("ship.set.up", { name: r.name })} disabled={i === 0} onClick={() => store.move(i, -1)}>
                  ↑
                </Button>
                <Button size="sm" variant="ghost" aria-label={t("ship.set.down", { name: r.name })} disabled={i === v.order.length - 1} onClick={() => store.move(i, 1)}>
                  ↓
                </Button>
              </span>
            </li>
          );
        })}
      </ol>
      {commit && (
        <label className="flex flex-col gap-1">
          <span className="text-xs text-ac-muted">{t("ship.message")}</span>
          <textarea
            aria-label={t("ship.message")}
            className="min-h-[56px] w-full rounded-md border border-ac-line2 bg-ac-panel px-2 py-1.5 text-[13px] text-ac-text outline-none"
            value={v.message}
            onChange={(e) => store.editMessage(e.target.value)}
          />
        </label>
      )}
      {commit && !v.message.trim() && <p className="text-xs text-ac-warn-text">{t("ship.messageNeeded")}</p>}
      {effects && (
        <label className="flex items-center gap-2">
          <input type="checkbox" aria-label={t("ship.later.ack")} checked={v.acknowledged} onChange={(e) => store.acknowledge(e.target.checked)} />
          <span>{t("ship.later.ack")}</span>
        </label>
      )}
      {v.reading && <p role="status" className="text-xs text-ac-muted">{t("ship.set.readingNow")}</p>}
      {v.blocked && (
        <p role="alert" className="text-ac-alert-text">
          {t(v.blocked)}
        </p>
      )}
    </div>
  );
}

/** Per repository what happened (AC4): shipped with its PR, nothing to do, refused or failed with the reason, not attempted. */
function ShipSetResults({ results, open }: { results: readonly ShipSetResultJson[]; open: (url: string) => void }) {
  return (
    <ol className="flex flex-col gap-1.5 text-[13px] text-ac-soft">
      {results.map((r) => {
        const reason = r.error?.trim() || t("ship.set.noReason");
        return (
          <li key={r.toplevel} className="flex flex-col gap-0.5 rounded-md border border-ac-line bg-ac-bg px-2.5 py-2">
            <span>
              <span className="text-ac-text">{r.name}</span> — <span className={r.outcome === "refused" || r.outcome === "failed" ? "text-ac-alert-text" : ""}>{t(OUTCOME[r.outcome] ?? "ship.set.outcome.failed", { reason })}</span>
            </span>
            {r.url && /^https:\/\//.test(r.url) && (
              <button type="button" className="self-start font-ac-mono text-xs text-ac-accent underline" onClick={() => open(r.url!)}>
                {r.url}
              </button>
            )}
            {!r.url && r.commit && <span className="font-ac-mono text-xs text-ac-muted">{r.commit}</span>}
            {r.outcome === "refused" && r.plan && <span className="text-xs text-ac-muted">{t("ship.set.hookAgain")}</span>}
          </li>
        );
      })}
    </ol>
  );
}

/** What a reopened sheet keeps from the one before: the order, the ticks, the message, and why it reopened. */
interface Again {
  order: Row[];
  ticked: ReadonlySet<string>;
  message: string;
  refusal: string | null;
}

/** Opens the set sheet for `key` over `checkouts`, taken now and never read again while it is open (J12). */
export async function shipSetSession(key: string, checkouts: readonly Checkout[], deps: DispatchDeps, openLink: (url: string) => void, again?: Again): Promise<void> {
  const { shipSetPlan, shipSet } = deps.ipc;
  if (!shipSetPlan || !shipSet) return;
  // A toplevel holding the list separator cannot be passed in `--repos`: it is left out, named, and never sent.
  const sep = repoListSeparator();
  const leftOut = checkouts.filter((c) => c.toplevel.includes(sep)).map((c) => c.name);
  const order: Row[] = (again?.order ?? checkouts.map((c) => ({ toplevel: c.toplevel, name: c.name, branch: c.branch }))).filter((r) => !r.toplevel.includes(sep));
  if (order.length === 0) return deps.toast({ tone: "alert", text: t("ship.set.leftOut", { name: leftOut.join(", "), sep }) });
  const message = again?.message ?? deps.titleOf?.(key) ?? deps.rows().get(key)?.summary ?? "";
  const read = (toplevels: string[], m: string) => shipSetPlan(key, toplevels, { message: m });
  let ticked: ReadonlySet<string>;
  let plans = new Map<string, ShipPlanJson>();
  try {
    // One read over every checkout gives each row its preview and the default ticks: what has something to ship.
    const all = await read(
      order.map((r) => r.toplevel),
      message,
    );
    for (const i of all.items) plans.set(i.toplevel, i.plan);
    ticked = again?.ticked ?? new Set(order.filter((r) => shipsSomething(plans.get(r.toplevel))).map((r) => r.toplevel));
  } catch (e) {
    // A CLI without `ship` (older-cli.ts): say so; no sheet opens.
    if (e instanceof CliLacksCommand) return deps.toast({ tone: "info", text: t("ship.lacking") });
    return deps.toast({ tone: "alert", text: t("ship.failed", { reason: e instanceof Error ? e.message : String(e) }) });
  }
  if (!again && ticked.size === 0) return deps.toast({ tone: "info", text: t("ship.nothing") });
  const store = new SetStore({ order, ticked, plans, bound: null, reading: false, refusal: again?.refusal ?? null, message, acknowledged: false, blocked: null }, read);
  await store.reread();
  deps.open({
    kind: "confirm",
    title: t("ship.set.title"),
    body: createElement(ShipSetSheet, { store, leftOut }),
    confirm: createElement(SetConfirmLabel, { store }),
    check: store.check,
    onConfirm: () => {
      // The dialog ran the check before closing; a direct call runs it too and sends nothing when it says no.
      if (store.guard() !== null) return void store.check();
      const v = store.view;
      const b = v.bound!;
      const next: Omit<Again, "refusal"> = { order: v.order, ticked: v.ticked, message: v.message };
      // Exactly the preview shown: its toplevels in its order, its hash, and the message text it was read with.
      void shipSet(key, b.toplevels, b.expectSet, { message: b.message }).then(
        (answer: ShipSetAnswerJson) => {
          deps.refresh();
          if (answer.ok && answer.results.length === 0) return deps.toast({ tone: "ok", text: t("ship.doneNothing") });
          // Refused as a whole (the plans changed, a plan has a problem, a push needs the owner): nothing was
          // attempted, so the preview reopens with the CLI's reason and is read again.
          if (!answer.ok && answer.results.every((r) => r.outcome === "not attempted"))
            return void shipSetSession(key, checkouts, deps, openLink, { ...next, refusal: answer.error?.trim() || answer.code || t("ship.set.noReason") });
          const look = answer.results.some((r) => r.outcome === "refused" && r.plan);
          deps.open({
            kind: "confirm",
            title: t("ship.set.result.title"),
            body: createElement(ShipSetResults, { results: answer.results, open: openLink }),
            confirm: look ? t("ship.set.again") : t("ship.set.close"),
            onConfirm: () => {
              if (look) void shipSetSession(key, checkouts, deps, openLink, { ...next, refusal: null });
            },
          });
        },
        (e: unknown) => {
          deps.refresh();
          deps.toast({ tone: "alert", text: t("ship.failed", { reason: e instanceof Error ? e.message : String(e) }) });
        },
      );
    },
  });
}
