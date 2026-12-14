import type { CollisionReading } from "../contract.js";
import { t, useLang } from "../i18n/index.js";

export interface CollisionLinesProps {
  /** null or still reading: nothing is shown. */
  reading: CollisionReading | null;
}

/**
 * What the collision check found for one environment (road-to-environments-that-leave-the-project-untouched 3.3):
 * the same lines in Agent Environment's window and on Nexus's session card.
 */
export function CollisionLines({ reading }: CollisionLinesProps) {
  useLang();
  if (!reading || reading.kind === "reading") return null;
  const muted = (text: string) => (
    <p data-testid="env-collisions" className="text-xs text-muted-foreground">
      {text}
    </p>
  );
  if (reading.kind === "failed") return muted(t("env.card.collisions.failed"));
  if (reading.check === "off") return muted(t("env.card.collisions.off"));
  if (reading.collisions.length === 0) return muted(t("env.card.collisions.none"));
  const title = t("env.card.collisions.title");
  return (
    <div data-testid="env-collisions" className="rounded bg-destructive/10 px-2 py-1 text-xs">
      <p className="font-medium">{title}</p>
      <ul aria-label={title} className="flex flex-col">
        {reading.collisions.map((c) => (
          <li key={`${c.network}/${c.alias}`}>{t("env.card.collisions.line", { alias: c.alias, network: c.network, projects: c.projects.join(", ") })}</li>
        ))}
      </ul>
      <p className="mt-1">{t("env.card.collisions.hint")}</p>
    </div>
  );
}
