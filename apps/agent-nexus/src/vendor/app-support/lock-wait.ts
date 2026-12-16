// Generated from packages/app-support by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * Windows refuses a create-exclusive open (`wx`, O_CREAT|O_EXCL, or the mkdir of a lock folder) of a lock another
 * process is deleting with EPERM or EACCES, or EBUSY while the deleter still has it open, not with EEXIST: the name
 * stays taken until the last handle closes. Such a lock is being released, so a lock loop waits and tries again
 * within its deadline, as for a held one. Elsewhere these codes are real errors and are thrown.
 */
export function beingReleased(e: unknown, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32" || typeof e !== "object" || e === null) return false;
  const code = (e as NodeJS.ErrnoException).code;
  return code === "EPERM" || code === "EACCES" || code === "EBUSY";
}
