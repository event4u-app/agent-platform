import * as fs from "node:fs";

/**
 * Makes `dir` (owner-only) when missing; refuses a symlink or a non-folder there,
 * so files written into it stay where they are named. Its parent must exist.
 * Two processes may make it at once: the one whose mkdir loses looks again and
 * applies the same checks to what the other one made.
 */
export function makePlainDir(dir: string, symlinkMessage: string): void {
  for (let attempt = 0; ; attempt++) {
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (st?.isSymbolicLink()) throw new Error(symlinkMessage);
    if (st && !st.isDirectory()) throw new Error(`${dir} is not a folder`);
    if (st) return;
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
      return;
    } catch (e) {
      // Bounded: something keeps appearing and vanishing there, which is not a race to wait out.
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 2) throw e;
    }
  }
}
