/**
 * The matcher src-tauri/src/cli.rs applies to src-tauri/cli-allowlist.json, for
 * the tests that check the GUI's calls against it. Both answer the shared cases
 * in src-tauri/cli-allowlist.cases.json alike. A shape's `check` looks at the
 * file system and runs in Rust only (cli.rs tests).
 */

import allowlistJson from "../src-tauri/cli-allowlist.json?raw";

export type Token = string | { v: string } | { one: string[] } | { opt: Token[] } | { rest: string; min: number; max: number };

export interface Shape {
  id: string;
  cmd?: string;
  windows: string[];
  spawn?: boolean;
  cwd?: boolean;
  check?: "provider-binary";
  args: Token[];
}

export const allowlist = JSON.parse(allowlistJson) as { classes: Record<string, string>; commands: Shape[] };

const classes = Object.fromEntries(Object.entries(allowlist.classes).map(([k, src]) => [k, new RegExp(`^(?:${src})$`)]));

function match(tokens: readonly Token[], args: readonly string[]): boolean {
  if (tokens.length === 0) return args.length === 0;
  const [t, ...rest] = tokens as [Token, ...Token[]];
  if (typeof t === "string") return args[0] === t && match(rest, args.slice(1));
  if ("v" in t) return args.length > 0 && classes[t.v]!.test(args[0]!) && match(rest, args.slice(1));
  if ("one" in t) return args.length > 0 && t.one.includes(args[0]!) && match(rest, args.slice(1));
  if ("opt" in t) return match([...t.opt, ...rest], args) || match(rest, args);
  for (let n = Math.min(t.max, args.length); n >= t.min; n--) if (args.slice(0, n).every((a) => classes[t.rest]!.test(a)) && match(rest, args.slice(n))) return true;
  return false;
}

/** The shape `window` may run `program args` under (cli.rs `Allowlist::find`), or undefined. */
export function shapeFor(c: { window: string; program?: string; args: readonly string[]; spawn?: boolean }): Shape | undefined {
  return allowlist.commands.find(
    (s) => (s.cmd ?? "agent-switch") === (c.program ?? "agent-switch") && !!s.spawn === !!c.spawn && s.windows.includes(c.window) && match(s.args, c.args),
  );
}
