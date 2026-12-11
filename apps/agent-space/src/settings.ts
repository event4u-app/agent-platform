// The owner's settings (roadmap 4.1): everything an agent may do on its own is a
// setting that ships off. `<home>/settings.json`, outside every vault, so it never
// travels with one. Read fresh on every use; no file, or one that cannot be read,
// is every default.
import * as fs from "node:fs";
import * as path from "node:path";

import { usage } from "./errors.js";
import { type Env, exists, openHome, plainPath } from "./home.js";
import { writeGuarded } from "./store.js";
import { guardWrite } from "./vendor/secret-guard/index.js";

export const SETTINGS_STORE = "space.settings";
export const SETTINGS_FILE = "settings.json";

export type Switch = "on" | "off";

interface Known {
  readonly default: Switch;
  readonly description: string;
}

/** Every setting there is. A key not named here is refused. */
export const KNOWN: Readonly<Record<string, Known>> = {
  "mcp.agent_write": {
    default: "off",
    description: "agents may add notes and to-dos to items/ of the default vault through agent-space mcp serve (space_add)",
  },
  "projects.origins_travel": {
    default: "off",
    description: "project origins (repos:) are written into the vault entry, so they travel with the vault's remote; off keeps them in this machine's local map only",
  },
};

export interface SettingView {
  readonly key: string;
  readonly value: Switch;
  readonly default: Switch;
  readonly description: string;
}

function checkKey(key: string): Known {
  const k = Object.hasOwn(KNOWN, key) ? KNOWN[key] : undefined;
  if (k === undefined) throw usage(`no setting ${JSON.stringify(key)}; known: ${Object.keys(KNOWN).join(", ")}`);
  return k;
}

function checkSwitch(v: string | undefined): Switch {
  if (v !== "on" && v !== "off") throw usage("a setting is on or off");
  return v;
}

/** The stored values; nothing stored, or anything unreadable, is {}. Creates nothing. */
function stored(env: Env): Record<string, Switch> {
  try {
    const root = openHome(env, false);
    if (root === null) return {};
    const file = plainPath(root, [SETTINGS_FILE], true);
    if (!exists(file)) return {};
    const doc = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    if (!doc || typeof doc !== "object" || doc.schema !== 1) return {};
    const out: Record<string, Switch> = {};
    for (const key of Object.keys(KNOWN)) if (doc[key] === "on" || doc[key] === "off") out[key] = doc[key] as Switch;
    return out;
  } catch {
    return {};
  }
}

export function listSettings(env: Env): SettingView[] {
  const s = stored(env);
  return Object.entries(KNOWN).map(([key, k]) => ({ key, value: s[key] ?? k.default, default: k.default, description: k.description }));
}

/** One setting's value, read from the file now (the MCP server calls this on every request). */
export function setting(env: Env, key: string): Switch {
  const k = checkKey(key);
  return stored(env)[key] ?? k.default;
}

export function settingsFile(env: Env): string | null {
  const root = openHome(env, false);
  return root === null ? null : path.join(root, SETTINGS_FILE);
}

/** Sets one known key; the file is written through the guarded write path (0600 in the 0700 home). */
export function setSetting(env: Env, key: string, value: string | undefined): { key: string; value: Switch; file: string } {
  checkKey(key);
  const v = checkSwitch(value);
  const next = { ...stored(env), [key]: v };
  const root = openHome(env, true) as string;
  const file = plainPath(root, [SETTINGS_FILE], true);
  const doc: Record<string, unknown> = { schema: 1 };
  for (const k of Object.keys(KNOWN)) if (next[k] !== undefined) doc[k] = next[k];
  writeGuarded({ store: SETTINGS_STORE, file, text: `${JSON.stringify(doc, null, 2)}\n`, guard: guardWrite, root });
  return { key, value: v, file };
}
