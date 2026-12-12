// Preload for tests/no-exec.test.ts: any attempt to start a process throws.
import { createRequire, syncBuiltinESMExports } from "node:module";

const require = createRequire(import.meta.url);
const cp = require("node:child_process");
for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
  cp[name] = () => {
    throw new Error(`child_process.${name} is blocked in this test`);
  };
}
syncBuiltinESMExports();
