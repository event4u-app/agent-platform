/**
 * Profile lifecycle commands: add, login, browsers, import, use, deactivate,
 * run, list, current, whoami, remove, label, mark-shared, disable/enable,
 * activate, color, rename.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { agentConfigRootFor, sessionAgentConfigEnv, setOwnAgentConfigRoot } from "../agent-config-root.js";
import { refuseSecrets } from "../store-guard.js";
import { confineDir, copyTreeConfined, writeConfined, type ConfinedDir } from "../plain-dir.js";
import {
  HOME,
  browserDir,
  configDir,
  keptBelowRoot,
  die,
  ensureRoot,
  identity,
  stampedIdentity,
  listProfiles,
  profileDir,
  profileExists,
  readJson,
  requireProfile,
  activeFor,
  setActive,
  labelFor,
  setLabel,
  clearLabel,
  colorOf,
  isDisabled,
  setSharesDefaultLogin,
  sharesDefaultLogin,
  setDisabled,
  setColor,
  isProfileColor,
  PROFILE_COLORS,
  renameProfile,
  isProfileLabel,
  PROFILE_LABELS,
  readProviders,
  ROOT,
} from "../profiles.js";
import { browserWrapperScript, defaultBrowserDeps, firstIsolatable, isIsolatable, isolatedWrapperScript, listBrowsers, locateBrowser, playwrightWrapperScript, wrapperScript } from "../browsers.js";
import { PLAYWRIGHT_BRAND, planSignIn, readSeatAt, refusalMessage, removalNote, settleBrand, witnessSeatAt } from "../browser-seat.js";
import { accountUserSeats, agentSeatRemovalNote, defaultAgentSeatDeps, deletionClash, deletionClashMessage, profileRemovalClash, type AgentSeatDeps } from "../agent-seat.js";
import { acquireAgentSeatLock, agentSeatLockMessage, defaultAgentSeatLockDeps, holdsAgentSeatLock, readAgentSeatLock, releaseAgentSeatLock, type AgentSeatLockDeps } from "../agent-seat-lock.js";
import { Provider, ProviderId, PROVIDER_IDS, provider } from "../providers.js";
import { borrowerOf, discardBinding, readBinding, releaseBorrowedAccount, resolveAccountViaApi } from "../rebind.js";
import { withProperLock } from "../locks.js";
import { shareable, type SettingsObj } from "../claude-settings.js";
import { renameProtection, forgetProtection } from "../protection.js";
import { renamePoolMember } from "../pools.js";
import { GUARD_REFUSED_EXIT } from "../single-load.js";
import { mappingRows, pruneMappings, remoteRows, setMapping, setRemoteMapping } from "../mappings.js";
import { liveSessionPids } from "../api.js";
import { liveSessionsHere } from "../sessions.js";
import { codexSessionCounts } from "../login-keepalive.js";
import { guardInstall } from "../other-product.js";
import { claimOwner } from "../ownership.js";
import { serviceInstall, serviceTarget } from "../service.js";
import { fileURLToPath } from "node:url";
import { removeLaunchersFor, renameLaunchersFor } from "../launchers.js";
import { newSessionArgs, recordManagedSession, tmuxAvailable, tmuxSessionName } from "../tmux.js";
import { checkTreeName, choiceArgs, freshStart, gitToplevel, placeStart, type StartChoice, type TreeBase } from "../start-choice.js";
import { sessionsSharing, sharedLine } from "./worktree-default.js";
import { commandPlan, terminalName } from "../terminals.js";
import { openSettingsFile, readOpenSettings, realEnv } from "../open-in.js";
import { routedStart } from "./routing.js";
import { runLaunch, transcriptOf } from "./launches.js";
import { REACH_ENV } from "../launches.js";
import { reachMembers, resolveStart, startReach } from "../project-resolve.js";
import { reachArgs } from "../reach-args.js";
import { startTrees, treeReach, type StartTrees } from "../tree-set.js";
import { resolveTaskFolder } from "../task-folder.js";
import { readProjects, ProjectError, type Project } from "../projects.js";
import {
  CLAUDE_HOME,
  CLAUDE_JSON,
  authStatusFor,
  checkSingleLoad,
  confirmAction,
  credentials,
  launch,
  launchIn,
  launchInAsync,
  logActivity,
  selfCommand,
  shellQuote,
} from "./shared.js";
import { Account, LoginGateDeps, Verdict, WRONG_ACCOUNT_EXIT, accountIn, commitStaged, discardStaging, idNamesAccount, judgeSignIn, loginGate, makeStaging, signedInAt, sweepStaleStaging } from "../staged-login.js";
import { adoptPin, pinSignIn, pinnedElsewhere, readPinAt } from "../account-pin.js";
import { effectiveAccount, runRefusal } from "../lease.js";
import { appWindowWrapperScript, inAppTerminal, signInEscape, useAppWindow } from "../sign-in-window.js";
import { APP_BUNDLE_ID, cancelRequest, createRequest, exitCodeFor, readRequest, signInViaApp, waitFor } from "../sign-in-requests.js";
import { isSourceCheckoutCli } from "../active-cli-repair.js";

export function cmdAdd(providerId: ProviderId, name: string | undefined, browserId?: string, isolated = false, window?: string): void {
  if (!name) die(`usage: agent-nexus add [--provider ${providerId}] <profile> [--browser B] [--isolated]`);
  refuseSecrets("profile-dir", name);
  if (profileExists(providerId, name)) die(`profile "${name}" already exists for ${providerId}`);
  const p = provider(providerId);
  if (window !== undefined && window !== "app" && window !== "browser") die("--window takes app or browser.");
  const { env, appWindow } = signInBrowser(providerId, name, browserId, isolated, window);
  ensureRoot();
  const dir = configDir(providerId, name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // A bare `claude` in a fresh config dir opens Claude Code's setup screens, not
  // the sign-in; skip them the way `import` does and run the sign-in itself.
  if (providerId === "claude") seedClaudeOnboarding(dir);
  console.log(`Created ${providerId} profile "${name}".`);
  const loginArgs = loginArgsFor(providerId);
  console.log(
    loginArgs.length
      ? `Signing it in with \`${[p.binary, ...loginArgs].join(" ")}\` (finish it in the browser if one opens)...`
      : `Launching ${p.binary} for first login (log in inside if prompted)...`,
  );
  const code = launch(p, name, loginArgs, env);
  if (appWindow) process.stdout.write(signInEscape("close"));
  const id = identity(providerId, name);
  const after = authStatusFor(providerId, name);
  const ok = !!id || after.state === "connected" || after.state === "expiring";
  logActivity("login", `${providerId}/${name}`, ok ? "signed in (new profile)" : "created, sign-in not confirmed", "user ran `agent-nexus add`", ok);
  const flag = providerId === "claude" ? "" : ` --provider ${providerId}`;
  if (!ok && loginArgs.length) {
    console.error(
      `Profile "${name}" was created but is not signed in yet${code !== 0 ? ` (${p.binary} exited with ${code})` : ""}. Finish it with: agent-nexus login ${name}${flag}`,
    );
    process.exit(1);
  }
  console.log(id ? `Profile "${name}" is signed in as ${id}.` : ok ? `Profile "${name}" is signed in.` : `Profile "${name}" created.`);
  console.log(`Activate it with: agent-nexus use ${name}${flag}`);
}

/** Mark Claude Code's first-run setup as done in a new profile (theme taken
 *  from the default install), so its first start goes straight to work. */
function seedClaudeOnboarding(dir: string): void {
  const file = path.join(dir, ".claude.json");
  const config = (fs.existsSync(file) && readJson(file)) || {};
  const theme = (fs.existsSync(CLAUDE_JSON) && readJson(CLAUDE_JSON)?.theme) || "dark";
  config.hasCompletedOnboarding = true;
  config.theme = config.theme || theme;
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
}

/**
 * `$BROWSER` for a sign-in in one specific browser. Only Claude Code is verified
 * to follow it; codex on macOS opens the system default regardless, so it is
 * told rather than silently ignored. With `isolateFor` (the profile name) a
 * Chromium-family browser gets that profile's own browser folder — the one
 * `agent-nexus web` uses — so each account keeps its own Google login.
 */
function browserEnv(browserId: string, providerId: ProviderId, isolateFor?: string): NodeJS.ProcessEnv {
  if (process.platform === "win32") die("--browser is not supported on Windows yet.");
  const deps = defaultBrowserDeps(HOME);
  const located = locateBrowser(browserId, deps);
  if (!located) {
    const installed = listBrowsers(deps).map((b) => b.id).join(", ") || "(none found)";
    die(`browser "${browserId}" is not installed. Installed: ${installed}`);
  }
  if (providerId !== "claude") {
    console.log(`Note: ${provider(providerId).binary} opens your default browser itself. If that is the wrong one, open the link it prints in ${browserId} — the sign-in works from any browser.`);
  }
  if (isolateFor) {
    if (!isIsolatable(browserId)) die(`--isolated needs a Chromium-family browser (chrome, chrome-canary, chromium, brave, edge, vivaldi); ${browserId} is not one.`);
    settleOwnFolder(providerId, isolateFor, browserId);
    const userDataDir = browserDir(providerId, isolateFor);
    fs.mkdirSync(userDataDir, { recursive: true, mode: 0o700 });
    const wrapper = path.join(ROOT, "browsers", `${providerId}-${isolateFor}-${browserId}`);
    fs.mkdirSync(path.dirname(wrapper), { recursive: true, mode: 0o700 });
    fs.writeFileSync(wrapper, isolatedWrapperScript(process.platform, located, userDataDir), { mode: 0o700 });
    fs.chmodSync(wrapper, 0o700);
    console.log(`Signing in with ${browserId}'s own profile for ${providerId}/${isolateFor} — sign in to Google there once; it stays for this account.`);
    return { BROWSER: wrapper };
  }
  if (process.platform !== "darwin") return { BROWSER: located };
  const wrapper = path.join(ROOT, "browsers", browserId);
  fs.mkdirSync(path.dirname(wrapper), { recursive: true, mode: 0o700 });
  fs.writeFileSync(wrapper, browserWrapperScript(located), { mode: 0o700 });
  fs.chmodSync(wrapper, 0o700);
  return { BROWSER: wrapper };
}

/**
 * `$BROWSER` that keeps this account's sign-in in its own browser profile: the
 * named or first installed Chromium-family browser, else a Playwright Chromium
 * (Google SSO may refuse that one, so it says so).
 */
function isolatedEnv(browserId: string | undefined, providerId: ProviderId, name: string): NodeJS.ProcessEnv {
  if (process.platform === "win32") die("--isolated is not supported on Windows yet.");
  const id = browserId ?? firstIsolatable(defaultBrowserDeps(HOME));
  if (id) return browserEnv(id, providerId, name);
  settleOwnFolder(providerId, name, PLAYWRIGHT_BRAND);
  const userDataDir = browserDir(providerId, name);
  const wrapper = path.join(ROOT, "browsers", `${providerId}-${name}-playwright`);
  fs.mkdirSync(path.dirname(wrapper), { recursive: true, mode: 0o700 });
  fs.writeFileSync(wrapper, playwrightWrapperScript(process.execPath, process.argv[1]!, userDataDir), { mode: 0o700 });
  fs.chmodSync(wrapper, 0o700);
  console.log("No Chrome, Brave, Edge, Vivaldi or Chromium is installed; signing in with Playwright's Chromium in this account's own profile. If Google refuses that browser, install one of them and sign in again.");
  return { BROWSER: wrapper };
}

/**
 * `--isolated` opens the account's own folder, so it is held to the folder's
 * brand (constraint 4) and settles an unknown one. A linked seat is left as it
 * is: the flag is a one-run override.
 */
function settleOwnFolder(providerId: ProviderId, name: string, brand: string): void {
  const dir = profileDir(providerId, name);
  const seat = readSeatAt(dir);
  if (seat && seat.kind !== "own-folder") return;
  if (seat?.createdBy && seat.createdBy !== brand) die(refusalMessage({ code: "brand-mismatch", createdBy: seat.createdBy, asked: brand }, `${providerId}/${name}`, `${name}${providerId === "claude" ? "" : ` --provider ${providerId}`}`));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  settleBrand(dir, seat, brand);
}

/**
 * The sign-in's `$BROWSER`: `--isolated` / `--browser` as one-run overrides,
 * else the account's browser seat (3.1), else today's behaviour (no override).
 * `viaSeat`: the sign-in opens the seat, so a committed one may witness it.
 */
function signInBrowser(providerId: ProviderId, name: string, browserId: string | undefined, isolated: boolean, window?: string): { env: NodeJS.ProcessEnv; viaSeat: boolean; appWindow?: boolean } {
  // Agent Nexus's own sign-in window (owner, 2026-11-29): the default when the app's terminal runs this;
  // an explicit --browser / --isolated / --window browser still wins.
  if (!isolated && !browserId && providerId !== "antigravity" && useAppWindow(window)) {
    const wrapper = path.join(ROOT, "browsers", "sign-in-window");
    fs.mkdirSync(path.dirname(wrapper), { recursive: true, mode: 0o700 });
    fs.writeFileSync(wrapper, appWindowWrapperScript(), { mode: 0o700 });
    fs.chmodSync(wrapper, 0o700);
    console.log("Signing in in Agent Nexus's sign-in window.");
    return { env: { BROWSER: wrapper }, viaSeat: false, appWindow: true };
  }
  if (isolated) {
    const env = isolatedEnv(browserId, providerId, name);
    return { env, viaSeat: readSeatAt(profileDir(providerId, name))?.kind === "own-folder" };
  }
  if (browserId) return { env: browserEnv(browserId, providerId), viaSeat: false };
  if (process.platform === "win32" || !profileExists(providerId, name)) return { env: {}, viaSeat: false };
  const dir = profileDir(providerId, name);
  const seat = readSeatAt(dir);
  const plan = planSignIn(seat, dir, defaultBrowserDeps(HOME));
  if (!plan) return { env: {}, viaSeat: false };
  const flag = providerId === "claude" ? "" : ` --provider ${providerId}`;
  if (!plan.ok) die(`${refusalMessage(plan.refusal, `${providerId}/${name}`, `${name}${flag}`)} Or sign in with another browser for this run: agent-nexus login ${name}${flag} --browser <id>`);
  if (plan.createFolder) fs.mkdirSync(plan.createFolder, { recursive: true, mode: 0o700 });
  if (plan.settle) settleBrand(dir, seat?.kind === "own-folder" ? seat : null, plan.settle);
  const script = plan.plan.command === PLAYWRIGHT_BRAND ? playwrightWrapperScript(process.execPath, process.argv[1]!, plan.plan.args[0]!) : wrapperScript(plan.plan);
  const wrapper = path.join(ROOT, "browsers", `${providerId}-${name}-seat`);
  fs.mkdirSync(path.dirname(wrapper), { recursive: true, mode: 0o700 });
  fs.writeFileSync(wrapper, script, { mode: 0o700 });
  fs.chmodSync(wrapper, 0o700);
  if (providerId !== "claude") console.log(`Note: ${provider(providerId).binary} may open your default browser itself. If it does, open the link it prints in ${plan.browser} — this account's browser.`);
  else console.log(`Signing in in this account's browser (${plan.browser}).`);
  return { env: { BROWSER: wrapper }, viaSeat: true };
}

/** Codex's sign-in listens on 127.0.0.1:1455 (verified with codex-cli 0.166.0),
 *  so a second one at the same time cannot start its server; that one signs in
 *  with a device code instead. */
function loginArgsFor(providerId: ProviderId): string[] {
  const args = LOGIN_ARGS[providerId];
  if (providerId !== "codex" || !portInUse(1455)) return args;
  console.log("Another Codex sign-in is running (port 1455 is taken); this one uses a device code — open the link it prints and enter the code.");
  return [...args, "--device-auth"];
}

/** A TCP listener on 127.0.0.1:`port`, checked synchronously in a child node. */
export function portInUse(port: number): boolean {
  const js = `require("net").connect(${port},"127.0.0.1").on("connect",()=>process.exit(0)).on("error",()=>process.exit(1))`;
  return spawnSync(process.execPath, ["-e", js], { timeout: 2000 }).status === 0;
}

export function cmdBrowsers(json: boolean): void {
  const list = listBrowsers(defaultBrowserDeps(HOME));
  if (json) return void console.log(JSON.stringify(list, null, 2));
  if (list.length === 0) return void console.log("No supported browsers found.");
  for (const b of list) console.log(`${b.id.padEnd(16)} ${b.name}`);
}

/** The provider's own sign-in command for an existing profile. Antigravity's
 *  agy has no separate login command; it prompts when it starts signed out. */
const LOGIN_ARGS: Record<ProviderId, string[]> = {
  claude: ["auth", "login"],
  codex: ["login"],
  antigravity: [],
};

/**
 * Sign an existing profile in again — `add` refuses a name that exists, and a
 * login the provider cleared (signed out, refresh window ended) needs exactly
 * this. Claude and Codex sign in into a staging dir first; only a sign-in to the
 * account the profile already belongs to is copied in, so picking the wrong
 * Google account in the browser never replaces the profile's login.
 */
/** `mailLink`: true = `--mail-link`, false = `--no-mail-link`, "auto" = read the login mail when a mailbox takes this account's mail (owner, 2026-11-29). */
export async function cmdLogin(providerId: ProviderId, name: string | undefined, browserId?: string, isolated = false, mailLink: boolean | "auto" = "auto", window?: string): Promise<void> {
  const n = requireProfile(providerId, name, "login");
  // From a plain terminal the sign-in goes to the app's own window (owner, 2026-12-01); --window browser, --browser and --isolated keep it here.
  if (providerId !== "antigravity" && !isolated && !browserId && window !== "browser" && !inAppTerminal()) {
    const via = signInViaApp();
    if (via) return loginViaApp(providerId, n, via);
  }
  if (mailLink === true && providerId !== "claude") console.log("--mail-link is for Claude accounts; this sign-in runs as always.");
  const p = provider(providerId);
  if (window !== undefined && window !== "app" && window !== "browser") die("--window takes app or browser.");
  const { env, viaSeat, appWindow } = signInBrowser(providerId, n, browserId, isolated, window);
  const args = loginArgsFor(providerId);
  console.log(`Signing ${providerId}/${n} in with \`${[p.binary, ...args].join(" ")}\` (finish it in the browser if one opens)...`);
  if (providerId === "antigravity") return loginInPlace(p, n, args, env);

  const profileConfig = configDir(providerId, n);
  const gate = await loginGate(profileDir(providerId, n), loginGateDeps(providerId, n));
  if (gate.kind === "bound") {
    const how = gate.lentTo ? `its account is lent to ${providerId}/${gate.lentTo}` : `it serves ${providerId}/${gate.borrowing}'s account`;
    console.error(`${providerId}/${n}: ${how} through a rebind, so a sign-in now would be judged against the wrong account. Nothing was changed. End the rebind first: agent-nexus rebind --restore --profile ${gate.restore}`);
    process.exit(1);
  }
  if (gate.kind === "stamp-disputed") {
    console.error(
      `${providerId}/${n}: its stored login belongs to another account than ${gate.stamp.email}, the account it names, and it has no pinned account to settle that. Nothing was changed. See \`agent-nexus accounts check\`.`,
    );
    process.exit(1);
  }
  if (gate.kind === "stamp-claimed") {
    console.error(
      `${providerId}/${n}: it runs under ${gate.stamp.email}, the account ${providerId}/${gate.owner} is pinned to, and has no account of its own on record. Nothing was changed. Name its own account first: agent-nexus accounts pin ${n} <e-mail>${providerId === "claude" ? "" : ` --provider ${providerId}`}`,
    );
    process.exit(1);
  }
  const expected = gate.expected;
  // 6.4: the login mail, read by code, for the account the profile is pinned to; null = today's flow (6.6).
  const mail = mailLink !== false && providerId === "claude" ? await (await import("./mail.js")).prepareMailLink(providerId, n, expected.email, mailLink === "auto", appWindow ? "app" : "seat") : null;
  sweepStaleStaging(credentials);
  const staging = makeStaging(providerId, n);
  const cleanup = () => discardStaging(providerId, staging, credentials);
  process.once("exit", cleanup); // `die` inside the launch exits without unwinding
  let verdict: Verdict;
  let staged: Account;
  let code: number;
  try {
    if (providerId === "claude") seedClaudeOnboarding(staging);
    // The address the sign-in is judged against goes to the window first, so it can fill in the form.
    if (appWindow && expected.email) process.stdout.write(signInEscape("hint", expected.email));
    const run = mail?.start() ?? null;
    try {
      code = run ? await launchInAsync(p, staging, args, env) : launchIn(p, staging, args, env);
      staged = accountIn(providerId, staging);
      verdict = judgeSignIn(expected, staged, signedInAt(providerId, staging, credentials));
      if (verdict === "commit") {
        await withProperLock(profileConfig, () => {
          commitStaged(providerId, staging, profileConfig, credentials);
          pinSignIn(profileDir(providerId, n), staged);
        });
      }
    } catch (e) {
      await run?.finish(false);
      throw e;
    }
    // The used login mail goes to Deleted Items once the sign-in is saved (6.4).
    await run?.finish(verdict === "commit");
    if (verdict === "commit") {
      // The witness (3.2): the seat this sign-in went through is signed in as the committed account.
      if (viaSeat && staged.email) witnessSeatAt(profileDir(providerId, n), staged.email);
    }
  } finally {
    cleanup();
    process.removeListener("exit", cleanup);
    if (appWindow) process.stdout.write(signInEscape("close"));
  }

  const who = (a: Account) => `${a.email ?? "an unknown account"}${a.org && providerId === "claude" ? ` (organization ${a.org})` : ""}`;
  const ok = verdict === "commit";
  const action = { commit: "signed in again", "wrong-account": "sign-in to a different account refused", unreadable: "sign-in account unreadable, not saved", unfinished: "sign-in not confirmed" }[verdict];
  logActivity("login", `${providerId}/${n}`, action, "user ran `agent-nexus login`", ok);
  if (verdict === "wrong-account") {
    console.error(
      `${providerId}/${n}: that sign-in belongs to a different account — ${who(staged)}, not ${who(expected)}. Nothing was saved; ` +
        `${providerId}/${n} keeps its login. Sign in with ${expected.email}, or add the other account as its own profile: agent-nexus add <name>${providerId === "claude" ? "" : ` --provider ${providerId}`}`,
    );
    process.exit(WRONG_ACCOUNT_EXIT);
  }
  if (verdict === "unreadable") {
    console.error(`${providerId}/${n}: the sign-in finished but its account could not be read, so it was not saved over ${who(expected)}. Nothing was changed.`);
    process.exit(1);
  }
  if (verdict === "unfinished") {
    const after = authStatusFor(providerId, n);
    console.error(`${providerId}/${n} is still not signed in (${after.detail})${code !== 0 ? ` — ${p.binary} exited with ${code}` : ""}.`);
    process.exit(1);
  }
  // Its own sign-in ends the lineage it shared with the default install.
  if (sharesDefaultLogin(providerId, n)) setSharesDefaultLogin(providerId, n, false);
  const id = identity(providerId, n);
  console.log(`${providerId}/${n} is signed in${id ? ` as ${id}` : ""}.`);
}

/**
 * `login` from a plain terminal: the app signs the account in, in its own
 * window, through the same `login` run in its terminal (every check of a
 * sign-in applies there). This waits for the app to take the request — a
 * running app polls for it; an installed one not running is started — and
 * then for the outcome, which it reports with `login`'s own exit codes.
 */
async function loginViaApp(providerId: ProviderId, n: string, via: "running" | "installed"): Promise<void> {
  const flag = providerId === "claude" ? "" : ` --provider ${providerId}`;
  const req = createRequest(providerId, n);
  console.log(`Handing the sign-in of ${providerId}/${n} to the Agent Nexus app, to run in its own sign-in window...`);
  const taken = () => (readRequest(req.id)?.state !== "open" ? true : null);
  let picked = await waitFor(taken, via === "running" ? 8_000 : 1_000);
  if (!picked && process.platform === "darwin") {
    spawnSync("open", ["-b", APP_BUNDLE_ID], { stdio: "ignore" });
    picked = await waitFor(taken, 45_000);
  }
  if (!picked || readRequest(req.id)?.state !== "taken" && readRequest(req.id)?.state !== "done") {
    cancelRequest(req.id);
    die(`the Agent Nexus app did not take the sign-in. Nothing was changed. Start the app and try again, or sign in in this account's browser: agent-nexus login ${n}${flag} --window browser`);
  }
  console.log("The app took it: finish the sign-in in its window.");
  const done = await waitFor(() => {
    const r = readRequest(req.id);
    return r?.state === "done" && r.outcome ? r.outcome : null;
  }, 30 * 60_000);
  if (!done) die(`no answer from the app within 30 minutes. Check ${providerId}/${n} in the app.`);
  const expected = identity(providerId, n);
  const say: Record<typeof done, string> = {
    verified: `${providerId}/${n} is signed in${expected ? ` as ${expected}` : ""}.`,
    "wrong-account": `${providerId}/${n}: signed in to another account than ${expected ?? "the one it belongs to"}. Nothing was saved.`,
    unfinished: `${providerId}/${n}: the sign-in was not finished. Nothing was changed.`,
    cancelled: `${providerId}/${n}: the sign-in was closed in the app. Nothing was changed.`,
    error: `${providerId}/${n}: the app could not read the account after the sign-in. Check it in the app.`,
  };
  (done === "verified" ? console.log : console.error)(say[done]);
  const code = exitCodeFor(done);
  if (code !== 0) process.exit(code);
}

/**
 * The account a profile's stored login names when the profile is pinned to
 * another one and no rebind lends or borrows it — a login the profile only
 * runs under for now. Null when they agree, when either is unknown, or while a
 * rebind is the reason (the window shows the lease for that).
 */
export function foreignStamp(providerId: ProviderId, n: string): string | null {
  const pinned = readPinAt(profileDir(providerId, n))?.email ?? null;
  const stamped = stampedIdentity(providerId, n);
  if (!pinned || !stamped || pinned.toLowerCase() === stamped.toLowerCase()) return null;
  if (providerId === "claude" && (readBinding(configDir("claude", n)) || borrowerOf(n))) return null;
  return stamped;
}

/** Where `login` learns about rebinds and whether a stamp is confirmed. Codex's
 *  identity is read from its credential, so a signed-in Codex profile confirms
 *  its own stamp; Claude's credential names no account, so the profile
 *  endpoint is asked (offline → unknown, never a guess). */
function loginGateDeps(providerId: ProviderId, n: string): LoginGateDeps {
  const cfg = configDir(providerId, n);
  return {
    borrowing: () => (providerId === "claude" ? (readBinding(cfg)?.boundToProfile ?? null) : null),
    lentTo: () => (providerId === "claude" ? borrowerOf(n) : null),
    stamp: () => accountIn(providerId, cfg),
    credentialAgreement: async (stamp) => {
      if (providerId !== "claude") return signedInAt(providerId, cfg, credentials) ? "agrees" : "unknown";
      const cred = credentials.read(cfg);
      return idNamesAccount(cred ? await resolveAccountViaApi(cred) : null, stamp);
    },
    pinnedElsewhere: (stamp) => pinnedElsewhere(profileDir(providerId, n), stamp),
  };
}

/** Antigravity's `agy` signs in inside a session under the profile HOME and keeps
 *  its token in that HOME's keychain, so it cannot be staged. A changed account
 *  is reported; it is not undone. */
function loginInPlace(p: Provider, n: string, args: string[], env: NodeJS.ProcessEnv): void {
  const stamp = stampedIdentity(p.id, n);
  // agy's identity comes from the token itself, so a readable one confirms it.
  if (stamp) {
    const account = { email: stamp, org: null };
    adoptPin(profileDir(p.id, n), { stamp: account, credential: "agrees", bound: false, claimedBy: pinnedElsewhere(profileDir(p.id, n), account) });
  }
  const before = readPinAt(profileDir(p.id, n))?.email ?? stamp;
  const code = launch(p, n, args, env);
  const after = authStatusFor(p.id, n);
  const ok = after.state === "connected" || after.state === "expiring";
  logActivity("login", `${p.id}/${n}`, ok ? "signed in again" : "sign-in not confirmed", "user ran `agent-nexus login`", ok);
  if (!ok) {
    console.error(`${p.id}/${n} is still not signed in (${after.detail})${code !== 0 ? ` — ${p.binary} exited with ${code}` : ""}.`);
    process.exit(1);
  }
  const id = stampedIdentity(p.id, n);
  if (before && id && before.toLowerCase() !== id.toLowerCase()) {
    console.error(`${p.id}/${n} is now signed in as ${id}, not ${before}. ${p.binary} signs in in place, so this could not be prevented; sign in again with ${before} if that was not intended.`);
    process.exit(WRONG_ACCOUNT_EXIT);
  }
  console.log(`${p.id}/${n} is signed in${id ? ` as ${id}` : ""}.`);
}

/**
 * Writes the profile's settings.json from the default install's: what
 * `claude-settings status` keeps out of profiles (account-scoped keys and env
 * values: tokens, endpoints, MCP servers) stays behind, so a profile never
 * holds a copy of a credential the global file keeps for itself. The copy
 * skips the file and this writes only the filtered value, through a temporary
 * file renamed into place, so an interrupted import never leaves the
 * unfiltered one in the profile. A symlink is read, never written through: its
 * target is the owner's own settings file. A file that is not a JSON object
 * stays behind whole. Returns the names left behind, never their values.
 */
function writeShareableSettings(src: string, dst: ConfinedDir): string[] {
  let raw = "";
  let parsed: unknown;
  try {
    raw = fs.readFileSync(src, "utf8");
    parsed = JSON.parse(raw);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    parsed = undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return ["settings.json"];
  const { value, withheld } = shareable(parsed as SettingsObj);
  // Nothing withheld: the owner's file as it was written, formatting and all.
  writeConfined(dst, "settings.json", withheld.length ? JSON.stringify(value, null, 2) + "\n" : raw);
  return withheld.sort();
}

/** The profile's config folder, each folder on the way below the state root plain; a link there ends the command. */
function confinedConfig(id: ProviderId, name: string): ConfinedDir {
  try {
    return confineDir(ROOT, [id, name, "config"], keptBelowRoot);
  } catch (e) {
    die((e as Error).message);
  }
}

/**
 * Copies every entry of `src` but `skip` into the profile's config through
 * `copyTreeConfined`: a link in the install is left out (never followed, never
 * carried into the profile), and an entry whose copy fails (a file that grew
 * while it was copied, a link planted in the profile) is tried once more. Returns
 * what was not copied, as paths below `src`.
 */
function copyInstall(src: string, dst: ConfinedDir, skip: ReadonlySet<string>): string[] {
  const notCopied: string[] = [];
  const links = (dir: string, rel: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (!rel && skip.has(e.name)) continue;
      if (e.isSymbolicLink()) notCopied.push(r);
      else if (e.isDirectory()) links(path.join(dir, e.name), r);
    }
  };
  links(src, "");
  for (const n of fs.readdirSync(src).sort()) {
    if (skip.has(n)) continue;
    for (let attempt = 0; ; attempt++) {
      try {
        copyTreeConfined(dst, n, path.join(src, n), { links: "skip", keepExecutable: true });
        break;
      } catch {
        if (attempt >= 1) {
          if (!notCopied.includes(n)) notCopied.push(n);
          break;
        }
      }
    }
  }
  return notCopied.sort();
}

/**
 * Login-free import of the default Claude install into a profile. Takes Claude
 * Code's own locks so a credential can't be captured mid-rotation, copies the
 * config, seeds a plaintext .credentials.json (Claude re-migrates it into the
 * profile's hashed keychain entry), and sets the onboarding keys.
 */
async function importClaude(name: string, json: boolean): Promise<void> {
  if (!fs.existsSync(CLAUDE_HOME) && !fs.existsSync(CLAUDE_JSON)) {
    die("no default ~/.claude setup found to import");
  }
  ensureRoot();
  const dst = configDir("claude", name);
  const dstC = confinedConfig("claude", name);

  const done = await withProperLock(CLAUDE_HOME, () =>
    withProperLock(CLAUDE_JSON, () => {
      credentials.clearStale(dst); // a stale hashed entry would shadow the seed (darwin)
      let left: string[] = [];
      let notCopied: string[] = [];
      if (fs.existsSync(CLAUDE_HOME)) {
        notCopied = copyInstall(CLAUDE_HOME, dstC, new Set(["settings.json"]));
        left = writeShareableSettings(path.join(CLAUDE_HOME, "settings.json"), dstC);
      }

      const config = (fs.existsSync(CLAUDE_JSON) && readJson(CLAUDE_JSON)) || {};
      config.hasCompletedOnboarding = true;
      config.theme = config.theme || "dark";
      writeConfined(dstC, ".claude.json", JSON.stringify(config, null, 2) + "\n");

      const creds = credentials.readDefault(CLAUDE_HOME);
      if (creds) writeConfined(dstC, ".credentials.json", creds);
      return { seeded: creds !== null, left, notCopied };
    }),
  );
  const { seeded, left, notCopied } = done;
  if (seeded) setSharesDefaultLogin("claude", name, true);

  if (json) {
    console.log(JSON.stringify({ provider: "claude", profile: name, seeded, leftBehind: left, notCopied }));
    return;
  }
  console.log(`Imported default Claude setup into profile "${name}".`);
  if (left.length) console.log(`Left behind in ~/.claude/settings.json (account-scoped, kept out of profiles): ${left.join(", ")}.`);
  if (notCopied.length) console.log(`Not copied from ~/.claude (a link, which is never copied into a profile, or a file that changed while it was copied): ${notCopied.join(", ")}.`);
  console.log(
    seeded
      ? "Credentials were seeded — no re-login needed. Claude Code migrates the seed into\n" +
          "this profile's own keychain entry on first use.\n" +
          "IMPORTANT: the default install and this profile now share one OAuth lineage — the\n" +
          "first side to refresh invalidates the other, so go through agent-nexus from now on."
      : "No live credential found to seed (keychain locked/empty). Run `agent-nexus run " +
          `${name}\` once and log in inside.`,
  );
}

/** Import a file-based provider profile (e.g. codex): copy the credential/identity
 *  files from the default install's config dir into the profile's config dir. */
function importFileProvider(p: Provider, name: string, json: boolean): void {
  const srcDir = p.defaultConfigDir();
  if (!fs.existsSync(srcDir)) die(`no default ${p.binary} install (${srcDir}) found to import`);
  if (p.configDirFor(configDir(p.id, name)) !== configDir(p.id, name)) die(`${p.id} keeps its config below the profile's config folder; import does not know that layout`);
  const dst = confinedConfig(p.id, name);

  let seeded = false;
  for (const file of p.importFiles) {
    const src = path.join(srcDir, file);
    if (!fs.existsSync(src)) continue;
    // 0600, and a link at the source is refused rather than followed.
    try {
      writeConfined(dst, file, { copyOf: src });
    } catch (e) {
      die((e as Error).message);
    }
    if (path.join(srcDir, file) === p.credentialPath(srcDir)) seeded = true;
  }
  if (seeded) setSharesDefaultLogin(p.id, name, true);

  if (json) {
    console.log(JSON.stringify({ provider: p.id, profile: name, seeded, leftBehind: [] }));
    return;
  }
  console.log(`Imported default ${p.binary} setup into profile "${name}".`);
  console.log(
    seeded
      ? `Credential seeded — no re-login needed.\nIMPORTANT: this profile shares one OAuth ` +
          `lineage with the default ${p.binary} login; go through agent-nexus from now on.`
      : `No credential file found to seed. Run \`agent-nexus run ${name} --provider ${p.id}\` ` +
          "and log in once.",
  );
}

export async function cmdImport(providerId: ProviderId, name?: string, json = false): Promise<void> {
  if (!name) die(`usage: agent-nexus import [--provider ${providerId}] <profile> [--json]`);
  refuseSecrets("profile-dir", name);
  if (profileExists(providerId, name)) die(`profile "${name}" already exists for ${providerId}`);
  if (providerId === "claude") return importClaude(name, json);
  return importFileProvider(provider(providerId), name, json);
}

export function cmdUse(providerId: ProviderId, name?: string): void {
  const n = requireProfile(providerId, name, "use");
  if (isDisabled(providerId, n)) die(`${n} is disabled — turn it back on first: agent-nexus enable ${n}${providerId === "claude" ? "" : ` --provider ${providerId}`}`);
  setActive(providerId, n);
  logActivity("switch", `${providerId}/${n}`, "set as active profile", "user ran `agent-nexus use`");
  const id = identity(providerId, n);
  console.log(`Active ${providerId} profile: ${n}${id ? ` (${id})` : ""}`);
  console.log(`New \`${provider(providerId).binary}\` sessions use this profile. Running sessions are unaffected.`);

  // `use` loads nothing — it states an intent — so it NEVER blocks. But it is
  // the cheapest possible moment to tell the user that the profile they just
  // pointed at is already busy, before the next start moves or shares it.
  const check = checkSingleLoad(providerId, n, { context: "use" });
  if (check.message) {
    console.log("");
    console.warn(check.message);
  }
}

export function cmdDeactivate(providerId: ProviderId): void {
  const active = activeFor(providerId);
  if (!active) {
    console.log(`No active ${providerId} profile.`);
    return;
  }
  setActive(providerId, null);
  logActivity("switch", `${providerId}/${active}`, "deactivated", "user ran `agent-nexus deactivate`");
  console.log(`Deactivated ${providerId} profile "${active}". No ${providerId} profile is active.`);
  console.log(`New \`${provider(providerId).binary}\` sessions fall back to the default install until you \`use\` one.`);
}

export function cmdRun(
  providerId: ProviderId,
  name: string | undefined,
  passthrough: string[],
  cwd?: string,
  own: { tmux?: boolean; force?: boolean; worktree?: boolean; noWorktree?: boolean; newWindow?: boolean; base?: TreeBase; treeName?: string; continuation?: boolean; project?: string; repo?: string; reach?: string[] } & StartChoice = {},
): void {
  // A reach handed down from an outer start never belongs to this one: `run` resolves its own.
  delete process.env[REACH_ENV];
  // Projects (2.2): a fresh start resolves through the one resolution; a resume or handoff continues where it ran.
  let inProject: Project | null = null;
  // Further members this start reaches (2.3, J6): resolved with the start, so a refusal starts nothing.
  let reachExtra: string[] = [];
  const fresh = own.continuation !== true && freshStart(providerId, passthrough);
  if (own.project !== undefined || own.repo !== undefined || own.reach?.length || fresh) {
    if (!fresh) die("a resume or handoff continues where its session ran, in its project, with its reach; --project, --repo and --reach do not apply");
    try {
      const t = resolveStart({ ...(own.project !== undefined ? { project: own.project } : {}), ...(own.repo !== undefined ? { repo: own.repo } : {}), ...(cwd !== undefined ? { cwd } : {}) }, readProjects().projects);
      cwd = t.cwd;
      inProject = t.project;
      reachExtra = reachMembers(t, own.reach ?? [], providerId);
    } catch (e) {
      if (e instanceof ProjectError) die(`${e.code}: ${e.message}`);
      throw e;
    }
  }
  if (cwd !== undefined) {
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) die(`no such folder: ${cwd}`);
    process.chdir(cwd);
  }
  // No account named: the same routing, folder rules and pick record as a plain start here.
  const n = name !== undefined ? requireProfile(providerId, name, "run") : routedStart(providerId, process.cwd());
  const lent = runRefusal(n, effectiveAccount(providerId, n));
  if (lent) die(lent);
  const extra = passthrough;
  try {
    // The tool's own flags come first: whatever follows `--` can still override them.
    passthrough = [...choiceArgs(providerId, { ...(own.model !== undefined ? { model: own.model } : {}), ...(own.effort !== undefined ? { effort: own.effort } : {}), ...(own.advisor !== undefined ? { advisor: own.advisor } : {}) }), ...passthrough];
  } catch (e) {
    die((e as Error).message);
  }
  const p = provider(providerId);
  const wantTmux = !!own.tmux;
  const forced = !!own.force;

  // agent-nexus spawns the binary itself here, so this is the strongest
  // enforcement point: refuse before anything is launched or made.
  const guard = checkSingleLoad(providerId, n, { forced, offerForceFlag: true });
  if (guard.message) console.error(guard.verdict === "refuse" ? `error: ${guard.message}` : guard.message);
  if (guard.verdict === "refuse") process.exit(GUARD_REFUSED_EXIT);

  // Where it works (ADR-012 3, 6): as asked, else the repository default for a
  // fresh start; a resume or a handoff continues where its session ran.
  const placed = placeStart(process.cwd(), own.worktree ? true : own.noWorktree ? false : undefined, { continuation: own.continuation === true || !freshStart(providerId, extra) });
  const tree = placed.tree;
  if (!tree && placed.why !== "continuation" && placed.why !== "not-git") {
    // Said at the start (G7): another live session in this checkout is named, and a tree offered; never refused.
    const line = sharedLine(sessionsSharing(process.cwd()));
    if (line) console.error(line);
  }

  if (own.newWindow) {
    // The user's terminal runs this same start with the account named, so it
    // lands where it was routed here; the worktree is made by that start —
    // but a folder outside git is refused here, where the caller sees it.
    if (tree) {
      try {
        gitToplevel(process.cwd());
        if (own.treeName !== undefined) checkTreeName(own.treeName);
      } catch (e) {
        die((e as Error).message);
      }
    }
    const line = [
      selfCommand(),
      ...["run", n, "--provider", providerId, ...(inProject ? ["--project", inProject.id] : []), "--cwd", process.cwd(), ...reachExtra.flatMap((d) => ["--reach", d]), ...(own.model !== undefined ? ["--model", own.model] : []), ...(own.effort !== undefined ? ["--effort", own.effort] : []), ...(own.advisor !== undefined ? ["--advisor", own.advisor] : []), ...(tree ? ["--worktree"] : placed.why === "not-git" ? [] : ["--no-worktree"]), ...(tree && own.base ? ["--base", own.base] : []), ...(tree && own.treeName !== undefined ? ["--name", own.treeName] : []), ...(wantTmux ? ["--tmux"] : []), ...(forced ? ["--force"] : []), ...(extra.length ? ["--", ...extra] : [])].map(shellQuote),
    ].join(" ");
    const c = commandPlan(readOpenSettings(openSettingsFile(ROOT)).terminal, process.cwd(), line, realEnv);
    if (!c || spawnSync(c.plan.program, c.plan.args, { stdio: "ignore" }).status !== 0) die(`no terminal could be opened; run this in yours:\n  ${line}`);
    console.log(`Started ${providerId}/${n} in a new ${terminalName(c.id)} window.`);
    return;
  }

  // J8: a start that reaches several checkouts gets a tree in each (one name), the start tree first.
  const reachBefore = startReach({ project: inProject }, process.cwd(), reachExtra);
  let trees: StartTrees | null = null;
  try {
    if (tree) {
      trees = startTrees(process.cwd(), providerId, { ...(own.base ? { base: own.base } : {}), ...(own.treeName !== undefined ? { name: own.treeName } : {}) }, reachBefore?.reach, { taskFolder: resolveTaskFolder });
      for (const l of trees.lines) console.error(l);
      process.chdir(trees.start.cwd);
    }
  } catch (e) {
    die((e as Error).message);
  }

  // An interactive Claude start is recorded (and gets its id from here); anything else runs untouched.
  const reach = trees ? treeReach(reachBefore, trees) : startReach({ project: inProject }, process.cwd(), reachExtra);
  // The tool reaches them too (Claude, Antigravity: `--add-dir`); with a tree, the reached trees' folders.
  passthrough = [...reachArgs(providerId, reach?.reach ?? [], process.cwd(), passthrough), ...passthrough];
  const rec = providerId === "claude" ? runLaunch(n, passthrough, process.env, reach ?? undefined) : { args: passthrough, writer: null };
  passthrough = rec.args;
  if (wantTmux) {
    if (!tmuxAvailable()) {
      console.log("(--tmux unavailable — tmux not found or Windows; running normally.)");
    } else {
      // Wrap the session in an agent-switch-managed tmux session (recorded so
      // `takeover --in-place` knows this pane is ours to respawn).
      const sess = tmuxSessionName(providerId, n);
      recordManagedSession(sess, { provider: providerId, profile: n });
      const argv = newSessionArgs(sess, p.envVar, configDir(providerId, n), [p.binary, ...passthrough], sessionAgentConfigEnv(providerId, n));
      const res = spawnSync("tmux", argv, { stdio: "inherit" });
      // A detach also returns here while the session runs on: no close reason, the pid file decides.
      rec.writer?.end({});
      process.exit(res.status ?? 1);
    }
  }
  const code = launch(p, n, passthrough);
  // `launch` returns only when the agent itself ended (a killed `run` never gets here): exit 0 is the person quitting it.
  rec.writer?.end({ code, transcript: transcriptOf(rec.writer.base) !== null, ...(code === 0 ? { closedReason: "user" } : {}) });
  process.exit(code);
}

function printProfileLine(providerId: ProviderId, name: string, showLive: boolean): void {
  const mark = activeFor(providerId) === name ? "*" : " ";
  const id = identity(providerId, name) ?? "not logged in";
  let live = "";
  if (showLive && providerId === "claude") {
    const cfg = configDir("claude", name);
    // Loads: every program on the account's login (what the single-load guard counts).
    // Sessions: the ones that run on this account, as `list --json` counts them — a
    // program left over after its session moved on is a load, not a session here.
    const loads = liveSessionPids(cfg).length;
    const sessions = liveSessionsHere(cfg).length;
    const word = sessions === 1 ? "1 live session" : sessions ? `${sessions} live sessions` : "no live session";
    // More than one load on one account is the state the single-load guard
    // exists to prevent, so it is marked rather than blending into the count.
    if (loads > 1) live = `  ⚠️  [loaded ${loads}× — ${word}]`;
    else if (sessions === 1) live = "  [1 live session]";
    else if (loads === 1) live = `  [loaded 1× — ${word}]`;
  }
  console.log(`${mark} ${name.padEnd(16)} ${id}${live}`);
}

export function cmdList(providerId?: ProviderId, json = false): void {
  // An explicit --provider always lists that one; otherwise every provider that
  // is enabled on ANY surface. Gating on the CLI surface alone would silently
  // drop a UI-only provider's profiles (e.g. Antigravity, cli:false/ui:true) —
  // the GUI reads `list --json` for every tab, so it must see them too.
  const cfg = readProviders();
  const providers = providerId ? [providerId] : PROVIDER_IDS.filter((p) => cfg[p].cli || cfg[p].ui);

  if (json) {
    // The GUI IPC contract: the profile list (identity/active/live) — NOT usage.
    // Usage stays behind `status --json` (active profile only, anti-rotation).
    // Codex has no session pid file: count its processes once for all profiles.
    const codexLive = providers.includes("codex") ? codexSessionCounts(listProfiles("codex")) : new Map<string, number>();
    const rows = providers.flatMap((pid) =>
      listProfiles(pid).map((n) => ({
        provider: pid,
        name: n,
        identity: identity(pid, n),
        label: labelFor(pid, n),
        color: colorOf(pid, n),
        disabled: isDisabled(pid, n),
        active: activeFor(pid) === n,
        // Sessions of this account, not every program on its login (a takeover's old terminal runs nothing here).
        liveSessions: pid === "claude" ? liveSessionsHere(configDir("claude", n)).length : pid === "codex" ? (codexLive.get(n) ?? 0) : 0,
        // Claude only: the profile's own agent-config root, null = the shared one.
        ...(pid === "claude" ? { agentConfigRoot: agentConfigRootFor(n) } : {}),
        // The account its stored login names when that is not the pinned one and no rebind explains it.
        ...((runsAs) => (runsAs ? { runsAs } : {}))(foreignStamp(pid, n)),
      })),
    );
    console.log(JSON.stringify(rows, null, 2));
    return;
  }

  let any = false;
  for (const pid of providers) {
    const names = listProfiles(pid);
    if (names.length === 0) continue;
    any = true;
    console.log(`${pid}:`);
    for (const n of names) {
      process.stdout.write("  ");
      printProfileLine(pid, n, true);
    }
  }
  if (!any) console.log("No profiles yet. Create one with: agent-nexus add <name> [--provider codex|antigravity]");
}

export function cmdCurrent(providerId?: ProviderId): void {
  const providers = providerId ? [providerId] : PROVIDER_IDS;
  for (const pid of providers) {
    const active = activeFor(pid);
    if (active && profileExists(pid, active)) {
      const id = identity(pid, active);
      console.log(`${pid}: ${active}${id ? ` (${id})` : ""}`);
    } else if (providerId) {
      console.log(`${pid}: (none — falling back to the default install)`);
    }
  }
}

export function cmdWhoami(providerId: ProviderId, name?: string): void {
  const n = name ?? activeFor(providerId) ?? undefined;
  if (!n) die(`no profile given and none active for ${providerId}`);
  requireProfile(providerId, n, "whoami");
  console.log(identity(providerId, n) ?? "not logged in yet");
}

/**
 * Sign a profile out without removing it (owner, 2026-12-01): only the stored
 * login goes — Claude's Keychain entry and `.credentials.json`, Codex's
 * `auth.json`. The account folder, its settings, sessions, stamp and pin stay,
 * so the next `login` is judged against the account it belongs to. Refused while
 * sessions run on it or a rebind involves it.
 */
export async function cmdLogout(providerId: ProviderId, name?: string, yes = false): Promise<void> {
  const n = requireProfile(providerId, name, "logout");
  if (providerId === "antigravity") die("Antigravity keeps its login in its own keychain under the profile's HOME; sign out in Antigravity itself.");
  const cfg = configDir(providerId, n);
  if (providerId === "claude") {
    const pids = liveSessionPids(cfg);
    if (pids.length > 0) die(`profile "${n}" has live Claude Code sessions (PIDs ${pids.join(", ")}). Close them first; nothing was changed.`);
    const binding = readBinding(cfg);
    if (binding) die(`profile "${n}" serves "${binding.boundToProfile}"'s account through a rebind. End it first: agent-nexus rebind --restore --profile ${n}`);
    const borrower = borrowerOf(n);
    if (borrower) die(`profile "${n}"'s account is lent to "${borrower}" through a rebind. End it first: agent-nexus rebind --restore --profile ${borrower}`);
  }
  const who = identity(providerId, n);
  if (!(await confirmAction(`Sign ${providerId}/${n}${who ? ` (${who})` : ""} out? Its stored login is removed; the account, its settings and sessions stay.`, yes))) {
    console.log("Cancelled — nothing changed.");
    return;
  }
  await withProperLock(cfg, () => {
    if (providerId === "claude") {
      credentials.removeEntry(cfg);
      fs.rmSync(path.join(cfg, ".credentials.json"), { force: true });
    } else fs.rmSync(path.join(provider(providerId).configDirFor(cfg), "auth.json"), { force: true });
  });
  logActivity("settings", `${providerId}/${n}`, "signed out", "user ran `agent-nexus logout`");
  console.log(`Signed ${providerId}/${n} out${who ? ` (${who})` : ""}. Sign in again: agent-nexus login ${n}${providerId === "claude" ? "" : ` --provider ${providerId}`}`);
}

export async function cmdRemove(
  providerId: ProviderId,
  name?: string,
  force = false,
  yes = false,
  deps: { confirm?: (question: string, yes: boolean) => Promise<boolean>; seat?: AgentSeatDeps; lock?: AgentSeatLockDeps } = {},
): Promise<void> {
  const n = requireProfile(providerId, name, "remove");
  if (activeFor(providerId) === n && !force) {
    die(`"${n}" is the active ${providerId} profile. Switch away first or use --force.`);
  }
  if (providerId === "claude") {
    const pids = liveSessionPids(configDir("claude", n));
    if (pids.length > 0 && !force) {
      die(`profile "${n}" has live Claude Code sessions (PIDs ${pids.join(", ")}). Close them or use --force.`);
    }
  }
  // An active rebind keeps both original credentials in two Keychain stash
  // entries. Deleting the profile would orphan them — restore first.
  const binding = providerId === "claude" ? readBinding(configDir("claude", n)) : null;
  if (binding && !force) {
    die(
      `profile "${n}" is rebound to "${binding.boundToProfile}"'s account. Restore it first: ` +
        `agent-nexus rebind --restore --profile ${n} — or use --force to drop the rebind (its stashed credentials are deleted).`,
    );
  }

  // The reverse case: another profile is serving THIS profile's account. Its
  // restore would write into the store of a profile that no longer exists.
  const borrower = providerId === "claude" ? borrowerOf(n) : null;
  if (borrower && !force) {
    die(
      `profile "${n}"'s account is currently borrowed by "${borrower}" (rebind). Restore it first: ` +
        `agent-nexus rebind --restore --profile ${borrower} — or use --force to restore "${borrower}" and then remove "${n}".`,
    );
  }

  const seatDeps = deps.seat ?? defaultAgentSeatDeps(HOME);
  const lockDeps = deps.lock ?? defaultAgentSeatLockDeps;
  const seatTarget = `${n}${providerId === "claude" ? "" : ` --provider ${providerId}`}`;

  // One driver per agent seat (3.3): never delete the folder under a live one.
  // A stale or unreadable lock is refused too (a person clears it with
  // `agent-seat unlock`). After the question the removal takes the seat itself.
  const refuseWhileAgentSeatDriven = () => {
    const agentLock = readAgentSeatLock(profileDir(providerId, n), lockDeps);
    if (agentLock.state === "held" || agentLock.state === "stale") die(agentSeatLockMessage({ ok: false, reason: agentLock.state, holder: agentLock.holder }, `${providerId}/${n}`, seatTarget));
    if (agentLock.state === "malformed") die(agentSeatLockMessage({ ok: false, reason: "malformed" }, `${providerId}/${n}`, seatTarget));
  };
  refuseWhileAgentSeatDriven();

  // Removing the profile folder deletes everything in it: never another
  // account's user seat folder that was pointed in there (any provider).
  // Asked again after the question.
  // Nor a browser's own data (or any linked seat's, this account's included)
  // that is in there or linked into it.
  const refuseWhileHoldingAnotherSeat = () => {
    const seats = accountUserSeats();
    const clash = profileRemovalClash(profileDir(providerId, n), seats, seatDeps);
    if (clash) {
      if (clash.folder === null) die(`${clash.account}'s user seat record cannot be read, so it may name a folder inside "${n}"'s profile folder; nothing was removed. Fix or remove that account's browser seat first.`);
      die(`${clash.account}'s user seat folder ${clash.folder} lies in "${n}"'s profile folder ${profileDir(providerId, n)}; removing the profile would delete it. Nothing was removed. Give ${clash.account} another browser seat first.`);
    }
    const reach = deletionClash(profileDir(providerId, n), seatDeps, seats);
    if (reach) die(`${deletionClashMessage(reach, profileDir(providerId, n))}. Nothing was removed. Unlink or move that browser data first.`);
  };
  refuseWhileHoldingAnotherSeat();

  const who = identity(providerId, n);
  const seatNote = removalNote(readSeatAt(profileDir(providerId, n)), profileDir(providerId, n));
  const agentNote = agentSeatRemovalNote(profileDir(providerId, n));
  if (!(await (deps.confirm ?? confirmAction)(`Remove ${providerId} profile "${n}"${who ? ` (${who})` : ""} and its login?${seatNote ? ` ${seatNote}` : ""}${agentNote ? ` ${agentNote}` : ""} This cannot be undone.`, yes))) {
    console.log("Cancelled — nothing removed.");
    return;
  }
  refuseWhileAgentSeatDriven();
  refuseWhileHoldingAnotherSeat();
  // Take the agent seat for the deletion, so no session can start in it
  // between this last check and the folder going. Not taken: refused.
  const seatHeld = acquireAgentSeatLock(profileDir(providerId, n), { pid: process.pid, session: "account-remove" }, lockDeps);
  if (!seatHeld.ok) die(agentSeatLockMessage(seatHeld, `${providerId}/${n}`, seatTarget));
  const giveSeatBack = () => releaseAgentSeatLock(profileDir(providerId, n), seatHeld.lock);

  // Keychain entries exist only for claude (darwin); codex/antigravity are file-based,
  // so computing a Claude hash for them would be a conceptual no-op — skip it.
  let restoredBorrower: string | null = null;
  if (borrower) {
    try {
      restoredBorrower = await releaseBorrowedAccount(n);
    } catch (e) {
      giveSeatBack();
      die(`could not restore "${borrower}" first, so "${n}" was not removed: ${(e as Error).message}`);
    }
    if (restoredBorrower) logActivity("rebind", `claude/${restoredBorrower}`, `restored own account (was on ${n})`, "user ran `agent-nexus remove --force`");
  }
  if (!holdsAgentSeatLock(profileDir(providerId, n), seatHeld.lock)) die(`"${n}"'s agent seat lock changed hands during the removal; nothing more was removed. Try again: agent-nexus remove ${seatTarget}`);
  const droppedRebind = binding ? discardBinding(n) : false;
  const removedEntry = providerId === "claude" ? credentials.removeEntry(configDir(providerId, n)) : false;
  removeLaunchersFor(providerId, n); // they would start a profile that no longer exists
  // The lock held goes with the folder; a profile folder that is a link loses
  // only the link, so the lock is released where the link pointed.
  let realProfile: string | null = null;
  try {
    realProfile = fs.realpathSync.native(profileDir(providerId, n));
  } catch {
    /* gone already */
  }
  fs.rmSync(profileDir(providerId, n), { recursive: true, force: true });
  if (realProfile) releaseAgentSeatLock(realProfile, seatHeld.lock);
  if (activeFor(providerId) === n) setActive(providerId, null);
  clearLabel(providerId, n); // drop its label so it can't linger as an orphan
  const pruned = pruneMappings(providerId, n);
  forgetProtection(providerId, n);
  renamePoolMember(`${providerId}/${n}`, null);
  logActivity("remove", `${providerId}/${n}`, "profile removed", yes ? "user ran `agent-nexus remove --yes`" : "user ran `agent-nexus remove`");

  console.log(`Removed ${providerId} profile "${n}".`);
  if (agentNote) console.log("Removed its agent seat with it.");
  if (restoredBorrower) console.log(`Restored "${restoredBorrower}" to its own account first (it was borrowing "${n}").`);
  if (droppedRebind) console.log(`Dropped its active rebind (stashed credentials deleted; "${binding!.boundToProfile}" keeps its own login).`);
  if (removedEntry) console.log("Removed its keychain credential entry.");
  if (pruned.length > 0) console.log(`Removed ${pruned.length} directory mapping(s).`);
}

/** Set or clear a profile's label (Work / Personal / Other). */
export function cmdLabel(providerId: ProviderId, name?: string, label?: string): void {
  // The profile need NOT exist yet: a label is independent state keyed by
  // provider/name, and the GUI sets the tag up front while `add` runs the login
  // in a terminal. Requiring the profile here made that set fail (and the GUI
  // swallowed the error), so a new profile's tag was silently lost.
  if (!name) die(`usage: agent-nexus label <profile> [${PROFILE_LABELS.join("|")}|none] [--provider P]`);
  if (label === undefined || label === "none" || label === "clear") {
    setLabel(providerId, name, null);
    console.log(`Cleared label for ${providerId}/${name}.`);
    return;
  }
  if (!isProfileLabel(label)) {
    die(`invalid label "${label}" (choose: ${PROFILE_LABELS.join(", ")}, or "none" to clear)`);
  }
  setLabel(providerId, name, label);
  console.log(`Labeled ${providerId}/${name} as ${label}.`);
}

/** Disable keeps a profile (login, history, settings) but takes it out of every
 *  pick: no active slot, no pool or folder rule, no background polling. */
/** `mark-shared <name> [--off]`: mark (or unmark) a profile as sharing the
 *  default install's login — for imports made before `import` set the mark. */
export function cmdMarkShared(providerId: ProviderId, name: string | undefined, off: boolean): void {
  const n = requireProfile(providerId, name, "mark-shared");
  setSharesDefaultLogin(providerId, n, !off);
  console.log(
    off
      ? `${providerId}/${n} no longer counts as sharing the default install's login.`
      : `${providerId}/${n} now counts as sharing the default install's login: agent-nexus never refreshes it and never starts it by balancing. \`agent-nexus login ${n}\` gives it its own login.`,
  );
}

/** `agent-config-root <name> [own|global|status] [--json]`: which agent-config
 *  root a Claude profile's sessions and the GUI's settings server use. Only the
 *  marker changes; config and keys are never copied or deleted. */
export function cmdAgentConfigRoot(providerId: ProviderId, name: string | undefined, mode: string | undefined, json: boolean): void {
  if (providerId !== "claude") die("agent-config-root applies to Claude profiles only");
  if (mode !== undefined && mode !== "own" && mode !== "global" && mode !== "status") die("usage: agent-nexus agent-config-root <name> [own|global|status] [--json]");
  const n = requireProfile(providerId, name, "agent-config-root");
  if (mode === "own" || mode === "global") setOwnAgentConfigRoot(n, mode === "own");
  const own = agentConfigRootFor(n);
  if (json) return void console.log(JSON.stringify({ provider: providerId, name: n, root: own ? "own" : "global", path: own }, null, 2));
  console.log(
    own
      ? `claude/${n} uses its own agent-config settings: ${own}. New sessions of it and the GUI's settings window read them; running sessions keep the settings they started with.`
      : `claude/${n} uses the shared agent-config settings. New sessions of it and the GUI's settings window read them; running sessions keep the settings they started with.`,
  );
}

export function cmdDisable(providerId: ProviderId, name: string | undefined, disabled: boolean): void {
  const n = requireProfile(providerId, name, disabled ? "disable" : "enable");
  const wasActive = activeFor(providerId) === n;
  setDisabled(providerId, n, disabled);
  if (!disabled) return void console.log(`Turned ${providerId}/${n} back on.`);
  console.log(`Disabled ${providerId}/${n}. Nothing was deleted; \`agent-nexus enable ${n}\` turns it back on.`);
  if (wasActive) console.log(`It was the active ${providerId} profile — new sessions now use the default login until you pick another.`);
}

export { isSourceCheckoutCli };

/**
 * Make this CLI the one terminals and the background service use: the shell
 * wrapper reads <home>/active-cli, and a service installed from the other CLI
 * is re-installed onto this one. An uninstalled service stays so.
 *
 * Every app runs it on start with `auto`. A source-checkout build then claims
 * nothing: launching a dev GUI must not move the everyday terminals and the
 * service onto code that is half-built, gets rebuilt under them, or is deleted
 * with its worktree. Without `auto` it is a deliberate switch and always runs.
 */
export function cmdActivate(json: boolean, auto = false): void {
  // The CLI entry point (dist/index.js), not this module in dist/commands/.
  const cli = fs.realpathSync(fileURLToPath(new URL("../index.js", import.meta.url)));
  if (auto && isSourceCheckoutCli(cli)) {
    let active: string | null = null;
    try {
      active = fs.readFileSync(path.join(ROOT, "active-cli"), "utf8").trim() || null;
    } catch {
      /* never activated */
    }
    if (json) return void console.log(JSON.stringify({ cli, service: "skipped", skipped: "source-checkout", active }));
    console.log(`Left terminals and the service alone: ${cli} is a source checkout.`);
    console.log("Run `agent-nexus activate` from it to switch on purpose.");
    return;
  }
  // A source checkout's start-up claim above claims nothing, so it is not refused.
  guardInstall();
  ensureRoot();
  claimOwner(ROOT, cli);
  fs.writeFileSync(path.join(ROOT, "active-cli"), `${cli}\n`, { mode: 0o600 });
  const before = serviceTarget();
  if (before === "other-cli") serviceInstall(() => {});
  const service = before === "other-cli" ? "repointed" : before === "this-cli" ? "unchanged" : "not-installed";
  if (json) return void console.log(JSON.stringify({ cli, service }));
  console.log(`Terminals now use ${cli}.`);
  if (service === "repointed") console.log("The background service was moved onto it.");
  if (service === "not-installed") console.log("The background service isn't installed (agent-nexus service install).");
}

export function cmdColor(providerId: ProviderId, name?: string, color?: string): void {
  // Like a label, independent state keyed by provider/name: the GUI picks the
  // colour before `add` has created the profile.
  if (!name) die(`usage: agent-nexus color <profile> [${PROFILE_COLORS.join("|")}|none] [--provider P]`);
  if (color === undefined || color === "none" || color === "clear") {
    setColor(providerId, name, null);
    console.log(`Cleared the colour of ${providerId}/${name}.`);
    return;
  }
  if (!isProfileColor(color)) die(`invalid colour "${color}" (choose: ${PROFILE_COLORS.join(", ")}, or "none" to clear)`);
  setColor(providerId, name, color);
  console.log(`Coloured ${providerId}/${name} ${color}.`);
}

/** Enable/disable opt-in near-limit notifications (notify + suggest, never an
 *  automatic switch), or show the current setting. */
/** Rename a profile (move its config dir + carry active/label/mappings). */
export function cmdRename(providerId: ProviderId, from?: string, to?: string): void {
  const n = requireProfile(providerId, from, "rename");
  if (!to) die("usage: agent-nexus rename <old> <new> [--provider P]");
  if (!/^[A-Za-z0-9._-]+$/.test(to)) {
    die("new name may contain only letters, numbers, dots, dashes and underscores.");
  }
  if (to === n) return; // no-op
  refuseSecrets("profile-dir", to);
  if (profileExists(providerId, to)) die(`profile "${to}" already exists for ${providerId}.`);
  if (providerId === "claude") {
    const pids = liveSessionPids(configDir("claude", n));
    if (pids.length > 0) die(`profile "${n}" has live Claude sessions (PIDs ${pids.join(", ")}). Close them first.`);
  }
  try {
    renameProfile(providerId, n, to);
  } catch (err: any) {
    die(String(err?.message ?? err));
  }
  for (const m of mappingRows()) {
    if (m.provider === providerId && m.name === n) setMapping(m.path, providerId, to);
  }
  for (const m of remoteRows()) {
    if (m.provider === providerId && m.name === n) setRemoteMapping(m.remote, providerId, to);
  }
  renameProtection(providerId, n, to);
  renamePoolMember(`${providerId}/${n}`, `${providerId}/${to}`);
  renameLaunchersFor(providerId, n, to);
  console.log(`Renamed ${providerId} profile "${n}" → "${to}".`);
}
