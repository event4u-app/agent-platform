import type { CheckResult, EnvironmentRecord, RepositorySource } from "../contract.js";
import { fmtTime, t, tp, useLang, type TKey } from "../i18n/index.js";

export interface StatementsProps {
  env: Pick<EnvironmentRecord, "sources" | "reachable" | "verified">;
  /** The detail view: every repository on its own line and every failing check, each with its time. */
  detail?: boolean;
}

const ORIGIN_KEYS: Record<RepositorySource["origin"], TKey> = { main: "env.card.part.main", tree: "env.card.part.tree", flag: "env.card.part.flag" };

/** A commit as a person compares it: its first seven characters. */
export const shortHead = (head: string): string => head.slice(0, 7);

/** One repository of the source record in a line: where its tree came from, its commit and uncommitted work. */
export function repositoryText(r: RepositorySource): string {
  const origin = t(ORIGIN_KEYS[r.origin] ?? "env.card.part.main");
  const base = r.head ? t("env.statements.repo", { repository: r.repository, origin, head: shortHead(r.head) }) : t("env.statements.repoNoHead", { repository: r.repository, origin });
  return r.dirty ? t("env.statements.withDirty", { text: base }) : base;
}

/** The checks that failed, the required ones first. */
export function failingChecks(checks: readonly CheckResult[]): CheckResult[] {
  return checks.filter((c) => !c.ok).sort((a, b) => Number(b.required) - Number(a.required));
}

function checkText(c: CheckResult): string {
  const answer = c.status === null ? t("env.statements.noAnswer") : t("env.statements.status", { status: c.status });
  const line = t("env.statements.check", { path: c.path, answer, detail: c.detail });
  return c.required ? line : t("env.statements.optional", { text: line });
}

function verifiedText(env: StatementsProps["env"]): string | null {
  const v = env.verified;
  if (v === undefined) return null;
  if (v === null) return t("env.statements.notChecked");
  if (v.ok) return t("env.statements.yes");
  const failing = failingChecks(v.checks);
  const first = failing[0];
  if (!first) return t("env.statements.noBecause", { detail: v.detail });
  const text = t("env.statements.failedCheck", { path: first.path, detail: first.detail });
  return failing.length > 1 ? `${text} ${tp("env.statements.more", failing.length - 1)}` : text;
}

/**
 * The three statements of a record (road-to-an-environment-that-says-what-it-runs 2.2): the sources are the ones asked
 * for, the gateway answers, the project's own checks passed. A record of contract 1 carries none of them and shows
 * nothing; `verified: null` is a manifest without checks and reads "not checked".
 */
export function Statements({ env, detail = false }: StatementsProps) {
  useLang();
  const repos = env.sources?.repositories ?? null;
  const reachable = env.reachable ?? null;
  const verified = verifiedText(env);
  if (!repos && !reachable && verified === null) return null;
  const failing = detail && env.verified && !env.verified.ok ? failingChecks(env.verified.checks) : [];
  return (
    <dl aria-label={t("env.statements.label")} data-testid="env-statements" className="flex flex-col gap-0.5 text-xs">
      {repos && (
        <div data-testid="env-sources" className="flex gap-2">
          <dt className="shrink-0 text-muted-foreground">{t("env.statements.sources")}</dt>
          <dd className="min-w-0">
            {repos.length === 0 ? (
              t("env.statements.noRepositories")
            ) : detail ? (
              <ul className="flex flex-col">
                {repos.map((r) => (
                  <li key={r.repository} data-testid="env-source">
                    <span className={r.dirty ? "text-primary" : undefined}>{repositoryText(r)}</span>
                    {r.role === "dependency" && <span className="text-muted-foreground">{` · ${t("env.statements.dependency")}`}</span>}
                    <code className="block truncate text-[11px] text-muted-foreground">{r.path}</code>
                  </li>
                ))}
              </ul>
            ) : (
              <span className="break-words">{repos.map(repositoryText).join(" · ")}</span>
            )}
          </dd>
        </div>
      )}
      {reachable && (
        <div data-testid="env-reachable" className="flex gap-2">
          <dt className="shrink-0 text-muted-foreground">{t("env.statements.reachable")}</dt>
          <dd className={reachable.ok ? undefined : "text-destructive"}>
            {reachable.ok ? t("env.statements.yes") : t("env.statements.noBecause", { detail: reachable.detail })}
            {detail && <span className="text-muted-foreground">{` · ${t("env.statements.at", { time: fmtTime(reachable.at) })}`}</span>}
          </dd>
        </div>
      )}
      {verified !== null && (
        <div data-testid="env-verified" className="flex gap-2">
          <dt className="shrink-0 text-muted-foreground">{t("env.statements.verified")}</dt>
          <dd className={env.verified && !env.verified.ok ? "min-w-0 text-destructive" : "min-w-0"}>
            {verified}
            {detail && env.verified && <span className="text-muted-foreground">{` · ${t("env.statements.at", { time: fmtTime(env.verified.at) })}`}</span>}
          </dd>
        </div>
      )}
      {failing.length > 0 && (
        <ul aria-label={t("env.statements.failedChecks")} className="ml-2 flex flex-col gap-0.5">
          {failing.map((c) => (
            <li key={c.path} data-testid="env-failed-check" className="rounded bg-destructive/10 px-2 py-0.5 text-destructive">
              {checkText(c)}
            </li>
          ))}
        </ul>
      )}
    </dl>
  );
}
