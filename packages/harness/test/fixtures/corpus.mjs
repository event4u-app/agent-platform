// Reads classifier-corpus.tsv into { line, expect, action, context } cases.
// Shared by the package's classifier test and the root parity test (1.9).
import * as fs from "node:fs";

export const CORPUS = new URL("./classifier-corpus.tsv", import.meta.url);
export const DEFAULT_CONTEXT = { project: "/repo", cwd: "/repo", branch: "feat/x" };

const SHELL_TOOLS = new Set(["Bash"]);

export function loadCorpus(file = CORPUS) {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .map((text, i) => ({ text, line: i + 1 }))
    .filter(({ text }) => text.trim() && !text.startsWith("#"))
    .map(({ text, line }) => {
      const [expect, tool, payload, context] = text.split("\t");
      const input = SHELL_TOOLS.has(tool) ? { command: payload } : JSON.parse(payload);
      const extra = context ? JSON.parse(context) : {};
      const { caller, ...rest } = extra;
      return { line, expect, action: caller ? { tool, input, caller } : { tool, input }, context: { ...DEFAULT_CONTEXT, ...rest } };
    });
}
