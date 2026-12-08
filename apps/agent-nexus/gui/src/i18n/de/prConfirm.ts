import type { prConfirm as en } from "../en/prConfirm.js";

/** German copy — `prConfirm` namespace (see en/prConfirm.ts). */
export const prConfirm: { readonly [K in keyof typeof en]: string } = {
  "prConfirm.push": "Pusht {head} ({branch}, {commits}) nach {remote} als {ref}{upstream}{at} und öffnet danach mit gh einen Pull Request{repo}.",
  "prConfirm.commits_one": "{count} Commit",
  "prConfirm.commits_other": "{count} Commits",
  "prConfirm.upstream": "(setzt dessen Upstream)",
  "prConfirm.at": "unter",
  "prConfirm.in": "in",
  "prConfirm.into": "Ziel-Branch auf {remote}",
  "prConfirm.baseAria": "Basis-Branch",
  "prConfirm.title": "Titel",
  "prConfirm.titleAria": "Titel des Pull Requests",
  "prConfirm.uncommitted_one": "{count} nicht committete Datei bleibt draußen.",
  "prConfirm.uncommitted_other": "{count} nicht committete Dateien bleiben draußen.",
  "prConfirm.reading": "der Plan für {base} wird noch gelesen",
  "prConfirm.readingFix": "warte einen Moment und bestätige dann",
  "prConfirm.pickAnother": "wähle eine andere Basis",
};
