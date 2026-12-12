// The secret guard as Agent Environment calls it (roadmap D9): every text a
// store holds passes guardCheck before the first byte is written, except the
// rendered env files (stores.ts); a missing or throwing guard refuses.
import { EnvironmentError, EXIT } from "./errors.js";
import { describeRefusal, type GuardRefusal, type RefusedFinding, requireGuard, type WriteGuard } from "./vendor/secret-guard/index.js";

export type GuardInput = WriteGuard | null | undefined;

function guardRefusal(r: GuardRefusal, findings: readonly RefusedFinding[]): EnvironmentError {
  const lines = findings.map((f) => `  ${r.store}: rule ${f.rule} (${f.kind}) at line ${f.line}, column ${f.column}: <masked>`);
  const hint =
    r.reason === "secret-found"
      ? "\nAgent Environment keeps key names, never values: name the key under secrets: and keep its value where it lives (the main checkout's .env)." +
        "\nIf a reported line holds no credential, name it: --false-positive <line> (repeatable)."
      : "\nThe secret guard is missing or failed, so nothing is written.";
  return new EnvironmentError(EXIT.guard, `${describeRefusal(r)}${lines.length ? `\n${lines.join("\n")}` : ""}${hint}`, {
    store: r.store,
    reason: r.reason,
    findings,
  });
}

/** Runs the guard over `text`; refuses (exit 4) unless every finding is on a line the person named. */
export function guardCheck(store: string, text: string, guard: GuardInput, falsePositive: readonly number[] = []): void {
  const r = requireGuard(guard)(store, text);
  if (r.ok) return;
  const named = new Set(falsePositive);
  const left = r.findings.filter((f) => !named.has(f.line));
  if (r.reason === "secret-found" && left.length === 0) return;
  throw guardRefusal(r, r.reason === "secret-found" ? left : r.findings);
}
