import * as fs from "node:fs";

/**
 * lstat of `dir`, making it (0700) when missing. Another process making it at the
 * same moment is not an error; the caller checks what is there afterwards, so a
 * symlink put in its place in that moment is still refused.
 */
export function lstatMade(dir: string): fs.Stats {
  try {
    return fs.lstatSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return fs.lstatSync(dir);
}
