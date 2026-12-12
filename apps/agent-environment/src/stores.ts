// The stores of the Environment home, as store-manifest.json declares them.
// Every store is written through writeStore: the secret guard runs over the full text first and refuses a
// secret-shaped value, except in the one store declared for it, the rendered
// env files (D9). Paths are built from checked names only, below the home's
// real path, never through a symlink.
import * as fs from "node:fs";
import * as path from "node:path";

import { refused } from "./errors.js";
import { type GuardInput, guardCheck } from "./guard.js";
import { assertNotLink, atomicWrite, ensureDir, type Env, exists, homePath, openHome, plainPath } from "./home.js";
import { WINDOWS_DEVICE } from "./manifest.js";

export interface StoreSpec {
  /** The store's name; the guard sees it as `environment.<name>`. */
  readonly name: string;
  /** Path below the home; `<…>` parts are filled from checked names. */
  readonly parts: readonly string[];
  /** The step that starts writing it. */
  readonly step: string;
  /** True only for the rendered env files (D9): the one store that may hold a secret value. */
  readonly secrets: boolean;
  readonly holds: string;
  readonly deletePath: string;
}

export const STORES: readonly StoreSpec[] = [
  {
    name: "environments",
    parts: ["environments", "<env>", "environment.json"],
    step: "2.1",
    secrets: false,
    holds: "one environment: its key (project, tree), slot, parts, switches and the three clocks as resolved at start",
    deletePath: "agent-environment remove <env> (Phase 2); everything: remove the home",
  },
  {
    name: "slots",
    parts: ["slots.json"],
    step: "2.1",
    secrets: false,
    holds: "which slot each environment reserved; released only by remove",
    deletePath: "agent-environment remove <env> releases its slot; everything: remove the home",
  },
  {
    name: "operations",
    parts: ["operations", "<operation>.json"],
    step: "2.7",
    secrets: false,
    holds: "one record per up, start, stop, remove and sweep: what ran, by whom, how it ended",
    deletePath: "delete the file; everything: remove the home",
  },
  {
    name: "settings",
    parts: ["settings.json"],
    step: "3.2",
    secrets: false,
    holds: "the global defaults of the three clocks and the warning lead",
    deletePath: "delete the file (no file is every built-in default); everything: remove the home",
  },
  {
    name: "rendered-env",
    parts: ["environments", "<env>", "env", "<part>.env"],
    step: "2.3",
    secrets: true,
    holds: "env values rendered for one part of one environment, named secrets included (D9)",
    deletePath: "agent-environment remove <env> (Phase 2); everything: remove the home",
  },
  {
    name: "templates",
    parts: ["templates", "<project>.json"],
    step: "7.1",
    secrets: false,
    holds: "which template database was built from which seed and migrations, keyed by their content",
    deletePath: "delete the file (the next up rebuilds the template); everything: remove the home",
  },
  {
    name: "setups",
    parts: ["setups", "<setup>.json"],
    step: "2.2",
    secrets: false,
    holds: "which members setup cloned into which environment repository, so setup --undo removes only those",
    deletePath: "agent-environment setup --undo; else delete the file",
  },
];

/** A name that fills a `<…>` part: letters, digits, `.`, `_`, `@`, `-`; never a path, never `.` or `..`. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;

export function storeSpec(name: string): StoreSpec {
  const s = STORES.find((x) => x.name === name);
  if (!s) throw refused(`no store ${JSON.stringify(name)} (known: ${STORES.map((x) => x.name).join(", ")})`);
  return s;
}

/** The parts of `store`'s path with its `<…>` parts filled from `names`, in order. */
export function storeParts(store: StoreSpec, names: readonly string[]): string[] {
  const holes = store.parts.filter((p) => p.startsWith("<")).length;
  if (names.length !== holes) throw refused(`store ${store.name} takes ${holes} name(s), got ${names.length}`);
  let i = 0;
  return store.parts.map((p) => {
    if (!p.startsWith("<")) return p;
    const n = names[i++] as string;
    if (!NAME.test(n) || n === "." || n === ".." || /[. ]$/.test(n) || WINDOWS_DEVICE.test(n)) throw refused(`${JSON.stringify(n)} is no name for ${p} of store ${store.name}`);
    const leaf = p.endsWith(">") ? n : `${n}${p.slice(p.indexOf(">") + 1)}`;
    return leaf;
  });
}

export interface WriteStoreInput {
  readonly env: Env;
  readonly store: string;
  readonly names: readonly string[];
  readonly text: string;
  readonly guard: GuardInput;
  readonly falsePositive?: readonly number[];
}

/**
 * Writes one store file below the home (created 0700 when missing). The guard
 * runs before the home is touched, so a refusal leaves no folder behind.
 */
export function writeStore(input: WriteStoreInput): string {
  const spec = storeSpec(input.store);
  const parts = storeParts(spec, input.names);
  if (!spec.secrets) guardCheck(`environment.${spec.name}`, input.text, input.guard, input.falsePositive ?? []);
  const root = openHome(input.env, true) as string;
  const file = plainPath(root, parts, true);
  ensureDir(root, path.dirname(file));
  atomicWrite(root, file, input.text);
  return file;
}

/** Reads one store file, or null when it is absent. Never follows a symlink. */
export function readStore(env: Env, store: string, names: readonly string[]): string | null {
  const root = openHome(env, false);
  if (root === null) return null;
  const file = plainPath(root, storeParts(storeSpec(store), names), true);
  if (!exists(file)) return null;
  return fs.readFileSync(file, "utf8");
}

/** Deletes one store file; absent is a no-op. Never through a symlink, never outside the home. */
export function deleteStore(env: Env, store: string, names: readonly string[]): void {
  const root = openHome(env, false);
  if (root === null) return;
  const file = plainPath(root, storeParts(storeSpec(store), names), true);
  if (!exists(file)) return;
  assertNotLink(file);
  fs.rmSync(file);
}

export interface StoreView {
  readonly name: string;
  readonly path: string;
  readonly step: string;
  readonly secrets: boolean;
  readonly holds: string;
  readonly delete_path: string;
}

/** The home and every store in it, for `agent-environment home`. Reads nothing but the home's existence. */
export function homeView(env: Env): { home: string; exists: boolean; stores: StoreView[] } {
  const home = homePath(env);
  return {
    home,
    exists: exists(home),
    stores: STORES.map((s) => ({ name: s.name, path: path.join(home, ...s.parts), step: s.step, secrets: s.secrets, holds: s.holds, delete_path: s.deletePath })),
  };
}
