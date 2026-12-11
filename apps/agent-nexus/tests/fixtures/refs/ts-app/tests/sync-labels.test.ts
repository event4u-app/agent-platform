import * as path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(".");
const SCRIPT = path.join(ROOT, "src", "scripts", "sync_labels.ts");
const atBase = (base: string) => execFileSync("git", ["show", `${base}:src/scripts/sync_labels.ts`]);
export { SCRIPT, atBase };
