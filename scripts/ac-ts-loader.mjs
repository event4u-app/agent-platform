// Lets plain Node run agent-config's TypeScript sources at the platform root.
//
// agent-config writes its relative imports as `./x.js` (the tsc convention);
// on disk only `./x.ts` exists. Node's built-in type stripping runs the `.ts`
// file but does not map the extension, so this resolve hook does that one
// rewrite — and only for importers under apps/agent-config/src/, and only when
// the sibling `.ts` exists. Everything else resolves untouched.
import * as fs from "node:fs";
import { registerHooks } from "node:module";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const AC_SRC = path.join(REPO_ROOT, "apps", "agent-config", "src");

function canonical(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

const fold = process.platform === "win32" ? (s) => s.toLowerCase() : (s) => s;
const ROOTS = [...new Set([path.resolve(AC_SRC), canonical(AC_SRC)])].map((r) => fold(r + path.sep));

function underAcSrc(file) {
  const candidates = [path.resolve(file), canonical(file)].map(fold);
  return candidates.some((c) => ROOTS.some((r) => c.startsWith(r)));
}

/** The `.ts` sibling a `./x.js` import from `parentURL` means, or null to leave it alone. */
export function rewriteSpecifier(specifier, parentURL) {
  if (!specifier.endsWith(".js")) return null;
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return null;
  if (!parentURL || !parentURL.startsWith("file:")) return null;
  const parent = fileURLToPath(parentURL);
  if (!underAcSrc(parent)) return null;
  const ts = path.resolve(path.dirname(parent), `${specifier.slice(0, -3)}.ts`);
  if (!fs.existsSync(ts)) return null;
  return pathToFileURL(ts).href;
}

let registered = false;

/** Registers the hook once per process; later calls are no-ops. */
export function registerAcLoader() {
  if (registered) return;
  registered = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const rewritten = rewriteSpecifier(specifier, context.parentURL);
      return nextResolve(rewritten ?? specifier, context);
    },
  });
}
