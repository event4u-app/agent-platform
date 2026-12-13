/**
 * The start dialog (road-to-environments-started-from-nexus 2.2): packages/environment-ui's StartDialog, fed by
 * `environment plan --json` for a project or a tree folder and starting through `environment up --json`. The lifetime
 * picker starts from the plan's resolved default (global → project), the switches are the plan's on/off ones as the
 * manifest gives them, the weight is the plan's own (`plan.weight.memoryMiB`, Agent Environment's measured figure; an
 * older product prints none and the dialog shows none). After a start the
 * window reads status again; the new environment then shows where every environment shows.
 */

import { useEffect, useRef, useState } from "react";
import { StartDialog, type ClockSource, type StartMachine, type StartRequest } from "@event4u/environment-ui";

import * as ipc from "../../ipc.js";
import { t } from "../../i18n/index.js";
import { heldStartOf, refusedCapacityOf } from "../../environment-capacity.js";

export interface EnvironmentStartIo {
  plan(place: ipc.EnvironmentPlace): Promise<ipc.EnvironmentAnswer>;
  up(place: ipc.EnvironmentPlace, forValue: string, switches: Record<string, "on" | "off">, machine?: string): Promise<ipc.EnvironmentAnswer>;
  /** The machines a start may go to and the default one (road-to-environments-wherever-they-run 3.1); absent: this machine only. */
  machines?(): Promise<{ machines: StartMachine[]; defaultMachine: string }>;
}

/** The installed machines of `machine list` and `machine.default` of `settings`; on any error: none, this machine. */
export async function startMachines(): Promise<{ machines: StartMachine[]; defaultMachine: string }> {
  const [list, settings] = await Promise.all([ipc.environmentMachines(), ipc.environmentSettings()]);
  const rows = list.ok && Array.isArray(list.value.machines) ? (list.value.machines as { name?: unknown; tier?: unknown; installed?: unknown }[]) : [];
  const machines = rows.filter((m) => typeof m.name === "string").map((m) => ({ name: m.name as string, tier: typeof m.tier === "string" ? m.tier : "rented", ready: !!m.installed }));
  const row = settings.ok && Array.isArray(settings.value.settings) ? (settings.value.settings as { key?: unknown; value?: unknown }[]).find((r) => r?.key === "machine.default") : undefined;
  return { machines, defaultMachine: typeof row?.value === "string" && row.value ? row.value : "local" };
}

export const START_IO: EnvironmentStartIo = { plan: ipc.environmentPlan, up: ipc.environmentUp, machines: startMachines };

export type StartPlan =
  | { ok: true; id?: string; defaultLifetime: { value: string; source: ClockSource }; switches: Record<string, "on" | "off">; weightMiB?: number }
  | { ok: false; message: string };

const SOURCES: readonly ClockSource[] = ["flag", "manifest", "setting", "built-in"];
const BUILT_IN_LIFETIME = { value: "8h", source: "built-in" as ClockSource };

/** What one `plan --json` answer gives the start dialog. Pure. */
export function startPlanOf(answer: ipc.EnvironmentAnswer): StartPlan {
  if (!answer.ok) return { ok: false, message: t("environments.start.planError", { message: answer.message || answer.reason }) };
  const plan = answer.value.plan;
  if (!plan || typeof plan !== "object") return { ok: false, message: t("environments.error.unreadable") };
  const p = plan as { id?: unknown; clocks?: { lifetime?: { value?: unknown; source?: unknown } }; switches?: unknown; weight?: { memoryMiB?: unknown } | null };
  const life = p.clocks?.lifetime;
  const defaultLifetime =
    life && typeof life.value === "string" && SOURCES.includes(life.source as ClockSource) ? { value: life.value, source: life.source as ClockSource } : BUILT_IN_LIFETIME;
  const rows = Array.isArray(p.switches) ? (p.switches as { name?: unknown; kind?: unknown; value?: unknown }[]) : [];
  const switches: Record<string, "on" | "off"> = {};
  for (const s of rows) if (s?.kind === "switch" && typeof s.name === "string" && (s.value === "on" || s.value === "off")) switches[s.name] = s.value;
  const mib = p.weight?.memoryMiB;
  const weight = typeof mib === "number" && Number.isFinite(mib) && mib > 0 ? { weightMiB: mib } : {};
  return { ok: true, ...(typeof p.id === "string" && p.id ? { id: p.id } : {}), defaultLifetime, switches, ...weight };
}

/** Agent Environment's tree-name rule (its src/trees.ts TREE_NAME). */
const TREE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

const pathKey = (p: string) => {
  const n = p.replace(/\\/g, "/").replace(/\/+$/, "");
  // A drive (`C:`) or a network share (`\\server\share`) is a Windows path, compared without case.
  return /^([a-z]:|\/\/[^/])/i.test(n) ? n.toLowerCase() : n;
};

/**
 * Where a tree of `main` starts from. Agent Environment names a tree only from a `.worktrees/<name>` folder, so a tree
 * in another layout (Nexus's older `<main>.worktrees/<name>`, `.claude/worktrees/<name>`) would plan as main: the start
 * runs from the main checkout, where the manifest is found as for main, and names the tree by its folder. Pure.
 */
export function treePlaceOf(main: string, treeDir: string, name?: string): ipc.EnvironmentPlace {
  // A task-folder tree (environment-repository 5.3) is the task's: named by the task, as every member's tree is.
  const folder = name ?? treeDir.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const cleaned = folder.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 100);
  return { dir: main, tree: TREE_NAME.test(cleaned) ? cleaned : "tree" };
}

type Part = { repository: string; dir: string };
function partsOf(answer: ipc.EnvironmentAnswer): Part[] {
  if (!answer.ok) return [];
  const rows = (answer.value.plan as { parts?: unknown } | undefined)?.parts;
  return Array.isArray(rows) ? rows.filter((r): r is Part => typeof r?.repository === "string" && typeof r?.dir === "string") : [];
}

/**
 * The plan for `place`, and the place a start then sends. With `treeDir`, the plan must run a repository in that tree:
 * when the product put none there, the repository it runs from the main checkout (`place.dir`) is asked again with
 * `--tree <repo>=<treeDir>`; with neither, nothing starts.
 */
async function planFor(io: EnvironmentStartIo, place: ipc.EnvironmentPlace, treeDir?: string): Promise<{ plan: StartPlan; place: ipc.EnvironmentPlace }> {
  const first = await io.plan(place);
  if (!treeDir || !first.ok) return { plan: startPlanOf(first), place };
  const parts = partsOf(first);
  if (parts.some((x) => pathKey(x.dir) === pathKey(treeDir))) return { plan: startPlanOf(first), place };
  const main = "dir" in place ? pathKey(place.dir) : null;
  const repo = parts.find((x) => pathKey(x.dir) === main)?.repository;
  if (!repo) return { plan: { ok: false, message: t("environments.start.treeUnresolved", { dir: treeDir }) }, place };
  const next: ipc.EnvironmentPlace = { ...place, treeDir: { repo, dir: treeDir } };
  return { plan: startPlanOf(await io.plan(next)), place: next };
}

/** The switches whose value differs from the plan's: only those go to `up`. Pure. */
function changedSwitches(plan: Record<string, "on" | "off">, picked: Record<string, "on" | "off">): Record<string, "on" | "off"> {
  return Object.fromEntries(Object.entries(picked).filter(([name, value]) => plan[name] !== value));
}

export function StartEnvironmentDialog({
  place,
  treeDir,
  target,
  io = START_IO,
  onClose,
  refresh,
}: {
  place: ipc.EnvironmentPlace;
  /** A tree's folder: the plan must run a repository there (planFor). */
  treeDir?: string;
  /** What starts, as the window names it (a project, a branch); the plan's id wins when it has one. */
  target: string;
  io?: EnvironmentStartIo;
  onClose: () => void;
  /** Read status again after a start (the window's one reading). */
  refresh: () => Promise<void>;
}) {
  const [resolved, setResolved] = useState<{ plan: StartPlan; place: ipc.EnvironmentPlace } | null>(null);
  const plan = resolved?.plan ?? null;
  const [now] = useState(() => new Date());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Why the start would have waited (a person's start never does): shown instead of closing at once. */
  const [held, setHeld] = useState<string | null>(null);
  /** Read synchronously: a second click while a start runs sends nothing. */
  const starting = useRef(false);
  /** Whether this dialog is still open: a start that ends after it closed must not close the next one. */
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const placeKey = JSON.stringify(place);
  const [where, setWhere] = useState<{ machines: StartMachine[]; defaultMachine: string }>({ machines: [], defaultMachine: "local" });
  useEffect(() => {
    if (!io.machines) return;
    let live = true;
    io.machines().then(
      (m) => live && setWhere(m),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [io]);

  useEffect(() => {
    let live = true;
    void planFor(io, JSON.parse(placeKey) as ipc.EnvironmentPlace, treeDir).then((r) => live && setResolved(r));
    return () => {
      live = false;
    };
  }, [io, placeKey, treeDir]);

  if (held)
    return (
      <div className="flex flex-col gap-3 py-2">
        <p role="status" className="text-xs text-ac-text">
          {t("environments.capacity.startedAnyway", { reason: held })}
        </p>
        <button type="button" className="self-end rounded-md border border-ac-line px-3 py-1.5 text-xs text-ac-text" onClick={onClose}>
          {t("environments.capacity.close")}
        </button>
      </div>
    );
  if (!plan) return <p className="py-2 text-xs text-ac-muted">{t("environments.start.loading")}</p>;
  if (!plan.ok)
    return (
      <p role="alert" className="py-2 text-xs text-ac-warn-text">
        {plan.message}
      </p>
    );

  async function start(req: StartRequest) {
    if (starting.current || !plan?.ok || !resolved) return;
    starting.current = true;
    setBusy(true);
    setError(null);
    try {
      const a = await io.up(resolved.place, req.for, changedSwitches(plan.switches, req.switches), req.machine);
      if (!a.ok) {
        if (open.current) setError(refusedCapacityOf(a) ?? t("environments.error.action", { message: a.message || a.reason }));
        return;
      }
      const why = heldStartOf(a);
      if (open.current) {
        if (why) setHeld(why);
        else onClose();
      }
      await refresh();
    } finally {
      starting.current = false;
      if (open.current) setBusy(false);
    }
  }

  return (
    <StartDialog
      target={plan.id ?? target}
      defaultLifetime={plan.defaultLifetime}
      // A lifetime of never is not the window's to send (cli-allowlist.json); it comes with 2.3 behind a native confirmation.
      person={false}
      switches={plan.switches}
      weightMiB={plan.weightMiB}
      machines={where.machines}
      machine={where.defaultMachine}
      now={now}
      busy={busy}
      error={error}
      onStart={(req) => void start(req)}
      onCancel={onClose}
    />
  );
}
