/**
 * Install-level commands: providers, uninstall, gui, check-update, update,
 * shellenv, tooling.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
  HOME,
  configDir,
  die,
  listAllProfiles,
  listProfiles,
  profileDir,
  readProviders,
  setProviderSurface,
  readBinaryPaths,
  setBinaryPath,
  type ProviderSurface,
  ROOT,
} from "../profiles.js";
import { ProviderId, PROVIDER_IDS, provider, isProviderInstalled } from "../providers.js";
import { detectShell, installShellIntegration, rcFileFor, shellenvScript } from "../shellenv.js";
import { shellIntegrationCheck } from "../doctor.js";
import { NEXUS, guardInstall, machineProbeEnv } from "../other-product.js";
import {
  TOOL_IDS,
  ToolAction,
  ToolId,
  checkTooling,
  formatToolNotes,
  formatToolingLines,
  runToolAction,
  toolNotesRefusal,
  toolReleaseRepo,
} from "../tooling.js";
import { releaseNoteBlocks } from "../release-notes.js";
import { launchGui, waitForExit } from "../gui-launch.js";
import { checkForUpdate, fetchReleases, parseUpdateVersion, releasesNewerThan, selfUpdate, type ReleaseInfo } from "../updates.js";
import { readPid, PIDFILE, processAlive } from "../daemon.js";
import { serviceAfterUpdate, serviceInstallFromDisk, serviceTarget, serviceUninstall } from "../service.js";
import { removeAllLaunchers } from "../launchers.js";
import { CLAUDE_HOME, confirmAction, credentials, logActivity } from "./shared.js";
import * as keychain from "../keychain.js";
import { agyPasswordService } from "../agy-keychain.js";
import { MAIL_TOKEN_SERVICE } from "../login-mail.js";
import { readMailConfig, vaultService } from "../mail/mailboxes.js";
import { defaultSignEnv, removeFromSearchList } from "../mac-signing.js";
import { ownershipFor, type Ownership } from "../statusline.js";
import { parseKeep, sweepAutostart, sweepClaude, sweepKeychain, sweepShell, sweepWebview, type KeepPart } from "../uninstall-sweep.js";
import { holdEveryVaultLock } from "../library.js";
import { storeFile } from "../store/store.js";

/**
 * Enable/disable a provider's surfaces (cli / ui), or show the current setting.
 * Disabling never deletes profiles — it only hides the provider from `list` and
 * the GUI; re-enabling restores everything. Default enabled: Claude + Codex.
 */
export function cmdProviders(
  providerId: ProviderId,
  providerExplicit: boolean,
  mode?: string,
  flags: Record<string, string | boolean> = {},
): void {
  const surfaceFlag = typeof flags.surface === "string" ? flags.surface : undefined;
  if (surfaceFlag !== undefined && surfaceFlag !== "cli" && surfaceFlag !== "ui") {
    die("--surface must be cli or ui");
  }
  if (mode === "enable" || mode === "disable") {
    const enabled = mode === "enable";
    const surfaces: ProviderSurface[] = surfaceFlag ? [surfaceFlag as ProviderSurface] : ["cli", "ui"];
    const cfg = surfaces.reduce(
      (_acc, s) => setProviderSurface(providerId, s, enabled),
      readProviders()[providerId],
    );
    console.log(`${providerId}: cli ${cfg.cli ? "on" : "off"}, ui ${cfg.ui ? "on" : "off"}.`);
    return;
  }
  // Link the provider's CLI binary when it isn't on PATH — the user points us at
  // it (from the GUI Providers tab or here). `unlink` reverts to PATH resolution.
  if (mode === "link") {
    const binPath = typeof flags.path === "string" ? flags.path : undefined;
    if (!binPath) die(`usage: agent-nexus providers link --provider ${providerId} --path <path-to-binary>`);
    if (!fs.existsSync(binPath)) die(`no file at "${binPath}" — pass the full path to the ${provider(providerId).binary} binary.`);
    setBinaryPath(providerId, binPath);
    console.log(`Linked ${providerId} binary → ${binPath}`);
    return;
  }
  if (mode === "unlink") {
    setBinaryPath(providerId, null);
    console.log(`Unlinked ${providerId} binary (back to PATH resolution).`);
    return;
  }
  if (mode === undefined || mode === "status") {
    const all = readProviders();
    const links = readBinaryPaths();
    if (flags.json) {
      // The GUI needs every provider's enabled surfaces, whether its binary is
      // usable (installed on PATH or linked), and any linked path — so it can
      // show, link, and enable a provider that isn't on PATH — all at once.
      const enriched = Object.fromEntries(
        PROVIDER_IDS.map((p) => [p, { ...all[p], installed: isProviderInstalled(p, links[p]), binaryPath: links[p] ?? null, capabilities: provider(p).capabilities }]),
      );
      console.log(JSON.stringify(enriched));
      return;
    }
    for (const p of providerExplicit ? [providerId] : PROVIDER_IDS) {
      const inst = isProviderInstalled(p, links[p]) ? (links[p] ? `linked: ${links[p]}` : "installed") : "not installed";
      console.log(`${p}: cli ${all[p].cli ? "on" : "off"}, ui ${all[p].ui ? "on" : "off"} (${inst}).`);
    }
    return;
  }
  die("usage: agent-nexus providers enable|disable|link|unlink|status [--provider P] [--surface cli|ui] [--path <bin>] [--json]");
}

/**
 * Remove agent-nexus's own footprint. Deletes every profile (incl. Claude
 * keychain entries), the state/mappings, and stops+uninstalls the daemon; then
 * what it created outside the state folder (uninstall-sweep.ts): the shell rc
 * line, the desktop app's login item, its hooks and status line in
 * ~/.claude/settings.json, the agy and login-mail keychain passwords, the signing
 * keychain's search-list entry and the desktop app's webview storage. `--keep`
 * names the parts that stay. Does NOT touch the provider CLIs' own default
 * installs, their credentials or transcripts, nor the npm package — that one is
 * surfaced as a manual follow-up. Destructive → requires confirmation.
 */
export function cmdUninstall(flags: Record<string, string | boolean> = {}): void {
  let keep: Set<KeepPart>;
  try {
    // `--keep` as the last word parses to no value at all: a usage error, not "keep nothing".
    keep = parseKeep("keep" in flags ? (flags.keep ?? "") : undefined);
  } catch (e) {
    die((e as Error).message);
  }
  const claudeProfiles = listProfiles("claude");
  const allProfiles = listAllProfiles();
  if (!flags.force && !flags.yes) {
    console.log("This removes ALL agent-nexus data:");
    console.log(`  - ${allProfiles.length} profile(s) and their configs under ${ROOT}`);
    console.log(`  - ${claudeProfiles.length} Claude keychain credential entr(y/ies) (macOS)`);
    console.log("  - directory mappings, active-profile state, and the background daemon/service");
    console.log("  - app launchers it created in ~/Applications/Agent Switch");
    console.log("and what it created outside that folder (keep any with --keep a,b):");
    console.log("  - shell      the `agent-nexus shellenv` line in your shell startup files");
    console.log("  - autostart  the desktop app's login item");
    console.log("  - claude     its hooks and status line in ~/.claude/settings.json (your own settings stay)");
    console.log("  - keychain   its Antigravity and login-mail passwords (macOS)");
    console.log("  - signing    its signing keychain on your keychain search list (macOS)");
    console.log("  - webview    the desktop app's stored data (macOS)");
    console.log("It does NOT touch your default claude/codex/antigravity installs, their logins or transcripts.");
    console.log("\nRe-run with --force to proceed:  agent-nexus uninstall --force [--keep shell,claude]");
    return;
  }

  // Every vault lock first, before anything changes: one removed while a vault step holds it lets a second step of that
  // account start (environment-repository 5.5m). Held through the removal, except on Windows, which cannot remove an
  // open file and so cannot have this race; there they are let go right before it.
  let releaseVaultLocks: () => void;
  try {
    releaseVaultLocks = holdEveryVaultLock(path.dirname(storeFile(ROOT)));
  } catch (e) {
    die((e as Error).message);
  }

  // Stop + uninstall the background service, and kill a manually-started daemon.
  try {
    serviceUninstall();
  } catch {
    /* best-effort */
  }
  const pid = readPid(PIDFILE);
  if (pid && processAlive(pid)) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* best-effort */
    }
  }

  // Drop Claude keychain entries before deleting the dirs (darwin only; no-op elsewhere).
  let removedEntries = 0;
  for (const n of claudeProfiles) {
    if (credentials.removeEntry(configDir("claude", n))) removedEntries++;
  }

  // Read from the state folder before it goes: the passwords' names and the status line it installed.
  const keychainKnown = keep.has("keychain")
    ? []
    : [
        ...listProfiles("antigravity").map((n) => agyPasswordService(configDir("antigravity", n))),
        ...readMailConfig().mailboxes.map((m) => vaultService(m.id)),
        MAIL_TOKEN_SERVICE,
      ];
  const statusline: Ownership = { commands: [], binaries: [] };
  for (const n of claudeProfiles) {
    const own = ownershipFor(profileDir("claude", n));
    statusline.commands.push(...own.commands);
    statusline.binaries.push(...own.binaries);
  }
  const removedFromSearchList = !keep.has("signing") && removeFromSearchList(defaultSignEnv(() => ""));

  // Launchers live in ~/Applications, outside ROOT, and are listed in its manifest.
  const removedLaunchers = removeAllLaunchers();
  if (process.platform === "win32") releaseVaultLocks();
  try {
    fs.rmSync(ROOT, { recursive: true, force: true });
  } finally {
    releaseVaultLocks();
  }

  const outside: string[] = [];
  const problems: string[] = [];
  const part = (name: KeepPart, fn: () => void) => {
    if (keep.has(name)) return;
    try {
      fn();
    } catch (e) {
      problems.push(`${name}: ${(e as Error).message}`);
    }
  };
  part("shell", () => {
    for (const f of sweepShell(HOME)) outside.push(`the shell integration from ${f}`);
  });
  part("autostart", () => {
    for (const f of sweepAutostart(HOME, NEXUS.app, process.platform, process.env, machineProbeEnv().run)) outside.push(`the desktop app's login item ${f}`);
  });
  part("claude", () => {
    const r = sweepClaude(CLAUDE_HOME, statusline);
    if (r.error) problems.push(`claude: ${r.error}`);
    if (r.changed) outside.push(`its hooks and status line from ${r.file}`);
  });
  part("keychain", () => {
    const gone = sweepKeychain(keychainKnown, ["agent-switch.agy.", "agent-switch.login-mail."], keychain);
    if (gone.length > 0) outside.push(`${gone.length} Antigravity/login-mail keychain password(s)`);
  });
  if (removedFromSearchList) outside.push("the signing keychain from your keychain search list");
  part("webview", () => {
    for (const d of sweepWebview(HOME, NEXUS.bundleId, process.platform)) outside.push(`the desktop app's data ${d}`);
  });

  console.log(`Removed ${allProfiles.length} profile(s) and all agent-nexus data under ${ROOT}.`);
  if (removedLaunchers > 0) console.log(`Removed ${removedLaunchers} app launcher(s) from ~/Applications/Agent Switch.`);
  if (removedEntries > 0) console.log(`Removed ${removedEntries} Claude keychain entr(y/ies).`);
  for (const o of outside) console.log(`Removed ${o}.`);
  if (keep.size > 0) console.log(`Kept, as asked: ${[...keep].join(", ")}.`);
  for (const p of problems) console.error(`warning: could not remove ${p}`);
  console.log("Follow-ups (manual, if you set them up):");
  console.log("  - `npm uninstall -g @event4u/agent-nexus`, which removes both commands, agent-nexus and anx  (or `npm unlink -g @event4u/agent-nexus` for a source checkout)");
  console.log("  - quit and delete the desktop app; started again, it sets up its login item anew");
}

/** Launch a registered GUI app on a profile, isolated (macOS). Profile: an
 *  explicit positional name, else the active profile for the app's provider. */
export async function cmdGui(afterPid?: string | boolean): Promise<void> {
  // Launch the tray/menubar GUI — downloads its prebuilt artifact from the
  // matching GitHub Release on first use, then caches it (see gui-launch.ts).
  // `--after-pid` is the GUI's restart: it quits and hands over to this run,
  // which launches the version THIS CLI is on — after an update, the new one.
  if (afterPid !== undefined) {
    const pid = Number(afterPid);
    if (!Number.isInteger(pid) || pid <= 0) die("usage: agent-nexus gui [--after-pid <pid>]");
    if (!(await waitForExit(pid))) die(`the GUI (pid ${pid}) did not quit — start it again with \`agent-nexus gui\`.`);
  }
  try {
    const result = await launchGui();
    console.log(result === "already-running" ? "The agent-nexus GUI is already running." : "Launched the agent-nexus GUI.");
  } catch (err: any) {
    die(String(err?.message ?? err));
  }
}

/** `agent-nexus check-update` — compare the running version against the latest
 *  GitHub release (read-only; the same check the GUI runs). */
export async function cmdCheckUpdate(json = false): Promise<void> {
  const c = await checkForUpdate();
  if (json) {
    console.log(JSON.stringify(c));
    return;
  }
  switch (c.kind) {
    case "uptodate":
      console.log(`agent-nexus ${c.current} — up to date (latest ${c.latest}).`);
      break;
    case "available":
      console.log(`Update available: ${c.current} → ${c.release.tag}\n  ${c.release.url}\n  Run \`agent-nexus update\` to install it.`);
      break;
    case "no-releases":
      console.log(`agent-nexus ${c.current} — no releases published yet.`);
      break;
    case "error":
      console.log(`agent-nexus ${c.current} — update check failed: ${c.message}`);
      break;
  }
}

/** `agent-nexus update [<version>]` — self-update via npm to the latest
 *  published version, or to exactly `version` (what the GUI checked, or an
 *  older one to go back to). */
export async function cmdUpdate(versionArg?: string): Promise<void> {
  guardInstall();
  if (versionArg !== undefined) {
    const version = parseUpdateVersion(versionArg);
    if (!version) die(`usage: agent-nexus update [<version>] — a version like 2.12.1, not "${versionArg}"`);
    console.log(`Installing agent-nexus ${version} via npm…`);
    const code = selfUpdate(version);
    logActivity("update", null, code === 0 ? `self-update installed ${version}` : `self-update to ${version} failed (exit ${code})`, `user ran \`agent-nexus update ${version}\``, code === 0);
    if (code === 0) await serviceAfterSelfUpdate();
    process.exit(code);
  }
  const c = await checkForUpdate();
  if (c.kind === "uptodate") return void console.log(`Already on the latest version (${c.current}).`);
  if (c.kind === "no-releases") return void console.log("No releases published yet — nothing to update to.");
  if (c.kind === "available") console.log(`Updating ${c.current} → ${c.release.tag} via npm…`);
  else console.log(`Update check failed (${c.message}); attempting \`npm install\` anyway…`);
  const code = selfUpdate();
  logActivity("update", null, code === 0 ? "self-update installed" : `self-update failed (exit ${code})`, "user ran `agent-nexus update`", code === 0);
  if (code === 0) await serviceAfterSelfUpdate();
  process.exit(code);
}

/** Keeps the usage service on the version just installed. Without it the
 *  balanced start has no fresh usage to weigh. */
async function serviceAfterSelfUpdate(): Promise<void> {
  switch (serviceAfterUpdate(serviceTarget(), !!process.stdin.isTTY)) {
    case "reinstall":
      console.log("Restarting the background service on the new version…");
      if (serviceInstallFromDisk() !== 0) console.error("Couldn't restart the service — run `agent-nexus service install`.");
      return;
    case "ask":
      if (await confirmAction("Install the background service that keeps usage fresh (starts at login)?", false)) {
        if (serviceInstallFromDisk() !== 0) console.error("Couldn't install the service — run `agent-nexus service install`.");
      } else console.log("Skipped. Install it any time with `agent-nexus service install`.");
      return;
    case "hint":
      console.log("Tip: `agent-nexus service install` keeps usage fresh so starts can be balanced.");
      return;
    case "leave":
      console.log("The background service runs another agent-nexus build — left as it is.");
  }
}

export function cmdShellenv(shellArg?: string, sub?: string, json = false): void {
  if (sub !== "install") return void console.log(shellenvScript(detectShell(shellArg)));
  guardInstall();
  const shell = detectShell(shellArg);
  // An explicit --shell asks for THAT shell, so only its own startup file
  // counts; without one, any shell already set up is enough.
  const ownRc = shellArg ? rcFileFor(shell, HOME) : null;
  const present = ownRc
    ? fs.existsSync(ownRc) && /agent-nexus\s+shellenv/.test(fs.readFileSync(ownRc, "utf8"))
    : shellIntegrationCheck(HOME).status === "ok";
  const r = installShellIntegration(shell, HOME, present);
  if (json) return void console.log(JSON.stringify(r));
  console.log(
    r.alreadyInstalled
      ? "The shell integration is already installed."
      : `Added the shell integration to ${r.file}. Open a new terminal (or run: source ${r.file}) and \`${shell === "powershell" ? "claude" : "type claude"}\` uses agent-nexus.`,
  );
}

/** `agent-nexus tooling` — ecosystem tool readout (agent-config, rtk, provider
 *  CLIs). `--json` is the GUI IPC contract: the GUI renders this readout and
 *  never shells out to detect on its own. */
export function cmdTooling(json = false): void {
  const tools = checkTooling();
  if (json) {
    console.log(JSON.stringify(tools, null, 2));
    return;
  }
  console.log(`agent-nexus tooling — platform ${process.platform}\n`);
  for (const l of formatToolingLines(tools)) console.log(l);
  // This readout stays offline by contract; the notes command is where the
  // network lives, so point at it rather than fetching here.
  console.log("\nWhat changed in a release: `agent-nexus tooling notes [<tool>]`");
}

/**
 * `agent-nexus tooling notes [<tool>] [--latest] [--json]` — read what an
 * ecosystem update actually contains, in the terminal.
 *
 * Deliberately a SEPARATE subcommand: `tooling` (no args) is a local, offline
 * readout the GUI consumes over `--json`, and that contract stays. This one
 * fetches, and says so in the help.
 *
 * Default tool is `agent-config` (the one agent-nexus announces updates for).
 * Shown: every release newer than the installed version, newest first — so
 * someone several versions behind reads all of them, not just the last. Up to
 * date or not installed → the newest release, so the command always answers.
 * A tool with no verified release source gets a named refusal, never an
 * invented source.
 */
export async function cmdToolingNotes(id: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  const toolId = (id ?? "agent-config") as ToolId;
  if (!TOOL_IDS.includes(toolId)) {
    die(`usage: agent-nexus tooling notes [<${TOOL_IDS.join("|")}>] [--latest] [--json]`);
  }
  const repo = toolReleaseRepo(toolId);
  if (!repo) die(toolNotesRefusal(toolId));

  const installed = checkTooling({ ids: [toolId] })[0]?.version ?? null;
  let releases: ReleaseInfo[] = [];
  let failure: string | null = null;
  try {
    releases = await fetchReleases(repo);
  } catch (e) {
    failure = e instanceof Error ? e.message : String(e);
  }
  const latest = releases[0]?.tag ?? null;
  // Unread first; when there is nothing unread (up to date, not installed, or
  // the list is empty) fall back to the newest release so the command answers.
  const unread = installed ? releasesNewerThan(releases, installed) : [];
  const selected = unread.length > 0 ? unread : releases.slice(0, 1);
  const view = { id: toolId, installed, latest, releases: flags.latest ? selected.slice(0, 1) : selected };

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          ...view,
          repo,
          error: failure,
          releases: view.releases.map((r) => ({ ...r, blocks: releaseNoteBlocks(r.notes) })),
        },
        null,
        2,
      ),
    );
    return;
  }
  for (const line of formatToolNotes(view)) console.log(line);
  if (failure) console.log(`\nCould not reach the release source (${failure}) — showing what was available.`);
}

/** `agent-nexus tooling install|upgrade <id>` — run the tool's per-platform
 *  install/upgrade command as a visible child process (the GUI runs this inside
 *  its embedded terminal). Exit code = the child's exit code. */
export function cmdToolingAction(action: ToolAction, id?: string): void {
  if (!id || !TOOL_IDS.includes(id as ToolId)) {
    die(`usage: agent-nexus tooling ${action} <${TOOL_IDS.join("|")}>`);
  }
  process.exit(runToolAction(id as ToolId, action));
}
