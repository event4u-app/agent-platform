// Preloaded into the CLI by tests/hand.test.ts (finding 4): plays the other
// process in the copy's write window. Acts only on the temp file of a hand copy
// (agents/tmp/.space-….tmp) inside the test's own repository.
//   SPACE_RACE=dest  a file appears at the copy's name right before it is published
//   SPACE_RACE=receipt  writing a receipt into <home>/handoffs/ fails (EACCES)
//   SPACE_RACE=swap  agents/tmp/ is replaced by a symlink to SPACE_RACE_OUTSIDE
//                    right before the temp file is created
import * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as path from "node:path";

const require = createRequire(import.meta.url);
const cjs = require("node:fs");
const mode = process.env.SPACE_RACE;
const isTemp = (p) => typeof p === "string" && /[\\/]agents[\\/]tmp[\\/]\.space-[^\\/]+\.tmp$/.test(p);
const isCopy = (p) => typeof p === "string" && /[\\/]agents[\\/]tmp[\\/]space-[^\\/]+\.md$/.test(p);

if (mode === "dest") {
  for (const name of ["renameSync", "linkSync"]) {
    const real = cjs[name];
    cjs[name] = function (from, to, ...rest) {
      if (isTemp(from) && isCopy(to) && !fs.existsSync(to)) fs.writeFileSync(to, "theirs\n");
      return real.call(this, from, to, ...rest);
    };
  }
}

if (mode === "receipt") {
  const real = cjs.writeFileSync;
  cjs.writeFileSync = function (file, ...rest) {
    if (typeof file === "string" && /[\\/]handoffs[\\/]\.h-[0-9a-f]{12}\.json\.[^\\/]+\.tmp$/.test(file)) {
      throw Object.assign(new Error(`EACCES: permission denied, open '${file}'`), { code: "EACCES" });
    }
    return real.call(this, file, ...rest);
  };
}

if (mode === "swap") {
  const real = cjs.writeFileSync;
  let done = false;
  cjs.writeFileSync = function (file, ...rest) {
    if (!done && isTemp(file)) {
      done = true;
      const dir = path.dirname(file);
      fs.renameSync(dir, `${dir}-moved`);
      fs.symlinkSync(process.env.SPACE_RACE_OUTSIDE, dir, "dir");
    }
    return real.call(this, file, ...rest);
  };
}

syncBuiltinESMExports();
