// Vaults (D4, D7): `<home>/vaults/<name>/`, one audience each and each its own
// Git repository. This phase makes no commit; sync is roadmap Phase 5.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { EXIT, notFound, refused, SpaceError, usage } from "./errors.js";
import { guardCheck, type GuardInput } from "./guard.js";
import { DIR_MODE, type Env, exists, FILE_MODE, openHome, plainPath, POSIX, tighten, tightenTree } from "./home.js";
import { guardWrite } from "./vendor/secret-guard/index.js";

export const VAULT_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const DEFAULT_VAULT = "personal";
export const ZONES = ["items", "shared"] as const;
export type Zone = (typeof ZONES)[number];

export interface VaultMeta {
  readonly schema: 1;
  readonly name: string;
  readonly team: boolean;
}

export interface Vault {
  readonly root: string;
  readonly name: string;
  readonly dir: string;
  readonly meta: VaultMeta;
}

export function checkVaultName(name: string): string {
  if (!VAULT_NAME.test(name)) throw usage(`vault name ${JSON.stringify(name)} is not valid: lower-case letters, digits and -, at most 40`);
  return name;
}

// Variables that would point `git init` at another repository than the new vault,
// or hand it configuration from outside the command line.
export const GIT_REDIRECTS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_TEMPLATE_DIR", "GIT_CONFIG", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT"];

function gitInit(dir: string): void {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!GIT_REDIRECTS.includes(k) && !/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(k)) env[k] = v;
  // No system or global config: no user branch name, template, hook path or setting reaches the vault.
  // The global file named here does not exist (inside the folder being built, never created).
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = path.join(dir, ".space-no-global-gitconfig");
  // No template (no sample hooks); --shared=0600 makes Git write 0600 files and 0700 folders.
  const r = spawnSync("git", ["-c", "init.defaultBranch=main", "init", "-q", "--template=", "--shared=0600", dir], { env, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
  if (r.error && (r.error as NodeJS.ErrnoException).code === "ENOENT") {
    throw new SpaceError(EXIT.usage, "git is not on PATH; every Space vault is a Git repository (D7). Install Git and run the command again.");
  }
  if (r.error || r.status !== 0) throw new SpaceError(EXIT.usage, `git init failed for vault ${path.basename(dir)}: ${(r.stderr ?? "").trim() || r.error?.message}`);
}

function readMeta(root: string, name: string): VaultMeta {
  // vault.json is never followed through a link: an outside "team": true would open the vault to team entries.
  const file = plainPath(root, ["vaults", name, "vault.json"], true);
  try {
    const m = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<VaultMeta>;
    return { schema: 1, name: typeof m.name === "string" ? m.name : name, team: m.team === true };
  } catch {
    throw refused(`vault ${name} has no readable vault.json`);
  }
}

/**
 * Creates vault `name`, built in a temp folder beside it and renamed into
 * place, so parallel first writers see either no vault or a whole one.
 * `exclusive`: an existing vault is refused instead of reused.
 */
function createVault(root: string, name: string, exclusive: boolean, guard: GuardInput): Vault {
  const meta: VaultMeta = { schema: 1, name, team: false };
  const metaText = `${JSON.stringify(meta)}\n`;
  // The name reaches vault.json, a folder name and Git: it passes the guard before anything is made.
  guardCheck("space.vault", metaText, guard);
  const vaults = vaultsDir(root, true);
  const dir = plainPath(root, ["vaults", name]);
  if (exists(dir)) {
    if (exclusive) throw refused(`vault ${name} exists already`);
    return { root, name, dir, meta: readMeta(root, name) };
  }
  const tmp = fs.mkdtempSync(path.join(vaults, `.new-${name}-`));
  try {
    if (POSIX) fs.chmodSync(tmp, DIR_MODE);
    gitInit(tmp);
    fs.writeFileSync(path.join(tmp, "vault.json"), metaText, { mode: FILE_MODE });
    for (const z of ZONES) fs.mkdirSync(path.join(tmp, z), { mode: DIR_MODE });
    tightenTree(tmp);
    try {
      fs.renameSync(tmp, dir);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(code ?? "") || !exists(dir)) throw e;
      if (exclusive) throw refused(`vault ${name} exists already`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return { root, name, dir, meta: readMeta(root, name) };
}

/** `<home>/vaults`, never a symlink; created 0700 when `create`. */
function vaultsDir(root: string, create: boolean): string {
  const dir = plainPath(root, ["vaults"]);
  if (create && !exists(dir)) {
    fs.mkdirSync(dir, { mode: DIR_MODE });
    if (POSIX) fs.chmodSync(dir, DIR_MODE);
  } else if (create) {
    tighten(dir);
  }
  return dir;
}

/** Opens a vault for writing. Only the default vault is created on first use. */
export function writableVault(env: Env, name: string): Vault {
  checkVaultName(name);
  const root = openHome(env, true) as string;
  const dir = plainPath(root, ["vaults", name]);
  if (!exists(dir)) {
    if (name !== DEFAULT_VAULT) throw notFound(`no vault ${name}; create it with: agent-space vault add ${name}`);
    return createVault(root, name, false, guardWrite);
  }
  for (const z of ZONES) if (!exists(plainPath(root, ["vaults", name, z]))) throw refused(`vault ${name} has no ${z}/ folder`);
  return { root, name, dir, meta: readMeta(root, name) };
}

/** Opens a vault for reading; null when the home or the default vault does not exist yet. */
export function readableVault(env: Env, name: string): Vault | null {
  checkVaultName(name);
  const root = openHome(env, false);
  if (root === null) {
    if (name === DEFAULT_VAULT) return null;
    throw notFound(`no vault ${name}`);
  }
  const dir = plainPath(root, ["vaults", name]);
  if (!exists(dir)) {
    if (name === DEFAULT_VAULT) return null;
    throw notFound(`no vault ${name}`);
  }
  return { root, name, dir, meta: readMeta(root, name) };
}

export function addVault(env: Env, name: string, guard: GuardInput = guardWrite): Vault {
  checkVaultName(name);
  return createVault(openHome(env, true) as string, name, true, guard);
}

export function initHome(env: Env): Vault {
  return writableVault(env, DEFAULT_VAULT);
}

/** Every vault of the home, by name. */
export function listVaults(env: Env): Vault[] {
  const root = openHome(env, false);
  if (root === null) return [];
  // Checked before it is read: a linked vaults/ would list names from outside the home.
  const vaults = vaultsDir(root, false);
  if (!exists(vaults)) return [];
  return fs
    .readdirSync(vaults)
    .filter((n) => VAULT_NAME.test(n))
    .sort()
    .map((name) => ({ root, name, dir: plainPath(root, ["vaults", name]), meta: readMeta(root, name) }));
}
