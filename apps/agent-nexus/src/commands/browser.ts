/**
 * `agent-nexus browser open|list|link|unlink|new-folder` — an account's
 * browser seat (road-to-a-browser-that-opens-as-the-account). Opening starts
 * the user's own browser as the account; nothing here reads a cookie or
 * drives the browser (contract: docs/contracts/browser-seat.md).
 */

import * as fs from "node:fs";
import { spawn } from "node:child_process";

import { HOME, die, listProfiles, profileDir, requireProfile } from "../profiles.js";
import { allProviders, type ProviderId } from "../providers.js";
import { defaultBrowserDeps, isIsolatable, listBrowsers, nativeProfiles, type NativeProfile } from "../browsers.js";
import {
  PLAYWRIGHT_BRAND,
  ownFolderPath,
  planLink,
  planOpen,
  readSeatAt,
  refusalMessage,
  seatFileIn,
  seatOf,
  seatProblems,
  settleBrand,
  writeSeatAt,
  type OwnFolderSeat,
  type Seat,
  type SeatRow,
  webUrl,
} from "../browser-seat.js";
import { confirmAction, logActivity } from "./shared.js";

type Flags = Record<string, string | boolean>;

const flagFor = (p: ProviderId) => (p === "claude" ? "" : ` --provider ${p}`);

function readOrNull(p: string): string | null {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

function allSeatRows(): SeatRow[] {
  return allProviders().flatMap((p) => listProfiles(p.id).map((name) => ({ provider: p.id, name, seat: seatOf(p.id, name) })));
}

export async function cmdBrowser(providerId: ProviderId, sub: string | undefined, positional: string[], flags: Flags): Promise<void> {
  switch (sub) {
    case "open":
      return cmdBrowserOpen(providerId, positional[0], positional[1], flags);
    case "list":
    case "ls":
      return cmdBrowserList(!!flags.json);
    case "link":
      return cmdBrowserLink(providerId, positional[0], positional[1], positional[2]);
    case "unlink":
      return cmdBrowserUnlink(providerId, positional[0]);
    case "new-folder":
      return cmdBrowserNewFolder(providerId, positional[0], flags);
    case "agent-seat":
      return (await import("./browser-agent-seat.js")).cmdBrowserAgentSeat(providerId, positional[0], positional.slice(1), flags);
    case "tool-entry":
      return (await import("./browser-tool-entry.js")).cmdBrowserToolEntry(providerId, positional[0], flags);
    default:
      die("usage: agent-nexus browser open <account> [url] [--usage] [--new-window] [--browser B] [--provider P] | list [--json] | link <account> <browser> <profile-directory> | unlink <account> | new-folder <account> [--browser B] [--yes] | agent-seat new|show|remove|unlock|open|origins … | tool-entry <account> [--leg public|signed-in] [--json] | tool-entry --public-leg off|<tool>|status");
  }
}

/** Open the account's seat. A seat that cannot open is refused with its fix — never the browser's default profile (constraint 7).
 *  `shown` replaces the URL in the output, for a URL that must not be printed (the login mail's link). */
export async function cmdBrowserOpen(providerId: ProviderId, name: string | undefined, url: string | undefined, flags: Flags, shown?: string): Promise<void> {
  const n = requireProfile(providerId, name, "browser open");
  if (process.platform === "win32") die("browser open is not supported on Windows yet.");
  if (url !== undefined && !/^https?:\/\//.test(url)) die(`not an http(s) URL: ${shown ?? url}`);
  const dir = profileDir(providerId, n);
  const seat = readSeatAt(dir);
  const target = url ?? webUrl(providerId, !!flags.usage);
  const plan = planOpen({
    seat,
    profileDir: dir,
    url: target,
    newWindow: !!flags["new-window"],
    override: typeof flags.browser === "string" ? flags.browser : undefined,
    lastResort: true,
    deps: defaultBrowserDeps(HOME),
  });
  if (!plan.ok) die(refusalMessage(plan.refusal, `${providerId}/${n}`, `${n}${flagFor(providerId)}`));
  if (plan.note) console.log(`Note: ${plan.note}`);
  if (plan.createFolder) fs.mkdirSync(plan.createFolder, { recursive: true, mode: 0o700 });
  if (plan.settle) settleBrand(dir, seat?.kind === "own-folder" ? seat : null, plan.settle);
  const witness = seat && seat.kind !== "none" ? seat.witness : null;
  if (!witness && !plan.note) console.log(`${providerId}/${n} has not signed in through this browser yet; sign in once there and it stays.`);
  if (plan.plan.command === PLAYWRIGHT_BRAND) {
    console.log("No Chrome, Brave, Edge, Vivaldi or Chromium is installed; opening Playwright's Chromium with this account's own folder.");
    return playwrightOpen(plan.plan.args[0]!, plan.plan.args[1]!);
  }
  const child = spawn(plan.plan.command, plan.plan.args, { detached: true, stdio: "ignore" });
  child.on("error", (e) => die(`could not start ${plan.browser}: ${e.message}`));
  child.unref();
  console.log(`Opened ${shown ?? target} as ${providerId}/${n} in ${plan.browser}.`);
}

/** Playwright's Chromium with the account's own folder: the last resort (DP-b). */
async function playwrightOpen(userDataDir: string, url: string): Promise<void> {
  let chromium: any;
  try {
    const mod: string = "playwright"; // non-literal so tsc doesn't require the package
    ({ chromium } = (await import(mod)) as any);
  } catch {
    die("playwright is not installed. Install Chrome, Brave, Edge, Vivaldi or Chromium, or run:\n  npm install playwright && npx playwright install chromium");
  }
  let context: any;
  try {
    context = await chromium.launchPersistentContext(userDataDir, { headless: false, viewport: null, args: ["--start-maximized"] });
  } catch (err: any) {
    die(
      `failed to launch a browser: ${err?.message ?? err}\n` +
        "On a headless Linux host there is no display to open — run this from a\n" +
        "desktop session, or ensure Chromium is installed: `npx playwright install chromium`.",
    );
  }
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(url);
  await new Promise<void>((resolve) => context.on("close", resolve));
}

function describeSeat(seat: Seat | null, dir: string): string {
  if (!seat) return "no seat (first open makes its own folder)";
  const w = seat.kind !== "none" && seat.witness ? `, signed in as ${seat.witness.account} (${seat.witness.at.slice(0, 10)})` : ", not signed in through it yet";
  switch (seat.kind) {
    case "own-folder":
      return `own folder ${ownFolderPath(dir, seat)} in ${seat.browser ?? seat.createdBy ?? "a browser not settled yet"}${seat.adopted ? " (adopted)" : ""}${w}`;
    case "linked":
      return `${seat.browser} profile "${seat.profileName ?? seat.profileDirectory}"${seat.profileEmail ? ` <${seat.profileEmail}>` : ""}${w}`;
    case "agent-browser":
      return `Agent Browser profile ${seat.profile} (not supported yet)`;
    case "none":
      return "none";
  }
}

export function cmdBrowserList(json: boolean): void {
  const deps = defaultBrowserDeps(HOME);
  const seats = allSeatRows().map((r) => {
    const dir = profileDir(r.provider, r.name);
    return { ...r, problems: r.seat ? seatProblems(r.seat, dir, deps) : [], dir };
  });
  const browsers = listBrowsers(deps).map((b) => ({
    ...b,
    opens: b.isolatable ? "own folder or a native profile" : "opens, cannot choose a profile",
    profiles: b.isolatable ? (nativeProfiles(b.id, { platform: deps.platform, home: deps.home, read: readOrNull }) ?? []) : ([] as NativeProfile[]),
  }));
  if (json) {
    const out = { seats: seats.map(({ provider, name, seat, problems }) => ({ provider, name, seat, problems })), browsers };
    return void console.log(JSON.stringify(out, null, 2));
  }
  console.log("Seats:");
  if (seats.length === 0) console.log("  (no accounts)");
  for (const s of seats) {
    console.log(`  ${`${s.provider}/${s.name}`.padEnd(28)} ${describeSeat(s.seat, s.dir)}`);
    for (const p of s.problems) console.log(`    ! ${refusalMessage(p, `${s.provider}/${s.name}`, `${s.name}${flagFor(s.provider)}`)}`);
  }
  console.log("\nBrowsers:");
  if (browsers.length === 0) console.log("  No supported browsers found.");
  for (const b of browsers) {
    console.log(`  ${b.id.padEnd(16)} ${b.name} — ${b.opens}`);
    for (const p of b.profiles) console.log(`    ${p.directory.padEnd(14)} ${p.name}${p.email ? ` <${p.email}>` : ""}`);
  }
  console.log("\nBrowser data separation is a convenience, not a security boundary.");
}

export function cmdBrowserLink(providerId: ProviderId, name: string | undefined, browser: string | undefined, profileDirectory: string | undefined): void {
  if (!browser || !profileDirectory) die(`usage: agent-nexus browser link <account> <browser> <profile-directory>${flagFor(providerId)}  (see agent-nexus browser list)`);
  const n = requireProfile(providerId, name, "browser link");
  const r = planLink(allSeatRows(), providerId, n, browser, profileDirectory, { ...defaultBrowserDeps(HOME), read: readOrNull });
  if (!r.ok) die(r.error);
  writeSeatAt(profileDir(providerId, n), r.seat);
  logActivity("settings", `${providerId}/${n}`, `linked to ${browser} profile ${profileDirectory}`, "user ran `agent-nexus browser link`");
  console.log(`${providerId}/${n} now opens in ${browser} profile "${r.seat.profileName}"${r.seat.profileEmail ? ` <${r.seat.profileEmail}>` : ""}. That profile stays yours: agent-nexus never writes or deletes it.`);
}

export function cmdBrowserUnlink(providerId: ProviderId, name: string | undefined): void {
  const n = requireProfile(providerId, name, "browser unlink");
  const dir = profileDir(providerId, n);
  const seat = readSeatAt(dir);
  if (seat?.kind !== "linked") return void console.log(`${providerId}/${n} is not linked to a browser profile; nothing changed.`);
  fs.rmSync(seatFileIn(dir), { force: true });
  logActivity("settings", `${providerId}/${n}`, `unlinked from ${seat.browser} profile ${seat.profileDirectory}`, "user ran `agent-nexus browser unlink`");
  const after = readSeatAt(dir);
  console.log(`${providerId}/${n} is no longer linked to ${seat.browser} profile "${seat.profileName ?? seat.profileDirectory}" (left as it was). ${after ? "It opens in its own folder again." : "Its next open makes its own folder."}`);
}

/** A fresh own folder, e.g. for another brand (constraint 4). An old own folder is deleted only after asking. */
export async function cmdBrowserNewFolder(providerId: ProviderId, name: string | undefined, flags: Flags): Promise<void> {
  const n = requireProfile(providerId, name, "browser new-folder");
  const brand = typeof flags.browser === "string" ? flags.browser : null;
  if (brand && !isIsolatable(brand)) die(`${brand} cannot keep a folder of its own; pick chrome, chrome-canary, chromium, brave, edge or vivaldi.`);
  const dir = profileDir(providerId, n);
  const seat = readSeatAt(dir);
  const fresh: OwnFolderSeat = { kind: "own-folder", browser: brand, path: "browser", createdBy: null, witness: null };
  const folder = ownFolderPath(dir, fresh);
  if (fs.existsSync(folder)) {
    if (!(await confirmAction(`Delete ${providerId}/${n}'s own browser folder ${folder} and the web sign-in in it?`, !!flags.yes))) {
      console.log("Cancelled — nothing changed.");
      return;
    }
    fs.rmSync(folder, { recursive: true, force: true });
  }
  writeSeatAt(dir, fresh);
  logActivity("settings", `${providerId}/${n}`, `new own folder${brand ? ` for ${brand}` : ""}`, "user ran `agent-nexus browser new-folder`");
  const was = seat?.kind === "linked" ? ` Its linked ${seat.browser} profile is left as it was.` : "";
  console.log(`${providerId}/${n} has a new own browser folder; the next open settles its browser${brand ? ` (${brand})` : ""}. Sign in there once.${was}`);
}
