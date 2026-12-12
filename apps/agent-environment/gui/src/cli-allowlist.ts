// The TypeScript reading of src-tauri/cli-allowlist.json, for tests: the same
// matcher src-tauri/src/cli.rs applies before it runs anything.
import allowlist from "../src-tauri/cli-allowlist.json";

type Token = string | { v: string };
interface Shape {
  id: string;
  windows: string[];
  args: Token[];
}

const classes = Object.fromEntries(Object.entries(allowlist.classes as Record<string, string>).map(([k, src]) => [k, new RegExp(`^(?:${src})$`)]));

/** The id of the shape `window` may run `args` under, or null. */
export function allowedShape(window: string, args: readonly string[]): string | null {
  const shape = (allowlist.commands as Shape[]).find(
    (s) =>
      s.windows.includes(window) &&
      s.args.length === args.length &&
      s.args.every((tok, i) => {
        const a = args[i] as string;
        if (typeof tok === "string") return a === tok;
        const re = classes[tok.v];
        if (!re) throw new Error(`unknown class ${tok.v}`);
        return re.test(a);
      }),
  );
  return shape?.id ?? null;
}

export const PROGRAM: string = allowlist.program;
