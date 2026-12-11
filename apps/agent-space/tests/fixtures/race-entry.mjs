// Preloaded into the CLI by tests/projects.test.ts (review finding 1): plays a
// second writer of the same new entry. Right before an entry's temp file is
// published under <vault>/items/<id>.md, a file "theirs" appears at that name.
import * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";

const require = createRequire(import.meta.url);
const cjs = require("node:fs");
const isTemp = (p) => typeof p === "string" && /[\\/]items[\\/]\.[^\\/]+\.md\.[^\\/]+\.tmp$/.test(p);
const isEntry = (p) => typeof p === "string" && /[\\/]items[\\/][a-z0-9][a-z0-9-]*\.md$/.test(p);

for (const name of ["renameSync", "linkSync"]) {
  const real = cjs[name];
  cjs[name] = function (from, to, ...rest) {
    if (isTemp(from) && isEntry(to) && !fs.existsSync(to)) fs.writeFileSync(to, "theirs\n");
    return real.call(this, from, to, ...rest);
  };
}

syncBuiltinESMExports();
