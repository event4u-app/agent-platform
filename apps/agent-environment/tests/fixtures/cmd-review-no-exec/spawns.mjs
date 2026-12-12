// Sanity script: must fail under block-exec.mjs.
import { spawnSync } from "node:child_process";

spawnSync(process.execPath, ["-e", "0"]);
console.log("spawned");
