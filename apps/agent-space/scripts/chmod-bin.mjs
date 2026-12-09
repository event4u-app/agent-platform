// Marks the built CLI executable on POSIX. A Node script rather than `chmod`,
// which Windows npm script shells do not have; on Windows it does nothing.
// Not published (package.json "files" names dist and the store manifest only).
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") {
  fs.chmodSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "index.js"), 0o755);
}
