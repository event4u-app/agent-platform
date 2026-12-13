import { envKey, isRemote, type EnvironmentRecord } from "../contract.js";
import { leftText } from "../format.js";
import { fmtTime, t, tp, useLang } from "../i18n/index.js";
import { activeClock, msLeft } from "../lifetime.js";
import { StateBadge } from "./StateBadge.js";

export interface OverviewProps {
  environments: EnvironmentRecord[];
  now: Date;
  /** The selected environment's key (`envKey`: the id, or machine/id on another machine). */
  selected?: string | null;
  onSelect?: (key: string) => void;
}

function leftCell(env: EnvironmentRecord, now: Date): string {
  const active = activeClock(env);
  if (!active) return "";
  const left = msLeft(active.clock.deadline, now);
  if (left === null) return t("env.overview.noLimit");
  return active.name === "lifetime" ? leftText(left) : t("env.overview.removedIn", { left: leftText(left) });
}

function sharingCell(env: EnvironmentRecord): string {
  if (!env.bind.shared) return t("env.overview.local");
  const until = env.clocks.share.deadline;
  const by = env.bind.sharedBy;
  if (until && by) return t("env.overview.sharedUntilBy", { until: fmtTime(until), who: by });
  return until ? t("env.overview.sharedUntil", { until: fmtTime(until) }) : t("env.overview.shared");
}

/** Every environment of the machine: state, time left, weight, sharing. */
export function Overview({ environments, now, selected, onSelect }: OverviewProps) {
  useLang();
  // This machine's first, then each other machine's, by id.
  const rows = [...environments].sort((a, b) => Number(isRemote(a)) - Number(isRemote(b)) || (a.machine ?? "").localeCompare(b.machine ?? "") || a.id.localeCompare(b.id));
  // A machine column only when something runs elsewhere: a laptop-only window stays as it was.
  const machines = rows.some(isRemote);
  const weight = rows.reduce((n, e) => n + (e.weight?.memoryMiB ?? 0), 0);
  return (
    <section aria-label={t("env.overview.title")} className="flex flex-col gap-2">
      <header className="flex items-baseline justify-between">
        <h2 className="text-base font-semibold">{t("env.overview.title")}</h2>
        <span className="text-xs text-muted-foreground">
          {tp("env.overview.count", rows.length)}
          {weight > 0 && ` · ${t("env.overview.weight", { mib: weight })}`}
        </span>
      </header>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("env.overview.empty")}</p>
      ) : (
        <table className="w-full text-left text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-1 font-normal">{t("env.overview.col.environment")}</th>
              {machines && <th className="py-1 font-normal">{t("env.overview.col.machine")}</th>}
              <th className="py-1 font-normal">{t("env.overview.col.state")}</th>
              <th className="py-1 font-normal">{t("env.overview.col.left")}</th>
              <th className="py-1 font-normal">{t("env.overview.col.weight")}</th>
              <th className="py-1 font-normal">{t("env.overview.col.sharing")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => (
              <tr key={envKey(e)} data-testid="env-row" aria-selected={selected === envKey(e)} className={selected === envKey(e) ? "bg-accent" : undefined}>
                <td className="py-1">
                  {onSelect ? (
                    <button type="button" aria-pressed={selected === envKey(e)} className="text-left underline-offset-2 hover:underline" onClick={() => onSelect(envKey(e))}>
                      {e.id}
                    </button>
                  ) : (
                    e.id
                  )}
                </td>
                {machines && <td className="py-1">{isRemote(e) ? e.machine : t("env.machine.here")}</td>}
                <td className="py-1">
                  <StateBadge state={e.state} />
                </td>
                <td className="py-1">{leftCell(e, now)}</td>
                <td className="py-1">{e.weight ? t("env.overview.weight", { mib: e.weight.memoryMiB }) : t("env.overview.weightUnknown")}</td>
                <td className="py-1">{sharingCell(e)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
