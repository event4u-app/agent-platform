import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

process.env.AGENT_SWITCH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "asn-other-"));
const O = await import("../src/other-product.js");

type Answer = { status: number; stdout: string } | null;

/** A machine made of a file table and tool answers; nothing real is read. */
function machine(platform: NodeJS.Platform, home: string, opts: { files?: Record<string, string | Error>; runs?: Record<string, Answer>; env?: Record<string, string> } = {}) {
  const files = opts.files ?? {};
  const P = platform === "win32" ? path.win32 : path.posix;
  const dirs = new Set<string>();
  for (const f of Object.keys(files)) for (let d = P.dirname(f); d !== P.dirname(d); d = P.dirname(d)) dirs.add(d);
  const calls: string[] = [];
  const env: import("../src/other-product.js").ProbeEnv = {
    platform,
    home,
    stateRoot: P.join(home, ".agent-switch"),
    env: opts.env ?? {},
    sys: (p) => p,
    read: (f) => {
      const v = files[f];
      if (v instanceof Error) throw v;
      return v ?? null;
    },
    exists: (p) => p in files || dirs.has(p),
    list: (d) => [...new Set(Object.keys(files).concat([...dirs]).filter((f) => P.dirname(f) === d).map((f) => P.basename(f)))],
    run: (cmd, args) => {
      const key = [cmd, ...args].join(" ");
      calls.push(key);
      return key in (opts.runs ?? {}) ? opts.runs![key] : { status: 1, stdout: "" };
    },
  };
  return { env, calls };
}

const pkg = (name: string) => JSON.stringify({ name, version: "1.0.0" });
const denied = Object.assign(new Error("EACCES"), { code: "EACCES" });

function plist(label: string, args: string[]): string {
  return `<?xml version="1.0"?><plist><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array>${args.map((a) => `<string>${a}</string>`).join("")}</array></dict></plist>`;
}

const MAC = "/Users/u";
const OTHER_DIR = "/opt/homebrew/lib/node_modules/@event4u/agent-switch";
const otherCli = { [`${OTHER_DIR}/package.json`]: pkg(O.SWITCH.npm), [`${OTHER_DIR}/dist/index.js`]: "", "/opt/homebrew/bin/node": "" };
/** npm links a global package's command into `<prefix>/bin`. */
const onPath = { PATH: "/usr/bin:/opt/homebrew/bin" };
const brewBin = { "/opt/homebrew/bin/agent-nexus": "" };

test("a clean machine has no trace of Agent Switch on any system", () => {
  for (const platform of ["darwin", "linux", "win32"] as const) {
    const { env } = machine(platform, platform === "win32" ? "C:\\Users\\u" : "/home/u");
    assert.deepEqual(O.findProduct(env), []);
    assert.equal(O.refusal([]), null);
  }
});

test("npm: the Switch package under the prefix of an agent-nexus command on PATH is found by its package name", () => {
  const { env } = machine("darwin", MAC, { env: onPath, files: { ...otherCli, ...brewBin } });
  const found = O.findProduct(env);
  assert.deepEqual(found.map((f) => [f.state, f.where]), [["installed", OTHER_DIR]]);
  const msg = O.refusal(found)!;
  assert.match(msg, /Agent Switch is installed/);
  assert.match(msg, /npm uninstall -g @event4u\/agent-switch/);
  assert.match(msg, /Nothing was changed/);
  assert.match(msg, /Do not run `agent-switch uninstall`/, "the documented uninstall deletes the shared folder with every account");
  assert.doesNotMatch(msg, /keeps your accounts/);
});

test("npm: a Switch without the bridge is told to update, since it would run its own service", () => {
  const { env } = machine("darwin", MAC, { env: onPath, files: { ...otherCli, ...brewBin } });
  const msg = O.refusal(O.findProduct(env))!;
  assert.match(msg, /does not pass its commands on to Agent Nexus/);
  assert.match(msg, /npm install -g @event4u\/agent-switch@latest/);
});

test("npm: a Switch that passes its commands on to Nexus blocks nothing, also beside its service and app", () => {
  const plistFile = `${MAC}/Library/LaunchAgents/com.event4u.agent-switch.plist`;
  const args = ["/opt/homebrew/bin/node", `${OTHER_DIR}/dist/index.js`, "service", "run"];
  const files = { ...otherCli, ...brewBin, [`${OTHER_DIR}/${O.BRIDGE_FILE.join("/")}`]: "", [plistFile]: plist("com.event4u.agent-switch", args) };
  const { env } = machine("darwin", MAC, { env: onPath, files });
  const found = O.findProduct(env);
  assert.equal(found.find((f) => f.what.startsWith("npm package"))?.bridge, true);
  assert.ok(found.some((f) => f.what.startsWith("background service")), "the service is still found");
  assert.equal(O.refusal(found), null);
  assert.deepEqual(O.leftoverNotes(found), ["note: Agent Switch is installed too; it passes its commands on to Agent Nexus, which does the switching."]);

  const win = machine("win32", "C:\\Users\\u", { files: { "C:\\Users\\u\\.npmrc": "prefix=C:\\npm\n", "C:\\npm\\node_modules\\@event4u\\agent-switch\\package.json": pkg(O.SWITCH.npm), "C:\\npm\\node_modules\\@event4u\\agent-switch\\dist\\nexus-bridge.js": "" } });
  assert.equal(O.refusal(O.findProduct(win.env)), null, "the bridge file is found in Windows spelling too");
});

test("npm: an older Switch under another prefix still blocks beside a bridged one", () => {
  const nvm = `${MAC}/.nvm/versions/node/v20/lib/node_modules/@event4u/agent-switch`;
  const files = { ...otherCli, ...brewBin, [`${OTHER_DIR}/${O.BRIDGE_FILE.join("/")}`]: "", [`${nvm}/package.json`]: pkg(O.SWITCH.npm) };
  const msg = O.refusal(O.findProduct(machine("darwin", MAC, { env: onPath, files }).env));
  assert.ok(msg && msg.includes(nvm), "the old package is named");
  assert.ok(!msg!.includes(`: ${OTHER_DIR}\n`), "the bridged one is not");
});

test("npm: with AGENT_SWITCH_BRIDGE=off a bridged Switch keeps its commands, so it blocks", () => {
  const files = { ...otherCli, ...brewBin, [`${OTHER_DIR}/${O.BRIDGE_FILE.join("/")}`]: "" };
  const found = O.findProduct(machine("darwin", MAC, { env: { ...onPath, AGENT_SWITCH_BRIDGE: "off" }, files }).env);
  assert.equal(found[0].bridge, undefined);
  assert.match(O.refusal(found)!, /does not pass its commands on/);
});

test("npm: a prefix from ~/.npmrc is searched, on Windows under node_modules directly", () => {
  const { env } = machine("darwin", MAC, { files: { [`${MAC}/.npmrc`]: "prefix=~/.npm-global\n", [`${MAC}/.npm-global/lib/node_modules/@event4u/agent-switch/package.json`]: pkg(O.SWITCH.npm) } });
  assert.equal(O.findProduct(env)[0]?.state, "installed");
  const win = machine("win32", "C:\\Users\\u", { files: { "C:\\Users\\u\\.npmrc": "prefix=C:\\npm\n", "C:\\npm\\node_modules\\@event4u\\agent-switch\\package.json": pkg(O.SWITCH.npm) } });
  assert.equal(O.findProduct(win.env)[0]?.state, "installed");
});

test("npm: a folder with another package name is not Agent Switch; an unreadable one blocks", () => {
  const other = machine("linux", "/home/u", { env: { PATH: "/usr/bin" }, files: { "/usr/bin/agent-nexus": "", "/usr/lib/node_modules/@event4u/agent-switch/package.json": pkg("something-else") } });
  assert.deepEqual(O.findProduct(other.env), []);
  const locked = machine("linux", "/home/u", { env: { PATH: "/usr/bin" }, files: { "/usr/bin/agent-nexus": "", "/usr/lib/node_modules/@event4u/agent-switch/package.json": denied } });
  const found = O.findProduct(locked.env);
  assert.equal(found[0].state, "unreadable");
  assert.match(O.refusal(found)!, /could not be read/);
});

const switchAt = (root: string, P = path.posix) => ({ [P.join(root, "@event4u", "agent-switch", "package.json")]: pkg(O.SWITCH.npm) });

test("npm: global folders of every package manager and Node version manager are searched", () => {
  const cases: [string, Record<string, string>, Record<string, string | Error>, Record<string, Answer>?][] = [
    ["NPM_CONFIG_PREFIX", { NPM_CONFIG_PREFIX: "/opt/npm" }, switchAt("/opt/npm/lib/node_modules")],
    ["npm_config_prefix", { npm_config_prefix: "/opt/npm" }, switchAt("/opt/npm/lib/node_modules")],
    ["npm root -g", {}, switchAt("/etc-prefix/lib/node_modules"), { "npm root -g": { status: 0, stdout: "/etc-prefix/lib/node_modules\n" } }],
    ["another nvm version", {}, switchAt(`${MAC}/.nvm/versions/node/v18.20.0/lib/node_modules`)],
    ["NVM_DIR", { NVM_DIR: "/srv/nvm" }, switchAt("/srv/nvm/versions/node/v22.1.0/lib/node_modules")],
    ["fnm", {}, switchAt(`${MAC}/.local/share/fnm/node-versions/v20.0.0/installation/lib/node_modules`)],
    ["fnm on macOS", {}, switchAt(`${MAC}/Library/Application Support/fnm/node-versions/v20.0.0/installation/lib/node_modules`)],
    ["volta", {}, switchAt(`${MAC}/.volta/tools/image/packages/@event4u/agent-switch/lib/node_modules`)],
    ["pnpm", { PNPM_HOME: `${MAC}/Library/pnpm` }, switchAt(`${MAC}/Library/pnpm/global/5/node_modules`)],
    ["bun", {}, switchAt(`${MAC}/.bun/install/global/node_modules`)],
    ["yarn", {}, switchAt(`${MAC}/.config/yarn/global/node_modules`)],
  ];
  for (const [what, vars, files, runs] of cases) {
    const { env } = machine("darwin", MAC, { env: vars, files, runs });
    assert.equal(O.findProduct(env)[0]?.state, "installed", what);
  }
  const win = machine("win32", "C:\\Users\\u", { env: { PATH: "C:\\Windows;C:\\Users\\u\\AppData\\Roaming\\npm" }, files: { "C:\\Users\\u\\AppData\\Roaming\\npm\\agent-nexus.cmd": "", ...switchAt("C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules", path.win32) } });
  assert.equal(O.findProduct(win.env)[0]?.state, "installed", "Windows: npm links commands into the prefix itself");
});

test("npm: on Windows the global folder is asked through the shell, where npm is a script", () => {
  const root = "D:\\npm-global\\node_modules";
  const { env } = machine("win32", "C:\\Users\\u", { files: switchAt(root, path.win32), runs: { "npm root -g": { status: 0, stdout: `${root}\r\n` } } });
  assert.equal(O.findProduct(env)[0]?.state, "installed");
});

test("npm: a project's own node_modules is not a global folder, even with its .bin on PATH", () => {
  const { env } = machine("darwin", MAC, {
    env: { PATH: "/work/app/node_modules/.bin:/usr/bin" },
    files: { "/work/app/node_modules/.bin/agent-nexus": "", ...switchAt("/work/app/node_modules") },
  });
  assert.deepEqual(O.findProduct(env), []);
});

test("Windows service: a command Task Scheduler keeps in quotes is still read", () => {
  const xml = `<Task><Actions><Exec><Command>"C:\\nodejs\\node.exe"</Command><Arguments>"C:\\npm\\node_modules\\@event4u\\agent-switch\\dist\\index.js" "service" "run"</Arguments></Exec></Actions></Task>`;
  const files = { "C:\\nodejs\\node.exe": "", "C:\\npm\\node_modules\\@event4u\\agent-switch\\dist\\index.js": "", "C:\\npm\\node_modules\\@event4u\\agent-switch\\package.json": pkg(O.SWITCH.npm) };
  const { env } = machine("win32", "C:\\Users\\u", { files, runs: { "schtasks /query /tn com.event4u.agent-switch /xml": { status: 0, stdout: xml } } });
  assert.deepEqual(O.findProduct(env).map((f) => f.state), ["installed"]);
  const spaced = xml.replace(`"C:\\nodejs\\node.exe"`, "C:\\Program Files\\nodejs\\node.exe");
  const unquoted = machine("win32", "C:\\Users\\u", { files: { ...files, "C:\\Program Files\\nodejs\\node.exe": "" }, runs: { "schtasks /query /tn com.event4u.agent-switch /xml": { status: 0, stdout: spaced } } });
  assert.deepEqual(O.findProduct(unquoted.env).map((f) => f.state), ["installed"], "an unquoted program path with spaces stays one path");
});

test("a cached copy of the other app alone is a leftover; beside another trace it blocks", () => {
  const appImage = "/home/u/.agent-switch/gui/2.12.0/agent-switch.AppImage";
  const alone = O.findProduct(machine("linux", "/home/u", { files: { [appImage]: "" } }).env);
  assert.equal(O.refusal(alone), null, "a user who moved to this product is not locked out by the old cache");
  assert.match(O.leftoverNotes(alone)[0], /cached copy/);
  assert.ok(O.leftoverNotes(alone)[0].includes("/home/u/.agent-switch/gui/2.12.0"));
  const unit = "/home/u/.config/systemd/user/agent-switch.service";
  const cli = { "/usr/bin/node": "", "/n/dist/index.js": "", "/n/package.json": pkg(O.SWITCH.npm) };
  const both = O.findProduct(machine("linux", "/home/u", { files: { [appImage]: "", ...cli, [unit]: "[Service]\nExecStart=/usr/bin/node /n/dist/index.js service run\n" } }).env);
  assert.match(O.refusal(both)!, /agent-switch\.AppImage/);
});

test("the test seam needs the runner's marker: the variable alone changes nothing", () => {
  assert.equal(O.probeRoot({ AGENT_PLATFORM_PROBE_ROOT: "/tmp/x" }, () => false), null);
  assert.equal(O.probeRoot({ AGENT_PLATFORM_PROBE_ROOT: "/tmp/x" }, (p) => p === path.join("/tmp/x", O.PROBE_MARKER)), "/tmp/x");
  assert.equal(O.probeRoot({}, () => true), null);
});

test("macOS service: a LaunchAgent running the Switch CLI blocks; one whose program is gone is a note", () => {
  const file = `${MAC}/Library/LaunchAgents/com.event4u.agent-switch.plist`;
  const args = ["/opt/homebrew/bin/node", `${OTHER_DIR}/dist/index.js`, "service", "run"];
  const live = machine("darwin", MAC, { files: { ...otherCli, [file]: plist("com.event4u.agent-switch", args) } });
  assert.deepEqual(O.findProduct(live.env).map((f) => [f.what, f.state]), [["background service com.event4u.agent-switch", "installed"]]);

  const stale = machine("darwin", MAC, { files: { [file]: plist("com.event4u.agent-switch", args) } });
  const found = O.findProduct(stale.env);
  assert.equal(found[0].state, "stale");
  assert.equal(O.refusal(found), null, "a leftover that cannot run blocks nothing");
  assert.match(O.leftoverNotes(found)[0], /launchctl unload/);
});

test("macOS service: the file name alone is not enough", () => {
  const file = `${MAC}/Library/LaunchAgents/com.event4u.agent-switch.plist`;
  const foreignLabel = machine("darwin", MAC, { files: { ...otherCli, [file]: plist("com.example.other", ["/opt/homebrew/bin/node", `${OTHER_DIR}/dist/index.js`, "service", "run"]) } });
  assert.deepEqual(O.findProduct(foreignLabel.env), []);
  const foreignProgram = machine("darwin", MAC, { files: { [file]: plist("com.event4u.agent-switch", ["/bin/sleep", "10"]) } });
  assert.deepEqual(O.findProduct(foreignProgram.env), []);
  const nexusCli = machine("darwin", MAC, {
    files: { [file]: plist("com.event4u.agent-switch", ["/n", "/s/dist/index.js", "service", "run"]), "/n": "", "/s/dist/index.js": "", "/s/package.json": pkg("@event4u/agent-nexus") },
  });
  assert.deepEqual(O.findProduct(nexusCli.env), [], "a service running Nexus's own CLI is not Agent Switch");
});

test("macOS service: a loaded label without a file is read from launchctl", () => {
  const out = `{\n\t"Label" = "com.event4u.agent-switch";\n\t"ProgramArguments" = (\n\t\t"/opt/homebrew/bin/node";\n\t\t"${OTHER_DIR}/dist/index.js";\n\t\t"service";\n\t\t"run";\n\t);\n};`;
  const { env } = machine("darwin", MAC, { files: otherCli, runs: { "launchctl list com.event4u.agent-switch": { status: 0, stdout: out } } });
  assert.equal(O.findProduct(env)[0]?.state, "installed");
});

test("a tool that does not answer is no evidence", () => {
  const { env } = machine("darwin", MAC, { runs: { "launchctl list com.event4u.agent-switch": null } });
  assert.deepEqual(O.findProduct(env), []);
  const win = machine("win32", "C:\\Users\\u", { runs: { "schtasks /query /tn com.event4u.agent-switch /xml": null } });
  assert.deepEqual(O.findProduct(win.env), []);
});

test("Linux service: a user unit running the Switch CLI blocks, under XDG_CONFIG_HOME too", () => {
  const exec = `ExecStart=/usr/bin/node /usr/lib/node_modules/@event4u/agent-switch/dist/index.js service run\n`;
  const cli = { "/usr/bin/node": "", "/usr/lib/node_modules/@event4u/agent-switch/dist/index.js": "", "/usr/lib/node_modules/@event4u/agent-switch/package.json": pkg(O.SWITCH.npm) };
  const plain = machine("linux", "/home/u", { files: { ...cli, "/home/u/.config/systemd/user/agent-switch.service": `[Service]\n${exec}` } });
  assert.deepEqual(O.findProduct(plain.env).map((f) => f.what), ["background service agent-switch.service"]);
  const xdg = machine("linux", "/home/u", { env: { XDG_CONFIG_HOME: "/cfg" }, files: { ...cli, "/cfg/systemd/user/agent-switch.service": `[Service]\n${exec}` } });
  assert.equal(O.findProduct(xdg.env)[0]?.state, "installed");
  const installerPath = machine("linux", "/home/u", { env: { XDG_CONFIG_HOME: "/cfg" }, files: { ...cli, "/home/u/.config/systemd/user/agent-switch.service": `[Service]\n${exec}` } });
  assert.equal(O.findProduct(installerPath.env)[0]?.state, "installed", "the installer writes under ~/.config whatever XDG_CONFIG_HOME says");
  const gone = machine("linux", "/home/u", { files: { "/home/u/.config/systemd/user/agent-switch.service": `[Service]\n${exec}` } });
  assert.equal(O.findProduct(gone.env)[0]?.state, "stale");
  const locked = machine("linux", "/home/u", { files: { "/home/u/.config/systemd/user/agent-switch.service": denied } });
  assert.equal(O.findProduct(locked.env)[0]?.state, "unreadable");
});

test("Windows service: the logon task's action is read from its XML", () => {
  const xml = `<Task><Actions><Exec><Command>C:\\nodejs\\node.exe</Command><Arguments>"C:\\npm\\node_modules\\@event4u\\agent-switch\\dist\\index.js" "service" "run"</Arguments></Exec></Actions></Task>`;
  const files = { "C:\\nodejs\\node.exe": "", "C:\\npm\\node_modules\\@event4u\\agent-switch\\dist\\index.js": "", "C:\\npm\\node_modules\\@event4u\\agent-switch\\package.json": pkg(O.SWITCH.npm) };
  const { env } = machine("win32", "C:\\Users\\u", { files, runs: { "schtasks /query /tn com.event4u.agent-switch /xml": { status: 0, stdout: xml } } });
  const found = O.findProduct(env);
  assert.deepEqual(found.map((f) => [f.what, f.state]), [["background service com.event4u.agent-switch", "installed"]]);
  assert.match(O.refusal(found)!, /schtasks \/delete \/tn com\.event4u\.agent-switch/);
});

test("macOS app: found by bundle id in Applications and in the portable cache", () => {
  const info = (id: string) => `<plist><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`;
  const app = "/Applications/agent-switch.app";
  const installed = machine("darwin", MAC, { files: { [`${app}/Contents/Info.plist`]: info("com.event4u.agent-switch"), [`${app}/Contents/MacOS/agent-switch`]: "" } });
  assert.deepEqual(O.findProduct(installed.env).map((f) => [f.where, f.state]), [[app, "installed"]]);
  const renamed = machine("darwin", MAC, { files: { [`${app}/Contents/Info.plist`]: info("com.example.other"), [`${app}/Contents/MacOS/agent-switch`]: "" } });
  assert.deepEqual(O.findProduct(renamed.env), [], "a bundle with another id is not Agent Switch");
  const cached = `${MAC}/.agent-switch/gui/2.12.0/agent-switch.app`;
  const cache = machine("darwin", MAC, { files: { [`${cached}/Contents/Info.plist`]: info("com.event4u.agent-switch"), [`${cached}/Contents/MacOS/agent-switch`]: "" } });
  assert.equal(O.findProduct(cache.env)[0]?.where, cached);
  const binary = machine("darwin", MAC, {
    files: { [`${app}/Contents/Info.plist`]: "bplist00…", [`${app}/Contents/MacOS/agent-switch`]: "" },
    runs: { [`plutil -extract CFBundleIdentifier raw ${app}/Contents/Info.plist`]: { status: 0, stdout: "com.event4u.agent-switch\n" } },
  });
  assert.equal(O.findProduct(binary.env)[0]?.state, "installed");
});

test("Linux app: a desktop entry whose program exists blocks; a dangling one is a note", () => {
  const entry = "[Desktop Entry]\nName=agent-switch\nExec=agent-switch %U\n";
  const live = machine("linux", "/home/u", { files: { "/usr/share/applications/agent-switch.desktop": entry, "/usr/bin/agent-switch": "" } });
  assert.equal(O.findProduct(live.env)[0]?.state, "installed");
  const gone = machine("linux", "/home/u", { files: { "/usr/share/applications/agent-switch.desktop": entry } });
  assert.equal(O.findProduct(gone.env)[0]?.state, "stale");
  const appImage = machine("linux", "/home/u", { files: { "/home/u/.agent-switch/gui/2.12.0/agent-switch.AppImage": "" } });
  assert.equal(O.findProduct(appImage.env)[0]?.state, "installed");
});

test("Windows app: an uninstall registration named agent-switch blocks", () => {
  const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\agent-switch";
  const out = `\r\n${key}\r\n    DisplayName    REG_SZ    agent-switch\r\n    InstallLocation    REG_SZ    "C:\\Users\\u\\AppData\\Local\\agent-switch"\r\n`;
  const live = machine("win32", "C:\\Users\\u", { files: { "C:\\Users\\u\\AppData\\Local\\agent-switch\\agent-switch.exe": "" }, runs: { [`reg query ${key}`]: { status: 0, stdout: out } } });
  assert.equal(O.findProduct(live.env)[0]?.state, "installed");
  const gone = machine("win32", "C:\\Users\\u", { runs: { [`reg query ${key}`]: { status: 0, stdout: out } } });
  assert.equal(O.findProduct(gone.env)[0]?.state, "stale");
});

test("Windows app: an MSI install, registered under a product code, is found by its display name", () => {
  const app = O.OTHER.app;
  const base = "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall";
  const key = `HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{8F2A0C1E-3B4D-4E5F-9A6B-7C8D9E0F1A2B}`;
  const search = `reg query ${base} /s /f ${app} /d /e`;
  const found = `\r\n${key}\r\n    DisplayName    REG_SZ    ${app}\r\n\r\nEnd of search: 1 match(es) found.\r\n`;
  const full = `\r\n${key}\r\n    DisplayName    REG_SZ    ${app}\r\n    InstallLocation    REG_SZ    C:\\Program Files\\${app}\\\r\n    WindowsInstaller    REG_DWORD    0x1\r\n`;
  const exe = `C:\\Program Files\\${app}\\${app}.exe`;
  const live = machine("win32", "C:\\Users\\u", { files: { [exe]: "" }, runs: { [search]: { status: 0, stdout: found }, [`reg query ${key}`]: { status: 0, stdout: full } } });
  const hit = O.findProduct(live.env);
  assert.deepEqual(hit.map((f) => [f.state, f.what]), [["installed", `desktop app ${app}`]]);
  assert.match(hit[0].remove, /Installed apps/);
  const gone = machine("win32", "C:\\Users\\u", { runs: { [search]: { status: 0, stdout: found }, [`reg query ${key}`]: { status: 0, stdout: full } } });
  assert.equal(O.findProduct(gone.env)[0]?.state, "stale");
  const similar = machine("win32", "C:\\Users\\u", { runs: { [search]: { status: 0, stdout: found.replace(`REG_SZ    ${app}`, `REG_SZ    ${app} helper`) } } });
  assert.deepEqual(O.findProduct(similar.env), [], "another display name is not this app");
});

test("this product's own installs are never reported", () => {
  const own = "/opt/homebrew/lib/node_modules/@event4u/agent-nexus";
  const { env } = machine("darwin", MAC, {
    env: onPath,
    files: {
      ...brewBin,
      [`${own}/package.json`]: pkg("@event4u/agent-nexus"),
      [`${own}/dist/index.js`]: "",
      "/opt/homebrew/bin/node": "",
      [`${MAC}/Library/LaunchAgents/com.event4u.agent-switch.plist`]: plist("com.event4u.agent-switch", ["/opt/homebrew/bin/node", `${own}/dist/index.js`, "service", "run"]),
    },
  });
  assert.deepEqual(O.findProduct(env), []);
});

test("beside-switch: nothing installed, an old package, a bridged package, and leftovers that run nothing", () => {
  const npmPkg = (extra: object = {}) => ({ state: "installed" as const, what: "npm package @event4u/agent-switch", where: "/x", remove: "npm uninstall -g @event4u/agent-switch", ...extra });
  assert.deepEqual(O.besideSwitch([]), { installed: false, bridged: false, remove: null });
  assert.deepEqual(O.besideSwitch([npmPkg()]), { installed: true, bridged: false, remove: "npm uninstall -g @event4u/agent-switch" });
  assert.deepEqual(O.besideSwitch([npmPkg({ bridge: true })]), { installed: true, bridged: true, remove: "npm uninstall -g @event4u/agent-switch" });
  const app = { state: "installed" as const, what: "desktop app Agent Switch", where: "/Applications/Agent Switch.app", remove: "drag it to the Trash" };
  assert.deepEqual(O.besideSwitch([app]), { installed: true, bridged: false, remove: null }, "an app alone counts, but has no npm line");
  assert.deepEqual(O.besideSwitch([{ ...npmPkg(), state: "stale" }, { ...app, cache: true }]), { installed: false, bridged: false, remove: null }, "a stale trace or a cached copy is not an install");
});

test("uninstall refuses while Agent Switch is installed, whose accounts are in the same folder", () => {
  const npmPkg = { state: "installed" as const, what: "npm package @event4u/agent-switch", where: "/x", remove: "npm uninstall -g @event4u/agent-switch", bridge: true as const };
  assert.equal(O.uninstallRefusal([]), null);
  assert.equal(O.uninstallRefusal([{ ...npmPkg, state: "stale" }]), null, "a stale trace holds no accounts");
  const msg = O.uninstallRefusal([npmPkg])!;
  assert.match(msg, /^Agent Switch is installed and uses the same state folder/);
  assert.match(msg, /npm uninstall -g @event4u\/agent-nexus/);
  assert.match(msg, /Nothing was changed/);
});
