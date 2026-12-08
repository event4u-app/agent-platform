/** German copy — `changes` namespace (see en/changes.ts). */
import type { changes as en } from "../en/changes.js";

export const changes: { [K in keyof typeof en]: string } = {
  "changes.rollback.confirm": "Zurückrollen bestätigen",
  "changes.rollback.git_one": "{count} Datei auf HEAD zurückrollen? Ihre Änderungen gehen verloren; Zurücklegen behält vorher eine Kopie.",
  "changes.rollback.git_other": "{count} Dateien auf HEAD zurückrollen? Ihre Änderungen gehen verloren; Zurücklegen behält vorher eine Kopie.",
  "changes.rollback.local_one": "{count} Datei aus dem letzten Snapshot wiederherstellen? Ihr jetziger Inhalt geht verloren.",
  "changes.rollback.local_other": "{count} Dateien aus dem letzten Snapshot wiederherstellen? Ihr jetziger Inhalt geht verloren.",
  "changes.rollback.do": "Zurückrollen",
  "changes.rollback.restore": "Wiederherstellen",
};
