// Fixtures for the file-service tests (road-to-a-project-tree-that-keeps-its-references 1.1–2.3).
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { Journal } from "../src/files/journal.js";
import { Killed, type OpsDeps } from "../src/files/ops.js";
import { folderTrash } from "../src/files/trash.js";

export const tmp = (p: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)));

export interface World {
  base: string;
  root: string;
  trashDir: string;
  deps: OpsDeps;
  points: string[];
}

/** A root with a few files, a journal and a trash folder of its own (never the real ~/.Trash). */
export function world(opts: { writers?: string[]; killAt?: string; devOf?: (p: string) => number | null } = {}): World {
  const base = tmp("asw-files-");
  const root = path.join(base, "repo");
  fs.mkdirSync(path.join(root, "src", "lib"), { recursive: true });
  fs.writeFileSync(path.join(root, "a.txt"), "alpha\n");
  fs.writeFileSync(path.join(root, "src", "b.ts"), "export const b = 1;\n");
  fs.writeFileSync(path.join(root, "src", "lib", "c.ts"), "export const c = 2;\n");
  fs.mkdirSync(path.join(root, "dest"));
  const trashDir = path.join(base, "trash");
  const points: string[] = [];
  const deps: OpsDeps = {
    journal: new Journal(path.join(base, "journal")),
    trash: folderTrash(trashDir),
    writers: () => opts.writers ?? [],
    ...(opts.devOf ? { devOf: opts.devOf } : {}),
    at: (p) => {
      points.push(p);
      if (opts.killAt !== undefined && p === opts.killAt) throw new Killed(p);
    },
  };
  return { base, root, trashDir, deps, points };
}

/** Every path below `dir` with its type and bytes: equal snapshots, equal trees (empty folders included). */
export function snap(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, rel: string) => {
    let names: string[] = [];
    try {
      names = fs.readdirSync(d).sort();
    } catch {
      return;
    }
    for (const n of names) {
      const p = path.join(d, n);
      const r = rel ? `${rel}/${n}` : n;
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) out.push(`${r} -> ${fs.readlinkSync(p)}`);
      else if (st.isDirectory()) {
        out.push(`${r}/`);
        walk(p, r);
      } else out.push(`${r} = ${fs.readFileSync(p).toString("base64")}`);
    }
  };
  walk(dir, "");
  return out;
}

export function gitRepo(dir: string): (...a: string[]) => string {
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  g("config", "core.autocrlf", "false");
  return g;
}

export function expectRefused(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (e) {
    const got = (e as { code?: string }).code;
    if (got !== code) throw new Error(`expected refusal ${code}, got ${got ?? (e as Error).message}`);
    return;
  }
  throw new Error(`expected refusal ${code}, but it ran`);
}
