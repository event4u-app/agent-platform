import { brokenLinkParts, isRemote, RUNNING_STATES, type CollisionReading, type EnvironmentRecord, type EnvWarning } from "../contract.js";
import { leftText } from "../format.js";
import { fmtTime, t, useLang, type TKey } from "../i18n/index.js";
import { activeClock, msLeft } from "../lifetime.js";
import { CollisionLines } from "./CollisionLines.js";
import { StateBadge } from "./StateBadge.js";
import { Statements } from "./Statements.js";

export interface EnvironmentCardProps {
  env: EnvironmentRecord;
  now: Date;
  /** Each action is offered only when its handler is given. */
  onOpen?: (url: string) => void;
  onCopy?: (url: string) => void;
  onStart?: (id: string) => void;
  onStop?: (id: string) => void;
  onExtend?: (id: string) => void;
  onRemove?: (id: string) => void;
  /** Set one switch of the environment to a value. */
  onSwitch?: (id: string, name: string, value: string) => void;
  /** Ask for the log lines of the environment, or of one part. */
  onLogs?: (id: string, service?: string) => void;
  /** Log lines to show under the card; the owner of `onLogs` reads and passes them. */
  logs?: { service: string | null; text: string } | null;
  onCloseLogs?: () => void;
  /** An operation of this card is under way: its buttons wait. */
  busy?: boolean;
  /** The detail view: each repository of the source record and every failing check on its own line. */
  detail?: boolean;
  /** Recreate one part whose link is broken (`repair <env> <service>`); offered while it runs, for both ends of a broken link. */
  onRepair?: (id: string, service: string) => void;
  /** What the collision check found for this environment; the owner reads it (`doctor --collisions --json`) and passes it. */
  collisions?: CollisionReading | null;
}

const PART_KEYS: Record<string, TKey> = { main: "env.card.part.main", tree: "env.card.part.tree", flag: "env.card.part.flag" };
const WARNING_KEYS: Record<EnvWarning["clock"], TKey> = {
  lifetime: "env.card.warning.lifetime",
  retention: "env.card.warning.retention",
  share: "env.card.warning.share",
};

/** The values a switch takes when the record names none: read from its state. */
export function switchValuesOf(name: string, state: string, named?: Record<string, string[]> | null): string[] {
  const given = named?.[name];
  if (given?.length) return given.includes(state) ? given : [state, ...given];
  if (state === "on" || state === "off") return ["on", "off"];
  if (state === "built" || state === "watch") return ["built", "watch"];
  if (state === "shared" || state === "own") return ["off", "shared", "own"];
  return [state];
}

function ClockLine({ env, now }: { env: EnvironmentRecord; now: Date }) {
  const active = activeClock(env);
  if (!active) return null;
  const left = msLeft(active.clock.deadline, now);
  const text =
    active.name === "lifetime"
      ? left === null
        ? t("env.card.lifetimeNever")
        : t("env.card.lifetimeLeft", { left: leftText(left) })
      : left === null
        ? t("env.card.retentionNever")
        : t("env.card.retentionLeft", { left: leftText(left) });
  return (
    <p data-testid="env-clock" className="text-sm">
      {text}
    </p>
  );
}

function SharingLine({ env }: { env: EnvironmentRecord }) {
  if (!env.bind.shared) return <p className="text-xs text-muted-foreground">{isRemote(env) ? t("env.card.notSharedThere", { machine: env.machine ?? "" }) : t("env.card.notShared")}</p>;
  const until = env.clocks.share.deadline;
  const who = env.bind.sharedBy;
  const text = until
    ? who
      ? t("env.card.sharedBy", { address: env.bind.address, until: fmtTime(until), who })
      : t("env.card.shared", { address: env.bind.address, until: fmtTime(until) })
    : t("env.card.sharedOpen", { address: env.bind.address });
  return (
    <p data-testid="env-shared" className="text-xs text-primary">
      {text}
    </p>
  );
}

export function EnvironmentCard({ env, now, onOpen, onCopy, onStart, onStop, onExtend, onRemove, onSwitch, onLogs, logs, onCloseLogs, busy, detail = false, onRepair, collisions = null }: EnvironmentCardProps) {
  useLang();
  const running = RUNNING_STATES.includes(env.state);
  const warnings = env.warnings ?? [];
  const parts = env.services?.length
    ? env.services.map((s) => ({ name: s.service, detail: s.health ? `${s.state} · ${s.health}` : s.state }))
    : Object.entries(env.trees).map(([repo, tr]) => ({ name: repo, detail: t(PART_KEYS[tr.source] ?? "env.card.part.main") }));
  const switches = Object.entries(env.switches ?? {});
  const brokenLinks = (env.links ?? []).filter((l) => l.ok === false);
  const repairable = onRepair && running ? brokenLinkParts(env) : [];
  return (
    <section aria-label={t("env.card.label", { id: env.id })} className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3 text-card-foreground">
      <header className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold">{env.project}</h3>
          <p className="truncate text-xs text-muted-foreground">{env.tree}</p>
        </div>
        <StateBadge state={env.state} />
      </header>
      {isRemote(env) && (
        <p data-testid="env-machine" className="text-xs text-muted-foreground">
          {t("env.card.onMachine", { machine: env.machine ?? "" })}
        </p>
      )}
      {env.reason && <p className="text-xs text-destructive">{t("env.card.reason", { reason: env.reason })}</p>}
      <div className="flex items-center gap-2 text-xs">
        <span className="text-muted-foreground">{t("env.card.address")}</span>
        <code className="truncate">{env.url}</code>
        {onOpen && running && !isRemote(env) && (
          <button type="button" className="underline" onClick={() => onOpen(env.url)}>
            {t("env.card.open")}
          </button>
        )}
        {onCopy && (
          <button type="button" className="underline" onClick={() => onCopy(env.url)}>
            {t("env.card.copy")}
          </button>
        )}
      </div>
      <Statements env={env} detail={detail} />
      <ClockLine env={env} now={now} />
      <SharingLine env={env} />
      {warnings.length > 0 && (
        <ul aria-label={t("env.card.warnings")} className="flex flex-col gap-1">
          {warnings.map((w) => (
            <li key={`${w.clock}-${w.deadline}`} data-testid="env-warning" className="flex items-center justify-between rounded bg-primary/10 px-2 py-1 text-xs">
              <span>{t(WARNING_KEYS[w.clock], { left: leftText(msLeft(w.deadline, now) ?? 0) })}</span>
              {onExtend && w.clock === "lifetime" && (
                <button type="button" className="underline" disabled={busy} onClick={() => onExtend(env.id)}>
                  {t("env.card.extend")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <ul aria-label={t("env.card.parts")} className="flex flex-col text-xs">
        {parts.map((p) => (
          <li key={p.name} className="flex justify-between gap-2">
            <span>{p.name}</span>
            <span className="flex items-center gap-2 text-muted-foreground">
              {p.detail}
              {onLogs && env.services?.length ? (
                <button type="button" className="underline" aria-label={t("env.card.logsOf", { part: p.name })} onClick={() => onLogs(env.id, p.name)}>
                  {t("env.card.logs")}
                </button>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {brokenLinks.length > 0 && (
        <div className="flex flex-col gap-1 text-xs">
          <ul aria-label={t("env.card.links.broken")} className="flex flex-col">
            {brokenLinks.map((l) => (
              <li key={`${l.from}>${l.to}`} data-testid="env-link-broken" className="flex justify-between gap-2">
                <span className="text-destructive">{t("env.card.links.line", { from: l.from, to: l.to })}</span>
                {l.detail && <span className="truncate text-muted-foreground">{l.detail}</span>}
              </li>
            ))}
          </ul>
          {repairable.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {repairable.map((part) => (
                <button key={part} type="button" className="rounded border border-border px-2 py-1 text-xs" disabled={busy} onClick={() => onRepair?.(env.id, part)}>
                  {t("env.card.repair", { part })}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <CollisionLines reading={collisions} />
      {switches.length > 0 && (
        <ul aria-label={t("env.card.switches")} className="flex flex-col gap-1 text-xs">
          {switches.map(([name, state]) => (
            <li key={name} className="flex items-center justify-between gap-2">
              <span>{name}</span>
              {onSwitch ? (
                <select
                  aria-label={t("env.card.switch", { name })}
                  className="rounded border border-border bg-background px-1 py-0.5 text-xs"
                  value={state}
                  disabled={busy}
                  onChange={(e) => onSwitch(env.id, name, e.target.value)}
                >
                  {switchValuesOf(name, state, env.switchValues).map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-muted-foreground">{state}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <footer className="flex flex-wrap gap-2">
        {onExtend && running && (
          <button type="button" className="rounded border border-border px-2 py-1 text-xs" disabled={busy} onClick={() => onExtend(env.id)}>
            {t("env.card.extend")}
          </button>
        )}
        {onStop && running && (
          <button type="button" className="rounded border border-border px-2 py-1 text-xs" disabled={busy} onClick={() => onStop(env.id)}>
            {t("env.card.stop")}
          </button>
        )}
        {onStart && !running && (
          <button type="button" className="rounded bg-primary px-2 py-1 text-xs text-primary-foreground" disabled={busy} onClick={() => onStart(env.id)}>
            {t("env.card.start")}
          </button>
        )}
        {onLogs && (
          <button type="button" className="rounded border border-border px-2 py-1 text-xs" onClick={() => onLogs(env.id, undefined)}>
            {t("env.card.logs")}
          </button>
        )}
        {onRemove && env.state !== "parked" && (
          <button type="button" className="rounded border border-border px-2 py-1 text-xs" disabled={busy} onClick={() => onRemove(env.id)}>
            {t("env.card.remove")}
          </button>
        )}
      </footer>
      {logs && (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between text-xs">
            <span>{logs.service ? t("env.card.logsOf", { part: logs.service }) : t("env.card.logs")}</span>
            {onCloseLogs && (
              <button type="button" className="underline" onClick={onCloseLogs}>
                {t("env.card.logsClose")}
              </button>
            )}
          </div>
          {logs.text ? (
            <pre data-testid="env-logs" className="max-h-48 overflow-auto rounded bg-muted p-2 text-[11px] leading-snug">
              {logs.text}
            </pre>
          ) : (
            <p className="text-xs text-muted-foreground">{t("env.card.logsEmpty")}</p>
          )}
        </div>
      )}
    </section>
  );
}
