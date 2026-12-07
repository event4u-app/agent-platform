/** A stored project's refusals in the window's language (road-to-projects-that-know-their-repositories J3, J4). */

import { t, type TKey } from "../i18n/index.js";
import { ProjectCliError } from "../ipc.js";

const CODES: Record<string, TKey> = {
  "missing-main": "projects.error.missing-main",
  "ambiguous-project": "projects.error.ambiguous-project",
  "root-unavailable": "projects.error.root-unavailable",
  "no-member": "projects.error.no-member",
  "not-found": "projects.error.not-found",
  "stale-revision": "projects.error.stale-revision",
};

/** Why a project command refused, from its code (the CLI's own message stays English and is not shown). Pure. */
export function projectErrorText(e: unknown): string {
  if (e instanceof ProjectCliError) {
    const k = CODES[e.code];
    return k ? t(k) : t("projects.error.other", { code: e.code });
  }
  return t("projects.error.failed", { message: e instanceof Error ? e.message.split("\n")[0]! : String(e) });
}
