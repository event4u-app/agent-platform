// project, project init, setup and setup --undo: the environment repository of a project
// (environment-repository roadmap 1.2, 2.1–2.3). They read the project section; only setup
// starts a process, and only Git.
import * as path from "node:path";

import type { Args } from "../args.js";
import { usage } from "../errors.js";
import { projectText, readProject } from "../project.js";
import { projectInit, projectInitText } from "../project-init.js";
import { pinRepository, pinResultText, unpinRepository, unpinText } from "../root-pin.js";
import { setup, setupText, undoSetup, undoText } from "../setup.js";
import type { Ctx } from "./context.js";

/** `--repo [<name>=]<dir>` (repeatable): a drive letter is a path, not a name. */
export function repoArgs(a: Args, cwd: string): { role?: string; dir: string }[] {
  return (a.many.get("repo") ?? []).map((v) => {
    const eq = v.indexOf("=");
    if (eq > 0 && !/^[A-Za-z]:[\\/]/.test(v)) return { role: v.slice(0, eq), dir: path.resolve(cwd, v.slice(eq + 1)) };
    return { dir: path.resolve(cwd, v) };
  });
}

function falsePositives(a: Args): number[] {
  return (a.many.get("false-positive") ?? []).map((v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw usage(`--false-positive ${v}: a line number, 1 or more`);
    return n;
  });
}

/** Options a sub-shape of a command takes; args.ts checked the command's union already. */
function only(a: Args, command: string, allowed: readonly string[]): void {
  const ok = new Set([...allowed, "json", "help"]);
  for (const name of [...a.one.keys(), ...a.many.keys(), ...a.flags]) if (!ok.has(name)) throw usage(`${command} takes no --${name}`);
}

export function projectCommand(c: Ctx): number {
  const sub = c.a.positional[1];
  if (sub === "init") {
    only(c.a, "project init", ["repo", "name", "into", "write", "false-positive", "update", "expect"]);
    const r = projectInit({
      ...(c.a.flags.has("update") ? { update: true } : {}),
      ...(c.a.one.has("expect") ? { expect: c.a.one.get("expect") as string } : {}),
      cwd: c.deps.cwd,
      repos: repoArgs(c.a, c.deps.cwd),
      ...(c.a.one.has("name") ? { name: c.a.one.get("name") as string } : {}),
      ...(c.a.one.has("into") ? { into: path.resolve(c.deps.cwd, c.a.one.get("into") as string) } : {}),
      write: c.a.flags.has("write"),
      guard: c.deps.guard,
      pins: c.env,
      falsePositive: falsePositives(c.a),
    });
    return c.emit({ ...r }, projectInitText(r));
  }
  if (sub === "pin") {
    only(c.a, "project pin", ["dir"]);
    const r = pinRepository({ env: c.env, start: path.resolve(c.deps.cwd, c.a.one.get("dir") ?? "."), guard: c.deps.guard, caller: c.deps.caller });
    return c.emit({ ...r }, pinResultText(r));
  }
  if (sub === "unpin") {
    only(c.a, "project unpin", ["dir"]);
    const r = unpinRepository({ env: c.env, dir: path.resolve(c.deps.cwd, c.a.one.get("dir") ?? "."), caller: c.deps.caller });
    return c.emit({ ...r }, unpinText(r));
  }
  if (sub !== undefined) throw usage(`usage: agent-environment project takes no ${JSON.stringify(sub)}; project init proposes a project section, project pin and project unpin pin the repository's folder`);
  only(c.a, "project", ["dir"]);
  const v = readProject(path.resolve(c.deps.cwd, c.a.one.get("dir") ?? "."), c.env);
  return c.emit({ ...v }, projectText(v));
}

export function setupCommand(c: Ctx): number {
  const start = path.resolve(c.deps.cwd, c.a.one.get("dir") ?? ".");
  const guard = c.deps.guard;
  if (c.a.flags.has("undo")) {
    if (c.a.many.has("with")) throw usage("setup --undo takes no --with: it removes what setup cloned, whatever was switched on");
    const r = undoSetup({ env: c.env, start, guard });
    return c.emit({ ...r }, undoText(r));
  }
  const r = setup({ env: c.env, start, with: c.a.many.get("with") ?? [], guard });
  c.emit({ ...r }, setupText(r));
  return r.ok ? 0 : 1;
}
