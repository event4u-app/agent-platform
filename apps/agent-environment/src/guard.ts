// The secret guard (D9): every text a store holds passes guardCheck before the
// first byte is written; a missing or throwing guard refuses. The rendered env
// files are the one store that may hold a secret and never pass through here.
import { EnvError, EXIT } from "./errors.js";
import { describeRefusal, type GuardRefusal, guardWrite, requireGuard, type WriteGuard } from "./vendor/secret-guard/index.js";

export type GuardInput = WriteGuard | null | undefined;

export const defaultGuard: WriteGuard = guardWrite;

function guardRefusal(r: GuardRefusal): EnvError {
  const lines = r.findings.map((f) => `  ${r.store}: rule ${f.rule} (${f.kind}) at line ${f.line}, column ${f.column}: <masked>`);
  const hint =
    r.reason === "secret-found"
      ? "\nThis store never holds a credential. Name the key in the manifest (env.<service>.secrets) and it reaches the rendered env files only."
      : "\nThe secret guard is missing or failed, so nothing is written.";
  return new EnvError(EXIT.guard, `${describeRefusal(r)}${lines.length ? `\n${lines.join("\n")}` : ""}${hint}`, {
    store: r.store,
    reason: r.reason,
    findings: r.findings,
  });
}

/**
 * Runs the guard over `text`; refuses (exit 4) on any finding, except findings on a
 * line the person named as a false positive (`project init --false-positive <line>`).
 */
export function guardCheck(store: string, text: string, guard: GuardInput = defaultGuard, falsePositive: readonly number[] = []): void {
  const r = requireGuard(guard)(store, text);
  if (r.ok) return;
  // A refusal that names no finding has no line to name as a false positive: it always refuses.
  if (r.reason === "secret-found" && falsePositive.length && r.findings.length) {
    const named = new Set(falsePositive);
    const left = r.findings.filter((f) => !named.has(f.line));
    if (left.length === 0) return;
    throw guardRefusal({ ...r, findings: left });
  }
  throw guardRefusal(r);
}
