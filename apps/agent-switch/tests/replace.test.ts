// The replace on a simulated machine per operating system: a file table and
// stand-ins for launchctl, systemctl, schtasks, reg, npm and the process table.
// Written against SELF/OTHER, so the same file runs in both products, each
// taking over from the other.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

process.env.AGENT_SWITCH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "asw-replace-"));
const R = await import("../src/replace.js");
const O = await import("../src/other-product.js");
const { SELF, OTHER } = O;
/** A product's command, named like its package (owner decision O7). */
const cmdOf = (p: { npm: string }) => p.npm.slice(p.npm.indexOf("/") + 1);

type Platform = "darwin" | "linux" | "win32";
type Answer = { status: number; stdout: string } | null;

interface World {
  files: Map<string, string>;
  loaded: Set<string>; // launchd labels / systemd units
  tasks: Map<string, string>; // schtasks name → xml
  run: Map<string, string>; // HKCU Run values
  pids: Set<number>;
  /** pid → its command line (ps) or image name (tasklist); unset: a product daemon. */
  programs: Map<number, string>;
  running: Set<string>; // desktop app processes
  /** pids that ignore SIGTERM. */
  stubborn: Set<number>;
  /** tmux sessions by name, and hosted tmux window ids. */
  tmux: Set<string>;
  windows: Set<string>;
  /** launchd jobs loaded without a file: label → program arguments. */
  loadedArgs: Map<string, string[]>;
  /** Tool calls (by prefix) that fail. */
  failing: Set<string>;
  /** Tool calls and `write <file>`, in order. */
  calls: string[];
}

const newWorld = (): World => ({ files: new Map(), loaded: new Set(), tasks: new Map(), run: new Map(), pids: new Set([4242]), programs: new Map(), running: new Set(), stubborn: new Set(), tmux: new Set(), windows: new Set(), loadedArgs: new Map(), failing: new Set(), calls: [] });

const LAYOUT = {
  darwin: { home: "/Users/u", npmRoot: "/opt/homebrew/lib/node_modules", node: "/opt/homebrew/bin/node", bin: "/opt/homebrew/bin" },
  linux: { home: "/home/u", npmRoot: "/usr/local/lib/node_modules", node: "/usr/local/bin/node", bin: "/usr/local/bin" },
  win32: { home: "C:\\Users\\u", npmRoot: "C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules", node: "C:\\Program Files\\nodejs\\node.exe", bin: "C:\\Users\\u\\AppData\\Roaming\\npm" },
} as const;

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

function taskXml(command: string, args: string): string {
  return `<?xml version="1.0" encoding="UTF-16"?><Task><Actions><Exec><Command>${command}</Command><Arguments>${args}</Arguments></Exec></Actions></Task>`;
}

function machine(platform: Platform, world: World, version = "9.9.9"): import("../src/replace.js").Machine {
  const L = LAYOUT[platform];
  const P = platform === "win32" ? path.win32 : path.posix;
  const f = world.files;
  // Windows paths are case-insensitive.
  const same = (a: string, b: string) => (platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
  const get = (p: string) => f.get(p) ?? (platform === "win32" ? [...f].find(([k]) => same(k, p))?.[1] : undefined);
  const isDir = (p: string) => [...f.keys()].some((k) => same(k.slice(0, p.length + 1), p + P.sep));
  const shimOf = (name: string) => {
    const bin = name.slice(name.indexOf("/") + 1);
    return platform === "win32" ? P.join(L.bin, `${bin}.cmd`) : P.join(L.bin, bin);
  };
  const installPkg = (name: string, v: string) => {
    const dir = P.join(L.npmRoot, ...name.split("/"));
    f.set(P.join(dir, "package.json"), JSON.stringify({ name, version: v }));
    f.set(P.join(dir, "dist", "index.js"), "// cli");
    f.set(shimOf(name), "");
  };
  const removeTree = (p: string) => {
    for (const k of [...f.keys()]) if (k === p || k.startsWith(p + P.sep)) f.delete(k);
  };
  const tools: Record<string, (a: string[]) => Answer> = {
    npm: (a) => {
      if (a[0] === "root") return { status: 0, stdout: `${L.npmRoot}\n` };
      const name = a[2].replace(/@[^@/]*$/, "");
      if (a[0] === "uninstall") {
        removeTree(P.join(L.npmRoot, ...name.split("/")));
        // npm removes the command it linked for the package.
        f.delete(shimOf(name));
        return { status: 0, stdout: "" };
      }
      if (a[0] === "install") {
        // npm refuses to overwrite another package's command.
        const other = [SELF.npm, OTHER.npm].find((n) => n !== name && f.has(P.join(L.npmRoot, ...n.split("/"), "package.json")));
        if (other) return { status: 1, stdout: "EEXIST" };
        installPkg(name, a[2].slice(name.length + 1));
        return { status: 0, stdout: "" };
      }
      return { status: 1, stdout: "" };
    },
    launchctl: (a) => {
      const label = (file: string) => /<key>Label<\/key><string>([^<]+)/.exec(f.get(file) ?? "")?.[1];
      if (a[0] === "load") {
        const l = label(a[1]);
        if (!l) return { status: 1, stdout: "" };
        world.loaded.add(l);
        return { status: 0, stdout: "" };
      }
      if (a[0] === "unload") return { status: world.loaded.delete(label(a[1]) ?? "") ? 0 : 1, stdout: "" };
      if (a[0] === "remove") return { status: world.loaded.delete(a[1]) ? 0 : 1, stdout: "" };
      if (a[0] === "list") {
        const args = world.loadedArgs.get(a[1]);
        if (!world.loaded.has(a[1]) || [...f.keys()].some((k) => k.endsWith(`${a[1]}.plist`))) return { status: 1, stdout: "" };
        return { status: 0, stdout: `{\n\t"Label" = "${a[1]}";\n\t"ProgramArguments" = (\n${(args ?? []).map((x) => `\t\t"${x}";`).join("\n")}\n\t);\n};\n` };
      }
      return { status: 1, stdout: "" };
    },
    systemctl: (a) => {
      const unit = a[a.length - 1];
      if (a[1] === "enable") return f.has(P.join(L.home, ".config", "systemd", "user", unit)) ? (world.loaded.add(unit), { status: 0, stdout: "" }) : { status: 1, stdout: "" };
      if (a[1] === "disable") return (world.loaded.delete(unit), { status: 0, stdout: "" });
      return { status: 0, stdout: "" };
    },
    schtasks: (a) => {
      const name = a[a.indexOf("/tn") + 1];
      if (a[0] === "/query") return world.tasks.has(name) ? { status: 0, stdout: world.tasks.get(name)! } : { status: 1, stdout: "" };
      if (a[0] === "/delete") return { status: world.tasks.delete(name) ? 0 : 1, stdout: "" };
      if (a[0] === "/run") return { status: world.tasks.has(name) ? 0 : 1, stdout: "" };
      if (a[0] === "/create") {
        if (a.includes("/xml")) {
          const xml = f.get(a[a.indexOf("/xml") + 1]);
          if (!xml) return { status: 1, stdout: "" };
          world.tasks.set(name, xml);
        } else {
          const tr = a[a.indexOf("/tr") + 1];
          const prog = /^"([^"]*)"\s*(.*)$/.exec(tr)!;
          world.tasks.set(name, taskXml(`"${prog[1]}"`, prog[2]));
        }
        return { status: 0, stdout: "" };
      }
      return { status: 1, stdout: "" };
    },
    reg: (a) => {
      if (a[1] !== RUN_KEY) return { status: 1, stdout: "" };
      const v = a[a.indexOf("/v") + 1];
      if (a[0] === "query") return world.run.has(v) ? { status: 0, stdout: `\n${RUN_KEY}\n    ${v}    REG_SZ    ${world.run.get(v)}\n` } : { status: 1, stdout: "" };
      if (a[0] === "delete") return { status: world.run.delete(v) ? 0 : 1, stdout: "" };
      if (a[0] === "add") return (world.run.set(v, a[a.indexOf("/d") + 1]), { status: 0, stdout: "" });
      return { status: 1, stdout: "" };
    },
    pgrep: (a) => ({ status: world.running.has(a[1]) ? 0 : 1, stdout: "" }),
    ps: (a) => {
      const pid = Number(a[a.indexOf("-p") + 1]);
      return world.pids.has(pid) ? { status: 0, stdout: `${world.programs.get(pid) ?? `${L.node} /x/dist/index.js service run`}\n` } : { status: 1, stdout: "" };
    },
    powershell: (a) => {
      const pid = Number(/ProcessId=(\d+)/.exec(a[a.length - 1])?.[1]);
      return { status: 0, stdout: world.pids.has(pid) ? `${world.programs.get(pid) ?? `"${L.node}" "C:\\x\\dist\\index.js" service run`}\r\n` : "" };
    },
    tmux: (a) => {
      if (a[0] === "has-session") return { status: world.tmux.has(a[2].replace(/^=/, "")) ? 0 : 1, stdout: "" };
      if (a.includes("list-windows")) return { status: 0, stdout: [...world.windows].join("\n") };
      return { status: 1, stdout: "" };
    },
    tasklist: (a) => {
      const exe = a[1].replace("IMAGENAME eq ", "");
      return { status: 0, stdout: world.running.has(exe.replace(/\.exe$/, "")) ? `"${exe}","1234"` : "INFO: No tasks are running" };
    },
    [L.node]: (a) => {
      if (a[1] === "service" && a[2] === "start" && f.has(a[0])) {
        world.pids.add(5555);
        f.set(P.join(L.home, ".agent-switch", "daemon.pid"), "5555\n");
        return { status: 0, stdout: "" };
      }
      return { status: 1, stdout: "" };
    },
  };
  return {
    platform,
    home: L.home,
    stateRoot: P.join(L.home, ".agent-switch"),
    env: { PATH: L.bin, AGENT_SWITCH_HOST_SOCKET: "as-test", ...(platform === "linux" ? { XDG_CONFIG_HOME: "/home/u/xdg" } : {}) },
    sys: (p) => (platform === "win32" ? p : p),
    read: (file) => {
      const v = get(file);
      if (v === "\0unreadable") throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      return v ?? null;
    },
    exists: (p) => get(p) !== undefined || isDir(p),
    list: (dir) => [...new Set([...f.keys()].filter((k) => same(k.slice(0, dir.length + 1), dir + P.sep)).map((k) => k.slice(dir.length + 1).split(P.sep)[0]))],
    run: (cmd, args, vars) => {
      const call = [cmd, ...args].join(" ");
      world.calls.push(`${call}${vars?.AGENT_PLATFORM_REPLACE ? " (replace)" : ""}`);
      if ([...world.failing].some((prefix) => call.startsWith(prefix))) return { status: 1, stdout: "failed" };
      return tools[cmd] ? tools[cmd](args) : null;
    },
    write: (file, text) => {
      world.calls.push(`write ${file}`);
      f.set(file, text);
    },
    create: (file, text) => (f.has(file) ? false : (f.set(file, text), true)),
    remove: removeTree,
    trash: (p) => {
      for (const k of [...f.keys()]) if (k === p || k.startsWith(p + P.sep)) {
        f.set(P.join(L.home, ".Trash", P.basename(p)) + k.slice(p.length), f.get(k)!);
        f.delete(k);
      }
    },
    pidAlive: (pid) => world.pids.has(pid),
    kill: (pid) => void (world.stubborn.has(pid) || world.pids.delete(pid)),
    wait: () => {},
    node: L.node,
    self: { index: "/tmp/_npx/node_modules/x/dist/index.js", version },
    now: () => "2026-11-30T12:00:00.000Z",
  };
}

/** A user with OTHER installed the usual way: npm package, service, daemon, app with login item, two profiles. */
function installedOther(platform: Platform): World {
  const L = LAYOUT[platform];
  const P = platform === "win32" ? path.win32 : path.posix;
  const root = P.join(L.home, ".agent-switch");
  const world = newWorld();
  const f = world.files;
  const dir = P.join(L.npmRoot, ...OTHER.npm.split("/"));
  const index = P.join(dir, "dist", "index.js");
  f.set(P.join(dir, "package.json"), JSON.stringify({ name: OTHER.npm, version: "2.14.3" }));
  f.set(index, "// cli");
  f.set(L.node, "");
  f.set(platform === "win32" ? P.join(L.bin, `${cmdOf(OTHER)}.cmd`) : P.join(L.bin, cmdOf(OTHER)), "");
  f.set(P.join(root, "daemon.pid"), "4242\n");
  f.set(P.join(root, "active-cli"), `${index}\n`);
  f.set(P.join(root, "owner.json"), JSON.stringify({ v: 1, product: OTHER.npm, generation: 2, command: index, service: OTHER.label, autostart: OTHER.bundleId, since: "2026-01-01" }));
  if (platform === "darwin") {
    const plist = P.join(L.home, "Library", "LaunchAgents", `${OTHER.label}.plist`);
    f.set(plist, `<?xml version="1.0"?><plist><dict><key>Label</key><string>${OTHER.label}</string><key>ProgramArguments</key><array><string>${L.node}</string><string>${index}</string><string>service</string><string>run</string></array></dict></plist>`);
    world.loaded.add(OTHER.label);
    f.set(P.join(root, "service-manifest.json"), JSON.stringify({ label: OTHER.label, files: [plist], invocation: { exec: L.node, args: [index, "service", "run"] } }));
    const app = `/Applications/${OTHER.app}.app`;
    f.set(`${app}/Contents/Info.plist`, `<plist><dict><key>CFBundleIdentifier</key><string>${OTHER.bundleId}</string></dict></plist>`);
    f.set(`${app}/Contents/MacOS/${OTHER.app}`, "bin");
    f.set(P.join(L.home, "Library", "LaunchAgents", `${OTHER.app}.plist`), `<plist><dict><key>Label</key><string>${OTHER.app}</string><key>ProgramArguments</key><array><string>${app}/Contents/MacOS/${OTHER.app}</string></array></dict></plist>`);
  } else if (platform === "linux") {
    const unit = P.join(L.home, ".config", "systemd", "user", OTHER.unit);
    f.set(unit, `[Service]\nExecStart=${L.node} ${index} service run\n`);
    world.loaded.add(OTHER.unit);
    f.set(P.join(root, "service-manifest.json"), JSON.stringify({ label: OTHER.label, files: [unit], invocation: { exec: L.node, args: [index, "service", "run"] } }));
    const image = P.join(root, OTHER.guiCache, "2.14.3", `${OTHER.app}.AppImage`);
    f.set(image, "elf");
    f.set(P.join(L.home, ".config", "autostart", `${OTHER.app}.desktop`), `[Desktop Entry]\nExec=${image}\n`);
  } else {
    world.tasks.set(OTHER.label, taskXml(`"${L.node}"`, `"${index}" "service" "run"`));
    f.set(P.join(root, "service-manifest.json"), JSON.stringify({ label: OTHER.label, files: [`schtasks:${OTHER.label}`], invocation: { exec: L.node, args: [index, "service", "run"] } }));
    const exe = P.join(root, OTHER.guiCache, "2.14.3", `${OTHER.app}.exe`);
    f.set(exe, "pe");
    world.run.set(OTHER.app, `"${exe}"`);
  }
  f.set(P.join(root, "gui-settings.json"), JSON.stringify({ autostart: { state: "enabled", by: "first-run", at: "x" }, theme: "dark" }));
  const otherHook = `${OTHER.npm.endsWith("nexus") ? `'${P.join(root, "bin", "as-hook")}' ` : ""}${cmdOf(OTHER)} __hook-event`;
  // Nexus's hook relay, left in the state folder from an earlier Nexus install.
  if (SELF.npm.endsWith("nexus")) f.set(P.join(root, "bin", platform === "win32" ? "as-hook.exe" : "as-hook"), "relay");
  for (const name of ["work", "home"]) {
    const prof = P.join(root, "claude", name);
    f.set(P.join(prof, "config", ".credentials.json"), `{"token":"secret-${name}"}`);
    f.set(P.join(prof, "config", "settings.json"), JSON.stringify({ model: "opus", hooks: { Stop: [{ hooks: [{ type: "command", command: otherHook, async: true, asw_managed: true }, { type: "command", command: "say done" }] }] } }));
    f.set(P.join(prof, "usage-history.json"), JSON.stringify({ schema: 1, samples: [{ at: "2026-11-01", five: 12 }], extra: { kept: true } }));
  }
  f.set(P.join(root, "mappings.json"), JSON.stringify({ schema: 2, mappings: { "/code/a": { claude: "work" } }, paused: {}, future: { x: 1 } }));
  f.set(P.join(root, "state.json"), JSON.stringify({ active: { claude: "work" }, quietHours: { from: 22 } }));
  return world;
}

const clone = (w: World): World => ({ files: new Map(w.files), loaded: new Set(w.loaded), tasks: new Map(w.tasks), run: new Map(w.run), pids: new Set(w.pids), programs: new Map(w.programs), running: new Set(w.running), stubborn: new Set(w.stubborn), tmux: new Set(w.tmux), windows: new Set(w.windows), loadedArgs: new Map(w.loadedArgs), failing: new Set(w.failing), calls: [] });

/** Account data: profiles with credentials, usage history and routing. */
function accountData(w: World): Record<string, string> {
  return Object.fromEntries([...w.files].filter(([k]) => /[\\/](claude[\\/].*(credentials|usage-history)|mappings\.json|state\.json)/.test(k)));
}

const PLATFORMS: Platform[] = ["darwin", "linux", "win32"];

function assertReplaced(platform: Platform, w: World, m: import("../src/replace.js").Machine): void {
  const P = platform === "win32" ? path.win32 : path.posix;
  const L = LAYOUT[platform];
  const root = m.stateRoot;
  const target = P.join(L.npmRoot, ...SELF.npm.split("/"), "dist", "index.js");
  assert.equal(w.files.has(P.join(L.npmRoot, ...OTHER.npm.split("/"), "package.json")), false, "the other npm package is gone");
  assert.equal(JSON.parse(w.files.get(P.join(L.npmRoot, ...SELF.npm.split("/"), "package.json"))!).name, SELF.npm);
  const owner = JSON.parse(w.files.get(P.join(root, "owner.json"))!);
  assert.deepEqual([owner.product, owner.generation, owner.command, owner.service, owner.autostart], [SELF.npm, 3, target, SELF.label, SELF.bundleId]);
  assert.equal(w.files.get(P.join(root, "active-cli")), `${target}\n`);
  const manifest = JSON.parse(w.files.get(P.join(root, "service-manifest.json"))!);
  assert.equal(manifest.label, SELF.label);
  assert.deepEqual(manifest.invocation.args, [target, "service", "run"]);
  if (platform === "darwin") {
    assert.deepEqual([...w.loaded], [SELF.label], "only this product's service is loaded");
    assert.ok(w.files.get(P.join(L.home, "Library", "LaunchAgents", `${SELF.label}.plist`))!.includes(target));
    assert.equal(w.files.has(P.join(L.home, "Library", "LaunchAgents", `${OTHER.label}.plist`)), false);
    assert.equal(w.files.has(P.join(L.home, "Library", "LaunchAgents", `${OTHER.app}.plist`)), false, "the other app's login item is gone");
    assert.equal(w.files.has(`/Applications/${OTHER.app}.app/Contents/Info.plist`), false, "the other app is retired");
    assert.ok(w.files.has(P.join(L.home, ".Trash", `${OTHER.app}.app`, "Contents", "Info.plist")), "into the Trash, not deleted");
  } else if (platform === "linux") {
    assert.deepEqual([...w.loaded], [SELF.unit]);
    assert.ok(w.files.get(P.join(L.home, ".config", "systemd", "user", SELF.unit))!.includes(target));
    assert.equal(w.files.has(P.join(L.home, ".config", "systemd", "user", OTHER.unit)), false);
    assert.equal(w.files.has(P.join(L.home, ".config", "autostart", `${OTHER.app}.desktop`)), false);
    assert.equal(m.list(P.join(root, OTHER.guiCache)).length, 0, "the cached app is retired");
  } else {
    assert.deepEqual([...w.tasks.keys()], [SELF.label]);
    assert.ok(w.tasks.get(SELF.label)!.includes(target));
    assert.equal(w.run.has(OTHER.app), false);
    assert.equal(m.list(P.join(root, OTHER.guiCache)).length, 0);
  }
  assert.equal(w.pids.has(4242), false, "the other daemon was stopped");
  assert.deepEqual(JSON.parse(w.files.get(P.join(root, "gui-settings.json"))!), { autostart: { state: "unset" }, theme: "dark" }, "the new app adds its own login item on first start");
  for (const name of ["work", "home"]) {
    const s = JSON.parse(w.files.get(P.join(root, "claude", name, "config", "settings.json"))!);
    const cmds = s.hooks.Stop[0].hooks.map((h: { command: string }) => h.command);
    assert.equal(cmds[1], "say done", "the user's own hook is untouched");
    assert.equal(s.model, "opus");
    if (SELF.npm.endsWith("switch")) assert.equal(cmds[0], "agent-switch __hook-event", "managed hook runs this product's command, not the retired relay");
    else assert.match(cmds[0], /as-hook(\.exe)?' agent-nexus __hook-event$/, "managed hook goes through this product's relay");
  }
  assert.equal(w.files.has(P.join(root, "replace.json")), false, "the intent record is gone");
  assert.equal([...w.files.keys()].some((k) => k.includes("replace-copies")), false, "the copies are gone after success");
}

for (const platform of PLATFORMS) {
  test(`${platform}: ${SELF.name} replaces ${OTHER.name}; account data stays byte for byte`, () => {
    const w = installedOther(platform);
    const before = accountData(w);
    const m = machine(platform, w);
    const plan = R.planReplace(m);
    assert.deepEqual(plan.refusals, []);
    assert.ok(plan.actions.length >= 5, plan.actions.join("\n"));
    const out = R.runReplace(m, plan);
    assert.equal(out.ok, true, out.error);
    assertReplaced(platform, w, m);
    assert.deepEqual(accountData(w), before);
    assert.ok(w.calls.some((c) => c.startsWith("npm install -g") && c.endsWith("(replace)")), "the install says it is part of a replace");
    assert.deepEqual(O.findProduct(m, OTHER).filter((f) => f.state !== "stale"), [], "no trace of the other product is left");
  });

  test(`${platform}: stopped in or after any step, --recover finishes, also when stopped again during the recovery`, () => {
    const reference = installedOther(platform);
    R.runReplace(machine(platform, reference), R.planReplace(machine(platform, reference)));
    for (const recorded of [true, false]) {
      for (const step of R.STEPS.filter((s) => s !== "finish")) {
        const at = `${step}${recorded ? "" : " (before it was recorded)"}`;
        const w = installedOther(platform);
        const m = machine(platform, w);
        assert.throws(() => R.runReplace(m, R.planReplace(m), { step, recorded }), /stopped (after|in) /);
        assert.ok(w.files.has((platform === "win32" ? path.win32 : path.posix).join(m.stateRoot, "replace.json")), `intent kept after ${at}`);
        assert.match(R.planReplace(m).refusals.join(" "), /in progress/, "a second replace refuses meanwhile");
        // The recovery itself is stopped at the same point once more, then finished.
        if (!recorded) assert.throws(() => R.recoverReplace(m, { step, recorded }), /stopped in /);
        const out = R.recoverReplace(m);
        assert.equal(out.ok, true, `${at}: ${out.error}`);
        assertReplaced(platform, w, m);
        assert.deepEqual(accountData(w), accountData(reference));
        assert.throws(() => R.recoverReplace(machine(platform, clone(w))), /no replace is in progress/);
      }
    }
  });

  test(`${platform}: stopped before the owner record changed, --abort puts everything back`, () => {
    for (const [step, recorded] of R.STEPS.slice(0, R.STEPS.indexOf("commit")).flatMap((s) => [[s, true], [s, false]] as const)) {
      const w = installedOther(platform);
      const original = clone(w);
      const m = machine(platform, w);
      assert.throws(() => R.runReplace(m, R.planReplace(m), { step, recorded }));
      const out = R.abortReplace(m);
      assert.equal(out.ok, true);
      // Settings files are restored as JSON (no copy is kept of them: they can hold a secret).
      const strip = (x: World) => new Map([...x.files].filter(([k]) => !/daemon\.pid$/.test(k)).map(([k, v]) => [k, /settings\.json$/.test(k) ? JSON.stringify(JSON.parse(v)) : v]));
      assert.deepEqual(strip(w), strip(original), `files after abort at ${step}`);
      assert.deepEqual([...w.loaded].sort(), [...original.loaded].sort(), `services after abort at ${step}`);
      assert.deepEqual([...w.tasks.keys()], [...original.tasks.keys()]);
      assert.deepEqual([...w.run], [...original.run]);
      const restart = { darwin: `launchctl load ${(platform === "darwin" ? path.posix : path.win32).join(LAYOUT[platform].home, "Library", "LaunchAgents", `${OTHER.label}.plist`)}`, linux: `systemctl --user restart ${OTHER.unit}`, win32: `schtasks /run /tn ${OTHER.label}` }[platform];
      assert.equal(w.calls[w.calls.length - 1], restart, `the source's service is started once the intent record is gone (abort at ${step})`);
    }
  });
}

test("after the owner record changed hands, --abort refuses and points to --recover", () => {
  const w = installedOther("darwin");
  const m = machine("darwin", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "commit", recorded: false }));
  assert.throws(() => R.abortReplace(m), /already owns the state folder/);
  assert.equal(R.recoverReplace(m).ok, true);
});

test("a failing step leaves the intent record with the step and the error, and recovery picks it up", () => {
  const w = installedOther("linux");
  const m = machine("linux", w);
  const run = m.run;
  let fail = true;
  m.run = (cmd, args, vars) => (fail && cmd === "npm" && args[0] === "install" ? { status: 1, stdout: "E503" } : run(cmd, args, vars));
  const out = R.runReplace(m, R.planReplace(m));
  assert.equal(out.ok, false);
  assert.equal(out.committed, false);
  assert.match(out.error!, /target-package: npm install -g .* failed \(exit 1\)/);
  assert.match(JSON.parse(w.files.get("/home/u/.agent-switch/replace.json")!).error, /target-package/);
  fail = false;
  assert.equal(R.recoverReplace(m).ok, true);
  assertReplaced("linux", w, m);
});

test("an undo never overwrites a file someone changed after the replace wrote it", () => {
  const w = installedOther("darwin");
  const m = machine("darwin", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "hooks", recorded: true }));
  const file = "/Users/u/.agent-switch/claude/work/config/settings.json";
  w.files.set(file, JSON.stringify({ edited: true }));
  const out = R.abortReplace(m);
  assert.equal(w.files.get(file), JSON.stringify({ edited: true }));
  assert.ok(out.notes.some((n) => n.includes(file)), out.notes.join("\n"));
});

test("copies are kept of changed files only, never of credentials or whole profiles", () => {
  const w = installedOther("darwin");
  const m = machine("darwin", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "active-cli", recorded: true }));
  const copies = [...w.files.keys()].filter((k) => k.includes("replace-copies"));
  assert.ok(copies.length > 0);
  for (const c of copies) assert.doesNotMatch(c, /credentials|\.claude\.json|auth\.json/);
  const intent = JSON.parse(w.files.get("/Users/u/.agent-switch/replace.json")!);
  for (const original of Object.keys(intent.copies)) assert.doesNotMatch(original, /credentials/);
  for (const v of copies.map((c) => w.files.get(c)!)) assert.doesNotMatch(v, /secret-/);
});

function refuses(world: World, platform: Platform, pattern: RegExp): void {
  const before = clone(world);
  const m = machine(platform, world);
  const plan = R.planReplace(m);
  assert.ok(plan.refusals.some((r) => pattern.test(r)), `expected ${pattern}, got:\n${plan.refusals.join("\n")}`);
  assert.throws(() => R.runReplace(m, plan), /the plan refuses/);
  assert.deepEqual(world.files, before.files, "nothing was written");
  assert.deepEqual(world.calls.filter((c) => !/^(npm root|pgrep|tasklist|tmux|reg query|schtasks \/query|launchctl list)/.test(c)), [], "only read-only tools were asked");
}

test("refuses while a sign-in, an account move or a session is running", () => {
  const login = installedOther("darwin");
  login.files.set("/Users/u/.agent-switch/staging/claude-new-7777/x", "");
  login.pids.add(7777);
  refuses(login, "darwin", /A live session, login or account move .* sign-in is running/);

  const move = installedOther("darwin");
  move.files.set("/Users/u/.agent-switch/switch-requests/r1.json", JSON.stringify({ v: 1, id: "r1", state: "approved" }));
  refuses(move, "darwin", /account move is approved/);

  const armed = installedOther("darwin");
  armed.files.set("/Users/u/.agent-switch/rebind-arms.json", JSON.stringify({ schema: 1, arms: { "claude/work": { to: "home" } } }));
  refuses(armed, "darwin", /account move is armed/);

  const stale = installedOther("darwin");
  stale.files.set("/Users/u/.agent-switch/staging/claude-new-8888/x", "");
  stale.files.set("/Users/u/.agent-switch/switch-requests/r2.json", JSON.stringify({ v: 1, id: "r2", state: "done" }));
  assert.deepEqual(R.planReplace(machine("darwin", stale)).refusals, [], "a finished request or a dead sign-in does not block");
});

test("refuses while the other desktop app runs, or when that cannot be checked", () => {
  const w = installedOther("darwin");
  w.running.add(OTHER.app);
  refuses(w, "darwin", /desktop app is running\. Quit it/);
  const win = installedOther("win32");
  win.running.add(OTHER.app);
  refuses(win, "win32", /desktop app is running/);
  const unknown = installedOther("linux");
  const m = machine("linux", unknown);
  const run = m.run;
  m.run = (cmd, a, v) => (cmd === "pgrep" ? null : run(cmd, a, v));
  assert.ok(R.planReplace(m).refusals.some((r) => /Could not check whether/.test(r)));
});

test("refuses an install managed outside the user's npm: a native package or installer", () => {
  const linux = installedOther("linux");
  linux.files.set(`/usr/share/applications/${OTHER.app}.desktop`, `[Desktop Entry]\nExec=${OTHER.app}\n`);
  linux.files.set(`/usr/bin/${OTHER.app}`, "elf");
  refuses(linux, "linux", /managed outside your user account: .*apt remove/);
});

test("refuses an unreadable owner record or registration instead of guessing", () => {
  const w = installedOther("darwin");
  w.files.set("/Users/u/.agent-switch/owner.json", "{broken");
  refuses(w, "darwin", /Cannot verify ownership of .*owner\.json/);
  const unit = installedOther("linux");
  unit.files.set(`/home/u/.config/systemd/user/${OTHER.unit}`, "\0unreadable");
  refuses(unit, "linux", /Cannot verify ownership of background service/);
});

test("refuses a state format newer than this product reads", () => {
  const w = installedOther("darwin");
  w.files.set("/Users/u/.agent-switch/mappings.json", JSON.stringify({ schema: 3, mappings: {} }));
  refuses(w, "darwin", /mappings\.json has schema 3/);
});

test("rules Agent Switch keeps but would not act on refuse a replace back to Switch, with the list", { skip: SELF.npm !== O.SWITCH.npm && "only a replace to Agent Switch" }, () => {
  const w = installedOther("darwin");
  w.files.set("/Users/u/.agent-switch/mappings.json", JSON.stringify({ schema: 2, mappings: {}, remotes: { "github.com/acme": { claude: "work" } } }));
  w.files.set("/Users/u/.agent-switch/protection.json", JSON.stringify({ schema: 1, defaults: { guard: "block" }, profiles: {} }));
  w.files.set("/Users/u/.agent-switch/claude/work/account.json", JSON.stringify({ email: "a@example.com" }));
  const plan = R.planReplace(machine("darwin", w));
  assert.equal(plan.refusals.length, 3, plan.refusals.join("\n"));
  assert.match(plan.refusals.join("\n"), /github\.com\/acme[\s\S]*protection defaults[\s\S]*claude\/work is pinned/);
});

test("nothing to replace: this product owns the folder and the other is gone", () => {
  const w = installedOther("darwin");
  const m = machine("darwin", w);
  R.runReplace(m, R.planReplace(m));
  const plan = R.planReplace(m);
  assert.match(plan.nothing ?? "", /already owns this state folder/);
});

test("two replaces at once: the second cannot create its intent record", () => {
  const w = installedOther("darwin");
  const m = machine("darwin", w);
  const plan = R.planReplace(m);
  w.files.set("/Users/u/.agent-switch/replace.json", JSON.stringify({ v: 1, id: "x", from: OTHER.npm, to: SELF.npm, done: [], facts: plan.facts }));
  assert.throws(() => R.runReplace(m, plan), /in progress|another replace started at the same time/);
});

test("a recovery and an abort cannot run at once; a lock left by a process that is gone is taken over", () => {
  const w = installedOther("darwin");
  const m = machine("darwin", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "hooks", recorded: true }));
  w.files.set("/Users/u/.agent-switch/replace.lock", "6161\n");
  w.pids.add(6161);
  const before = clone(w);
  assert.throws(() => R.abortReplace(m), /another replace command is running \(pid 6161\)/);
  assert.throws(() => R.recoverReplace(m), /another replace command is running/);
  assert.deepEqual(w.files, before.files, "neither touched anything");
  w.pids.delete(6161);
  assert.equal(R.recoverReplace(m).ok, true);
  assert.equal(w.files.has("/Users/u/.agent-switch/replace.lock"), false);
});

test("a pid reused by another program is not signalled; one that cannot be checked stops the step", () => {
  const w = installedOther("linux");
  w.programs.set(4242, "/usr/bin/vim notes.txt");
  const m = machine("linux", w);
  assert.equal(R.runReplace(m, R.planReplace(m)).ok, true);
  assert.ok(w.pids.has(4242), "vim keeps running");
  const blind = installedOther("linux");
  const bm = machine("linux", blind);
  const run = bm.run;
  bm.run = (cmd, a, v) => (cmd === "ps" ? null : run(cmd, a, v));
  const out = R.runReplace(bm, R.planReplace(bm));
  assert.equal(out.ok, false);
  assert.match(out.error!, /source-daemon: cannot verify that pid 4242 is the daemon/);
  assert.ok(blind.pids.has(4242));
});

test("a secret in a settings file with managed hooks is never copied, and an abort restores the hooks only", () => {
  const w = installedOther("darwin");
  const file = "/Users/u/.agent-switch/claude/work/config/settings.json";
  const original = JSON.parse(w.files.get(file)!);
  original.env = { ANTHROPIC_API_KEY: "sk-ant-secret-0001" };
  w.files.set(file, JSON.stringify(original));
  const m = machine("darwin", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "active-cli", recorded: true }));
  for (const [k, v] of w.files) if (/replace-copies|replace\.json/.test(k)) assert.doesNotMatch(v, /sk-ant-secret/, k);
  assert.equal(R.abortReplace(m).ok, true);
  assert.deepEqual(JSON.parse(w.files.get(file)!), original);
});

test("a registration of this product that existed before is put back by an abort", () => {
  const w = installedOther("darwin");
  const own = `/Users/u/Library/LaunchAgents/${SELF.label}.plist`;
  w.files.set(own, "<plist>someone's own</plist>");
  const m = machine("darwin", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "target-service", recorded: true }));
  assert.notEqual(w.files.get(own), "<plist>someone's own</plist>");
  assert.equal(R.abortReplace(m).ok, true);
  assert.equal(w.files.get(own), "<plist>someone's own</plist>");
});

test("stopped once the commit started but before the owner record was written, --abort still undoes", () => {
  const w = installedOther("darwin");
  const original = clone(w);
  const m = machine("darwin", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "commit", recorded: false, started: true }), /stopped at the start of commit/);
  assert.equal(JSON.parse(w.files.get("/Users/u/.agent-switch/owner.json")!).product, OTHER.npm);
  assert.equal(R.abortReplace(m).ok, true);
  assert.equal(w.files.get("/Users/u/.agent-switch/owner.json"), original.files.get("/Users/u/.agent-switch/owner.json"));
});

test("an undo that fails keeps the intent record and the copies, and says so", () => {
  const w = installedOther("win32");
  const m = machine("win32", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "hooks", recorded: true }));
  const run = m.run;
  m.run = (cmd, a, v) => (cmd === "schtasks" && a[0] === "/create" ? { status: 1, stdout: "Access is denied." } : run(cmd, a, v));
  const out = R.abortReplace(m);
  assert.equal(out.ok, false);
  assert.match(out.error!, /undo source-service: schtasks \/create/);
  assert.ok(w.files.has("C:\\Users\\u\\.agent-switch\\replace.json"));
  assert.ok([...w.files.keys()].some((k) => k.endsWith("task.xml")), "the task copy is kept");
});

test("the new owner's service is started after the commit, when the fence no longer holds it back", () => {
  const w = installedOther("linux");
  const m = machine("linux", w);
  R.runReplace(m, R.planReplace(m));
  const commitAt = w.calls.findIndex((c) => c === "write /home/u/.agent-switch/owner.json");
  const restartAt = w.calls.lastIndexOf(`systemctl --user restart ${SELF.unit}`);
  assert.ok(commitAt >= 0 && restartAt > commitAt, w.calls.join("\n"));
});

// ---------- second review ----------

const ROOTS = { darwin: "/Users/u/.agent-switch", linux: "/home/u/.agent-switch", win32: "C:\\Users\\u\\.agent-switch" } as const;

test("H3: a daemon that restarted after the plan, under a new pid, is the one stopped", () => {
  const w = installedOther("linux");
  w.files.delete("/home/u/.config/systemd/user/" + OTHER.unit); // no service: nothing restarts it for us
  w.loaded.clear();
  w.files.set(`${ROOTS.linux}/service-manifest.json`, "{}");
  const m = machine("linux", w);
  const plan = R.planReplace(m);
  w.pids.delete(4242);
  w.pids.add(5151);
  w.files.set(`${ROOTS.linux}/daemon.pid`, "5151\n");
  assert.equal(R.runReplace(m, plan).ok, true);
  assert.equal(w.pids.has(5151), false, "the daemon running now was stopped");
});

test("H3: a daemon that ignores SIGTERM stops the step with an error", () => {
  const w = installedOther("darwin");
  w.stubborn.add(4242);
  const m = machine("darwin", w);
  const out = R.runReplace(m, R.planReplace(m));
  assert.equal(out.ok, false);
  assert.match(out.error!, /source-daemon: the daemon \(pid 4242\) did not stop/);
});

test("M1: what changed between the plan and the answer refuses, and nothing is written", () => {
  const w = installedOther("darwin");
  const m = machine("darwin", w);
  const plan = R.planReplace(m);
  w.running.add(OTHER.app);
  w.tmux.add("asw-claude-work");
  w.files.set(`${ROOTS.darwin}/tmux-sessions.json`, JSON.stringify({ "asw-claude-work": { provider: "claude", profile: "work" } }));
  const before = new Map(w.files);
  assert.throws(() => R.runReplace(m, plan), /things changed since the plan[\s\S]*desktop app is running[\s\S]*tmux/);
  assert.deepEqual(w.files, before);
});

test("M2: on Windows a pid reused by another node program is not terminated; an unknown command line stops the step", () => {
  const w = installedOther("win32");
  w.programs.set(4242, `"C:\\Program Files\\nodejs\\node.exe" C:\\tools\\build.js --watch`);
  const m = machine("win32", w);
  assert.equal(R.runReplace(m, R.planReplace(m)).ok, true);
  assert.ok(w.pids.has(4242), "the other node program keeps running");
  const blind = installedOther("win32");
  blind.failing.add("powershell");
  const bm = machine("win32", blind);
  const out = R.runReplace(bm, R.planReplace(bm));
  assert.match(out.error ?? "", /cannot verify that pid 4242 is the daemon/);
  assert.ok(blind.pids.has(4242));
});

test("M3: after fail, --recover and --abort, no service file of this product is left", () => {
  const w = installedOther("darwin");
  w.failing.add("launchctl load /Users/u/Library/LaunchAgents/" + SELF.label);
  const m = machine("darwin", w);
  assert.equal(R.runReplace(m, R.planReplace(m)).ok, false);
  assert.equal(R.recoverReplace(m).ok, false);
  assert.equal(R.abortReplace(m).ok, true);
  assert.equal(w.files.has(`/Users/u/Library/LaunchAgents/${SELF.label}.plist`), false);
  // Windows: the task is created, the run dies before the step is recorded, and
  // the recovery dies at the same point: it must not take its own task for an earlier one.
  const win = installedOther("win32");
  const wm = machine("win32", win);
  assert.throws(() => R.runReplace(wm, R.planReplace(wm), { step: "target-service", recorded: false }));
  assert.throws(() => R.recoverReplace(wm, { step: "target-service", recorded: false }));
  assert.equal(R.abortReplace(wm).ok, true);
  assert.equal(win.tasks.has(SELF.label), false, "the task the replace made is gone, not restored");
});

test("M5: an abort keeps this product's registration and manifest that were there before", () => {
  const w = installedOther("darwin");
  const own = `/Users/u/Library/LaunchAgents/${SELF.label}.plist`;
  w.files.set(own, "<plist>someone's own</plist>");
  const m = machine("darwin", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "target-service", recorded: false, started: true }));
  assert.equal(R.abortReplace(m).ok, true);
  assert.equal(w.files.get(own), "<plist>someone's own</plist>", "killed before it wrote anything: the file stays");

  const lin = installedOther("linux");
  const manifest = `${ROOTS.linux}/service-manifest.json`;
  const mine = JSON.stringify({ label: SELF.label, files: [], invocation: null, note: "mine" });
  lin.files.set(manifest, mine);
  const lm = machine("linux", lin);
  assert.throws(() => R.runReplace(lm, R.planReplace(lm), { step: "target-service", recorded: true }));
  assert.equal(R.abortReplace(lm).ok, true);
  assert.equal(lin.files.get(manifest), mine);
});

test("M4: every recovery message names the npx command of the product being installed", () => {
  const w = installedOther("darwin");
  const m = machine("darwin", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "hooks", recorded: true }));
  assert.match(R.planReplace(m).refusals.join(""), new RegExp(`npx ${SELF.npm} replace --recover[\\s\\S]*npx ${SELF.npm} replace --abort`));
  const other = installedOther("darwin");
  other.files.set(`${ROOTS.darwin}/replace.json`, JSON.stringify({ v: 1, id: "x", from: SELF.npm, to: OTHER.npm, done: [], facts: {} }));
  assert.throws(() => R.recoverReplace(machine("darwin", other)), new RegExp(`npx ${OTHER.npm} replace --recover`));
  assert.throws(() => R.abortReplace(machine("darwin", other)), new RegExp(`npx ${OTHER.npm} replace --recover`), "an intent of the other direction is not touched");
});

test("L1: with both packages installed, this product's command is still there after the replace", () => {
  const w = installedOther("linux");
  w.files.set(`/usr/local/lib/node_modules/${SELF.npm}/package.json`, JSON.stringify({ name: SELF.npm, version: "3.0.0" }));
  w.files.set(`/usr/local/lib/node_modules/${SELF.npm}/dist/index.js`, "// cli");
  const m = machine("linux", w);
  assert.equal(R.runReplace(m, R.planReplace(m)).ok, true);
  assert.ok(w.files.has(`/usr/local/bin/${cmdOf(SELF)}`), "this product's command exists");
  assert.ok(w.calls.some((c) => c === `npm install -g ${SELF.npm}@3.0.0 (replace)`), "reinstalled at the version that was there");
});

test("L2: a login item in both Linux config folders is removed from both", () => {
  const w = installedOther("linux");
  const image = [...w.files.keys()].find((k) => k.endsWith(".AppImage"))!;
  w.files.set(`/home/u/xdg/autostart/${OTHER.app}.desktop`, `[Desktop Entry]\nExec=${image}\n`);
  const m = machine("linux", w);
  assert.equal(R.runReplace(m, R.planReplace(m)).ok, true);
  assert.equal(w.files.has(`/home/u/xdg/autostart/${OTHER.app}.desktop`), false);
  assert.equal(w.files.has(`/home/u/.config/autostart/${OTHER.app}.desktop`), false);
});

test("L3: an intent record nobody can read is removed by --abort --force, and only then", () => {
  const w = installedOther("darwin");
  w.files.set(`${ROOTS.darwin}/replace.json`, "{torn");
  const m = machine("darwin", w);
  assert.throws(() => R.abortReplace(m), new RegExp(`npx ${SELF.npm} replace --abort --force`));
  const out = R.forgetUnreadableIntent(m);
  assert.equal(out.ok, true);
  assert.equal(w.files.has(`${ROOTS.darwin}/replace.json`), false);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "hooks", recorded: true }));
  assert.throws(() => R.forgetUnreadableIntent(m), /can be read/);
});

test("L4: a launchd job loaded without a file is removed, and an abort says it is not back", () => {
  const w = installedOther("darwin");
  const plist = `/Users/u/Library/LaunchAgents/${OTHER.label}.plist`;
  w.files.delete(plist);
  w.loadedArgs.set(OTHER.label, ["/opt/homebrew/bin/node", `/opt/homebrew/lib/node_modules/${OTHER.npm}/dist/index.js`, "service", "run"]);
  const m = machine("darwin", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "source-service", recorded: true }));
  assert.ok(w.calls.includes(`launchctl remove ${OTHER.label}`));
  assert.equal(w.loaded.has(OTHER.label), false);
  const out = R.abortReplace(m);
  assert.ok(out.notes.some((n) => /loaded in launchd without a file/.test(n)), out.notes.join("\n"));
});

test("L5: a stale registration is left to the leftover note, not removed", () => {
  const w = installedOther("darwin");
  const stale = `/Users/u/Library/LaunchAgents/${OTHER.label}.plist`;
  w.files.set(stale, w.files.get(stale)!.replace(`/opt/homebrew/lib/node_modules/${OTHER.npm}/dist/index.js`, "/gone/dist/index.js"));
  const m = machine("darwin", w);
  assert.equal(R.runReplace(m, R.planReplace(m)).ok, true);
  assert.ok(w.files.has(stale), "the stale plist is left");
});

test("L6: two takers of a stale lock: only the first gets it", () => {
  const w = installedOther("darwin");
  const m = machine("darwin", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "hooks", recorded: true }));
  w.files.set(`${ROOTS.darwin}/replace.lock`, "7171\n");
  w.files.set(`${ROOTS.darwin}/replace.lock.stale-7171`, "8181\n"); // the other taker is half way
  assert.throws(() => R.recoverReplace(m), /started at the same time/);
  assert.equal(w.files.get(`${ROOTS.darwin}/replace.lock`), "7171\n", "the lock was not taken twice");
});

test("L9: an abort after a write that did not happen gives no false 'changed' note", () => {
  const w = installedOther("darwin");
  const m = machine("darwin", w);
  const write = m.write;
  m.write = (file, text) => {
    if (file.endsWith("gui-settings.json")) throw new Error("ENOSPC");
    write(file, text);
  };
  assert.equal(R.runReplace(m, R.planReplace(m)).ok, false);
  m.write = write;
  const out = R.abortReplace(m);
  assert.deepEqual(out.notes.filter((n) => /changed after/.test(n)), []);
});

test("L11: a service that does not start is named in the outcome", () => {
  const w = installedOther("linux");
  w.failing.add(`systemctl --user restart ${SELF.unit}`);
  const m = machine("linux", w);
  const out = R.runReplace(m, R.planReplace(m));
  assert.equal(out.ok, true);
  assert.ok(out.notes.some((n) => /did not start/.test(n)), out.notes.join("\n"));
});

test("L12: on Windows the npm folder found through PATH in other letter case is the same folder", () => {
  const w = installedOther("win32");
  const m = machine("win32", w);
  m.env = { ...m.env, PATH: "c:\\users\\u\\appdata\\roaming\\npm" };
  const plan = R.planReplace(m);
  assert.deepEqual(plan.refusals, []);
  assert.ok(plan.facts!.source.dir);
});

test("L10: this product installed by another package manager is used, not installed again with npm", () => {
  const w = installedOther("linux");
  w.files.set(`/home/u/.bun/install/global/node_modules/${SELF.npm}/package.json`, JSON.stringify({ name: SELF.npm, version: "3.1.0" }));
  w.files.set(`/home/u/.bun/install/global/node_modules/${SELF.npm}/dist/index.js`, "// cli");
  const m = machine("linux", w);
  assert.equal(R.runReplace(m, R.planReplace(m)).ok, true);
  assert.equal(w.calls.some((c) => c.startsWith(`npm install -g ${SELF.npm}`)), false);
  assert.equal(w.files.get(`${ROOTS.linux}/active-cli`), `/home/u/.bun/install/global/node_modules/${SELF.npm}/dist/index.js\n`);
});

// ---------- tests that stayed green when the behaviour was removed ----------

test("gap: a hosted session and a tmux session block, a dead one does not", () => {
  const hosted = installedOther("darwin");
  hosted.files.set(`${ROOTS.darwin}/host/sessions.json`, JSON.stringify({ a: { key: "claude/work/s1", window: "@7" } }));
  hosted.windows.add("@7");
  refuses(hosted, "darwin", /hosted session is running \(claude\/work\/s1\)/);
  const tmux = installedOther("darwin");
  tmux.files.set(`${ROOTS.darwin}/tmux-sessions.json`, JSON.stringify({ "asw-claude-work": { provider: "claude", profile: "work" } }));
  tmux.tmux.add("asw-claude-work");
  refuses(tmux, "darwin", /session is running in tmux \(asw-claude-work\)/);
  const dead = installedOther("darwin");
  dead.files.set(`${ROOTS.darwin}/host/sessions.json`, JSON.stringify({ a: { key: "k", window: "@9" } }));
  dead.files.set(`${ROOTS.darwin}/tmux-sessions.json`, JSON.stringify({ "asw-x": {} }));
  assert.deepEqual(R.planReplace(machine("darwin", dead)).refusals, []);
});

test("gap: an abort keeps any file changed since the replace wrote it, not only settings", () => {
  const w = installedOther("darwin");
  const m = machine("darwin", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "autostart", recorded: true }));
  const gui = `${ROOTS.darwin}/gui-settings.json`;
  w.files.set(gui, JSON.stringify({ autostart: { state: "disabled", by: "user" } }));
  const out = R.abortReplace(m);
  assert.equal(w.files.get(gui), JSON.stringify({ autostart: { state: "disabled", by: "user" } }));
  assert.ok(out.notes.some((n) => n.includes(gui)));
});

test("gap: the other product's npm package in a second global folder refuses", () => {
  const w = installedOther("darwin");
  w.files.set("/Users/u/.npmrc", "prefix=/Users/u/.npm-global\n");
  w.files.set(`/Users/u/.npm-global/lib/node_modules/${OTHER.npm}/package.json`, JSON.stringify({ name: OTHER.npm }));
  refuses(w, "darwin", /managed outside npm's global folder: .*\.npm-global/);
});

test("gap: finish fails, and keeps the intent record, while something of the other product is left", () => {
  const w = installedOther("darwin");
  const m = machine("darwin", w);
  m.trash = () => {}; // the bundle cannot be moved
  const out = R.runReplace(m, R.planReplace(m));
  assert.equal(out.ok, false);
  assert.match(out.error!, /finish: still found: desktop app/);
  assert.ok(w.files.has(`${ROOTS.darwin}/replace.json`));
});

test("gap: an owner record of this product from before does not count as this replace's commit", () => {
  const w = installedOther("darwin");
  const m = machine("darwin", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "commit", recorded: false, started: true }));
  w.files.set(`${ROOTS.darwin}/owner.json`, JSON.stringify({ v: 1, product: SELF.npm, generation: 99, command: null, service: "x", autostart: "x", since: "x" }));
  assert.equal(R.abortReplace(m).ok, true, "generation 99 is not the one this replace writes");
});

test("gap: the replace id rides on the uninstall and on the undo's install", () => {
  const w = installedOther("darwin");
  const m = machine("darwin", w);
  assert.throws(() => R.runReplace(m, R.planReplace(m), { step: "source-package", recorded: true }));
  assert.ok(w.calls.includes(`npm uninstall -g ${OTHER.npm} (replace)`));
  R.abortReplace(m);
  assert.ok(w.calls.includes(`npm install -g ${OTHER.npm}@2.14.3 (replace)`));
});

test("gap: the owner record names the other product, nothing of it is installed: the replace takes the folder", () => {
  const w = newWorld();
  w.pids.clear();
  w.files.set("/opt/homebrew/bin/node", "");
  w.files.set(`${ROOTS.darwin}/owner.json`, JSON.stringify({ v: 1, product: OTHER.npm, generation: 4, command: null, service: OTHER.label, autostart: OTHER.bundleId, since: "x" }));
  const m = machine("darwin", w);
  const plan = R.planReplace(m);
  assert.deepEqual(plan.refusals, []);
  assert.equal(R.runReplace(m, plan).ok, true);
  assert.equal(JSON.parse(w.files.get(`${ROOTS.darwin}/owner.json`)!).product, SELF.npm);
});

test("a shell startup file that loads the integration through the other product's command is named afterwards, never edited", () => {
  const w = installedOther("linux");
  const line = `eval "$(${cmdOf(OTHER)} shellenv)"\n`;
  w.files.set("/home/u/.zshrc", `export A=1\n${line}`);
  w.files.set("/home/u/.bashrc", "export B=2\n");
  const m = machine("linux", w);
  const out = R.runReplace(m, R.planReplace(m));
  assert.equal(out.ok, true);
  const notes = out.notes.filter((n) => n.includes("shellenv"));
  assert.equal(notes.length, 1, out.notes.join("\n"));
  assert.match(notes[0], /\/home\/u\/\.zshrc/);
  assert.ok(notes[0].includes(`${cmdOf(SELF)} shellenv install`), notes[0]);
  assert.equal(w.files.get("/home/u/.zshrc"), `export A=1\n${line}`, "the file is untouched");
});

// ---------- entries in the person's host configs that name the other product's command by path ----------

/** Plan lines that name an entry of the person's own. */
const reported = (lines: string[]) => lines.filter((l) => l.startsWith("leave unchanged: "));

/** The settings file without its managed hooks: what the person wrote. */
function ownPart(text: string): unknown {
  const d = JSON.parse(text);
  const hooks: Record<string, unknown> = {};
  for (const [event, groups] of Object.entries(d.hooks ?? {})) {
    hooks[event] = (groups as { hooks: { asw_managed?: boolean }[] }[]).map((g) => ({ ...g, hooks: g.hooks.filter((h) => h.asw_managed !== true) }));
  }
  return { hooks, mcpServers: d.mcpServers };
}

/** The other product's command in npm's global bin folder, which the uninstall removes. */
const shimOf = (platform: Platform, ext = ".cmd") => (platform === "win32" ? `${LAYOUT.win32.bin}\\${cmdOf(OTHER)}${ext}` : `${LAYOUT[platform].bin}/${cmdOf(OTHER)}`);
const pkgOf = (platform: Platform) => (platform === "win32" ? path.win32 : path.posix).join(LAYOUT[platform].npmRoot, ...OTHER.npm.split("/"));

/** A world whose profiles' own host configs run the other product by a removed path, by bare name, by a wrapper of the person's own, and through managed hooks. */
function withPathEntries(platform: Platform): { w: World; files: Record<string, string>; secrets: string[]; project: string } {
  const w = installedOther(platform);
  const P = platform === "win32" ? path.win32 : path.posix;
  const root = ROOTS[platform];
  const other = cmdOf(OTHER);
  const settings = P.join(root, "claude", "work", "config", "settings.json");
  const claudeJson = P.join(root, "claude", "work", "config", ".claude.json");
  const broken = P.join(root, "claude", "home", "config", ".claude.json");
  const toml = P.join(root, "codex", "main", "config", "config.toml");
  const s = JSON.parse(w.files.get(settings)!);
  // Windows paths differ in case: the shim is named in upper case.
  const shim = platform === "win32" ? `${LAYOUT.win32.bin}\\${other.toUpperCase()}.cmd` : shimOf(platform);
  const line = platform === "win32" ? `"${shim}" __hook-event` : `${shim} __hook-event`;
  const wrapper = platform === "win32" ? `C:\\Tools\\${other}.exe` : `/usr/local/bin/${other}`;
  // The managed hooks run the other product by its full path too: they are carried over, never named.
  s.hooks.Stop[0].hooks[0].command = line;
  s.hooks.SessionStart = [{ hooks: [{ type: "command", command: line }] }];
  s.hooks.Notification = [{ hooks: [{ type: "command", command: `${other} __hook-event` }] }];
  s.hooks.PreToolUse = [{ hooks: [{ type: "command", command: line, asw_managed: true }] }];
  s.hooks.UserPromptSubmit = [{ hooks: [{ type: "command", command: `${wrapper} __hook-event` }] }];
  s.mcpServers = { fromSettings: { command: shim, env: { KEY: "settings-secret-789" } } };
  w.files.set(settings, JSON.stringify(s));
  const project = platform === "win32" ? "C:\\code\\a" : "/code/a";
  w.files.set(claudeJson, JSON.stringify({
    oauthAccount: { emailAddress: "a@example.com" },
    mcpServers: {
      linked: { command: shim, args: ["mcp"], env: { API_KEY: "sk-secret-123" } },
      bare: { command: other, args: ["mcp"] },
      viaNode: { command: LAYOUT[platform].node, args: [P.join(pkgOf(platform), "dist", "index.js"), "mcp"] },
      ownWrapper: { command: wrapper },
    },
    projects: { [project]: { mcpServers: { scoped: { command: shim } } } },
  }));
  w.files.set(broken, "{not json");
  const tomlShim = platform === "win32" ? shimOf("win32", ".ps1").replace(/\\/g, "\\\\") : shimOf(platform);
  w.files.set(toml, `model = "o3"\r\n\r\n[mcp_servers.agents]\r\ncommand = "${tomlShim}"\r\nargs = ["mcp"]\r\nenv = { TOKEN = "tok-secret-456" }\r\n\r\n[mcp_servers.bareToml]\r\ncommand = "${other}"\r\n\r\n[mcp_servers.wrapped]\r\ncommand = '${wrapper}'\r\n`);
  return { w, files: { settings, claudeJson, toml }, secrets: ["sk-secret-123", "tok-secret-456", "settings-secret-789", "a@example.com"], project };
}

for (const platform of ["darwin", "win32"] as const) {
  test(`${platform}: an entry of the person's own that runs ${OTHER.name} by a removed full path is named once in the plan and once afterwards, never changed`, () => {
    const { w, files, secrets, project } = withPathEntries(platform);
    const before = new Map(Object.values(files).map((f) => [f, w.files.get(f)!]));
    const P = platform === "win32" ? path.win32 : path.posix;
    const shim = platform === "win32" ? `${LAYOUT.win32.bin}\\${cmdOf(OTHER).toUpperCase()}.cmd` : shimOf(platform);
    // [file, entry, path]
    const expected: [string, string, string][] = [
      [files.settings, "hook SessionStart", shim],
      [files.settings, "MCP server fromSettings", shim],
      [files.claudeJson, "MCP server linked", shim],
      [files.claudeJson, "MCP server viaNode", P.join(pkgOf(platform), "dist", "index.js")],
      [files.claudeJson, `MCP server scoped (project ${project})`, shim],
      [files.toml, "MCP server agents", shimOf(platform, ".ps1")],
    ];
    const m = machine(platform, w);
    const plan = R.planReplace(m);
    assert.deepEqual(plan.refusals, []);
    const lines = reported(plan.actions);
    const allPlan = lines.join("\n");
    for (const [file, entry, p] of expected) {
      const hit = lines.filter((l) => l.includes(`${file}: ${entry} runs ${p}, which stops working`));
      assert.equal(hit.length, 1, `${entry} in ${file} (${p}):\n${allPlan}`);
      assert.ok(hit[0].includes(`\`${cmdOf(SELF)}\``), `says what to change it to: ${hit[0]}`);
    }
    assert.equal(lines.length, expected.length, `only the entries with a removed path:\n${allPlan}`);
    const out = R.runReplace(m, plan);
    assert.equal(out.ok, true, out.error);
    const notes = out.notes.filter((n) => / (MCP servers?|hooks?) "/.test(n));
    const allNotes = notes.join("\n");
    // One note per file and kind, each entry named once.
    const once = (file: string, kind: RegExp, names: string[]) => {
      const hit = notes.filter((n) => n.startsWith(`${file}: the `) && kind.test(n));
      assert.equal(hit.length, 1, `${file} ${kind}:\n${allNotes}`);
      for (const name of names) assert.equal(notes.filter((n) => n.includes(name)).length, 1, `${name} once:\n${allNotes}`);
      assert.ok(hit[0].includes(`\`${cmdOf(SELF)}\``) && hit[0].includes("check its arguments"), hit[0]);
    };
    once(files.settings, /the hook "SessionStart" runs/, [`"SessionStart"`]);
    once(files.settings, /the MCP server "fromSettings" runs/, [`"fromSettings"`]);
    once(files.claudeJson, /the MCP servers /, [`"linked"`, `"viaNode"`, `"scoped" (project ${project})`]);
    once(files.toml, /the MCP server "agents" runs/, [`"agents"`]);
    assert.equal(notes.length, 4, allNotes);
    for (const name of ["Notification", "PreToolUse", "Stop", "UserPromptSubmit", "bare", "ownWrapper", "bareToml", "wrapped"]) {
      assert.equal(allNotes.includes(`"${name}"`) || allPlan.includes(` ${name} `) || allPlan.includes(` ${name}\n`), false, `${name} is not named:\n${allPlan}\n${allNotes}`);
    }
    for (const secret of secrets) assert.equal(`${allPlan}\n${out.notes.join("\n")}`.includes(secret), false, `no other field of an entry is printed (${secret})`);
    assert.deepEqual(ownPart(w.files.get(files.settings)!), ownPart(before.get(files.settings)!), "the person's own hooks and servers are untouched");
    for (const file of [files.claudeJson, files.toml]) assert.equal(w.files.get(file), before.get(file), `${file} is untouched`);
  });
}

test("a host config that cannot be read or parsed is skipped, not fatal", () => {
  for (const toml of ["\0unreadable", "[mcp_servers.x\ncommand = \"/usr/local/bin\n= = ]]["]) {
    const { w, files } = withPathEntries("linux");
    // "\0unreadable" makes the fake machine's read throw (EACCES).
    w.files.set(files.claudeJson, "\0unreadable");
    w.files.set(files.toml, toml);
    // The settings file keeps its managed hooks (they are carried over) and loses the person's own entries.
    const s = JSON.parse(w.files.get(files.settings)!);
    s.hooks = { Stop: s.hooks.Stop, PreToolUse: s.hooks.PreToolUse };
    delete s.mcpServers;
    w.files.set(files.settings, JSON.stringify(s));
    const m = machine("linux", w);
    const plan = R.planReplace(m);
    assert.deepEqual(plan.refusals, []);
    assert.deepEqual(reported(plan.actions), [], plan.actions.join("\n"));
    const out = R.runReplace(m, plan);
    assert.equal(out.ok, true, out.error);
  }
});

// Review of PR #100: a profile's settings.json that cannot be read or parsed was dropped from the
// managed-hook transfer without a word, so its hooks went on running the uninstalled product.
test("a Claude profile's settings.json that cannot be read or parsed refuses the replace, naming the file", () => {
  for (const settings of ["\0unreadable", "{ broken"]) {
    const w = installedOther("linux");
    const file = path.posix.join(ROOTS.linux, "claude", "work", "config", "settings.json");
    assert.ok(w.files.has(file), "the profile has a settings file");
    w.files.set(file, settings);
    refuses(w, "linux", new RegExp(`Cannot read ${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  }
  // A profile without a settings file has no hooks to carry: no refusal.
  const none = installedOther("linux");
  none.files.delete(path.posix.join(ROOTS.linux, "claude", "work", "config", "settings.json"));
  assert.deepEqual(R.planReplace(machine("linux", none)).refusals, []);
});

/** The entries `pathEntries` finds with the other product installed and these files added. */
function scan(platform: Platform, add: Record<string, string>, sourceDir: string | null = pkgOf(platform)): { file: string; entry: string; path: string }[] {
  const w = installedOther(platform);
  const P = platform === "win32" ? path.win32 : path.posix;
  // A key starting with `/` is an absolute path; any other is under the state folder.
  for (const [rel, text] of Object.entries(add)) w.files.set(rel.startsWith("/") ? rel : P.join(ROOTS[platform], ...rel.split("/")), text);
  const m = machine(platform, w);
  return R.pathEntries(m, LAYOUT[platform].npmRoot, sourceDir).map((e) => ({ file: e.file, entry: e.entry, path: e.path }));
}
const TOML = "codex/main/config/config.toml";
const CLAUDE = "claude/work/config/.claude.json";
const SETTINGS = "claude/work/config/settings.json";

test("F1: TOML sub-tables are not servers, comments are not values, a header may carry a comment", () => {
  const shim = shimOf("darwin");
  const found = scan("darwin", {
    [TOML]: [
      `[mcp_servers.demo] # the demo`,
      `command = "node" # "${pkgOf("darwin")}/dist/index.js"`,
      `args = [ ] # ["${pkgOf("darwin")}/dist/index.js"]`,
      `[mcp_servers.demo.env]`,
      `command = "${shim}"`,
      `[mcp_servers."a.b".env]`,
      `command = "${shim}"`,
      `[mcp_servers."a.b"]   # a quoted name is one server`,
      `command = "${shim}" # trailing`,
      `[[mcp_servers.list]]`,
      `command = "${shim}"`,
    ].join("\n"),
  });
  assert.deepEqual(found.map((e) => [e.entry, e.path]), [["MCP server a.b", shim]]);
});

test("F2: a 200 000-element args line and an array without its closing bracket neither throw nor break the run", () => {
  const big = `[mcp_servers.big]\ncommand = "/opt/homebrew/bin/node"\nargs = ["${pkgOf("darwin")}/dist/index.js"${', "x"'.repeat(200_000)}]\n`;
  const found = scan("darwin", { [TOML]: big, [CLAUDE]: JSON.stringify({ mcpServers: { big: { command: "node", args: [`${pkgOf("darwin")}/dist/index.js`, ...Array(200_000).fill("x")] } } }) });
  assert.deepEqual(found.map((e) => e.entry).sort(), ["MCP server big", "MCP server big"]);
  const open = scan("darwin", { [TOML]: `[mcp_servers.open]\ncommand = "/opt/homebrew/bin/node"\nargs = ["${pkgOf("darwin")}/dist/index.js",\n"mcp"\n[mcp_servers.next]\ncommand = "${shimOf("darwin")}"\n` });
  assert.ok(open.some((e) => e.entry === "MCP server next"), JSON.stringify(open));
});

test("F2: the scan never makes finish fail once the package is removed", () => {
  const { w } = withPathEntries("darwin");
  const m = machine("darwin", w);
  const list = m.list;
  let fired = 0;
  // Every read of the profiles fails once the other package is uninstalled.
  m.list = (dir) => {
    if (w.calls.some((c) => c.startsWith("npm uninstall")) && /[\\/](claude|codex|antigravity)$/.test(dir)) {
      fired++;
      throw new Error("EIO");
    }
    return list(dir);
  };
  const plan = R.planReplace(m);
  assert.equal(reported(plan.actions).length > 0, true);
  const out = R.runReplace(m, plan);
  assert.equal(out.ok, true, out.error);
  assert.ok(fired > 0, "the injected failure fired during the finish");
});

test("F3: TOML multiline args arrays are read, and \\u / \\U escapes are decoded", () => {
  const other = cmdOf(OTHER);
  const found = scan("darwin", {
    [TOML]: [
      `[mcp_servers.multi]`,
      `command = "/opt/homebrew/bin/node"`,
      `args = [`,
      `  "${pkgOf("darwin")}/dist/index.js", # the entry`,
      `  "mcp",`,
      `]`,
      `[mcp_servers.small]`,
      `command = "/opt/homebrew/bin/${other.replace("-", "\\u002D")}"`,
      `[mcp_servers.large]`,
      `command = "/opt/homebrew/bin/${other.replace("-", "\\U0000002d")}"`,
    ].join("\n"),
  });
  assert.deepEqual(found.map((e) => [e.entry, e.path]), [
    ["MCP server multi", `${pkgOf("darwin")}/dist/index.js`],
    ["MCP server small", shimOf("darwin")],
    ["MCP server large", shimOf("darwin")],
  ]);
});

test("F4: an MCP command is one path; a hook line is a shell line with escapes and separators", () => {
  const other = cmdOf(OTHER);
  const spaced = `${pkgOf("win32")}\\dist\\my tools\\run.cmd`;
  const win = scan("win32", {
    [CLAUDE]: JSON.stringify({ mcpServers: { spaced: { command: spaced } } }),
    [TOML]: `[mcp_servers.spaced]\ncommand = '${spaced}'\n`,
  });
  assert.deepEqual(win.map((e) => [e.entry, e.path]), [["MCP server spaced", spaced], ["MCP server spaced", spaced]]);
  const hook = (command: string) => ({ hooks: [{ type: "command", command }] });
  const pkg = pkgOf("darwin");
  const shim = shimOf("darwin");
  const posix = scan("darwin", {
    [SETTINGS]: JSON.stringify({ hooks: {
      Escaped: [hook(`${pkg}/my\\ dir/index.js mcp`)],
      Semicolon: [hook(`${shim}; true`)],
      And: [hook(`true&&${shim} x`)],
      Or: [hook(`false || ${shim}`)],
      Pipe: [hook(`echo hi|${shim}`)],
      Background: [hook(`${shim}& wait`)],
      Bare: [hook(`${other}; true`)],
    } }),
  });
  assert.deepEqual(posix.map((e) => [e.entry, e.path]), [
    ["hook Escaped", `${pkg}/my dir/index.js`],
    ["hook Semicolon", shim],
    ["hook And", shim],
    ["hook Or", shim],
    ["hook Pipe", shim],
    ["hook Background", shim],
  ]);
});

test("F5: a path is normalised before the check; Windows paths compare without case; a UNC wrapper is not named", () => {
  const pkg = pkgOf("darwin");
  const darwin = scan("darwin", { [CLAUDE]: JSON.stringify({ mcpServers: {
    climbed: { command: "node", args: [`${pkg}/lib/../dist/index.js`] },
    left: { command: "node", args: [`${pkg}/../elsewhere/index.js`] },
    shimClimbed: { command: `/opt/homebrew/lib/../bin/${cmdOf(OTHER)}` },
  } }) });
  assert.deepEqual(darwin.map((e) => e.entry), ["MCP server climbed", "MCP server shimClimbed"]);
  const unc = scan("win32", { [CLAUDE]: JSON.stringify({ mcpServers: {
    slashes: { command: `//server/share/${cmdOf(OTHER).toUpperCase()}.CMD` },
    backslashes: { command: `\\\\server\\share\\${cmdOf(OTHER).toUpperCase()}.EXE` },
    insideUpper: { command: "node.exe", args: [`${pkgOf("win32").toUpperCase()}\\dist\\index.js`] },
    shimForward: { command: shimOf("win32").replace(/\\/g, "/").toUpperCase() },
  } }) });
  assert.deepEqual(unc.map((e) => e.entry), ["MCP server insideUpper", "MCP server shimForward"]);
});

test("F6: args only after a node command and only the first; mcpServers must be an object; only command hooks", () => {
  const pkg = `${pkgOf("darwin")}/dist/index.js`;
  const shim = shimOf("darwin");
  const found = scan("darwin", {
    [CLAUDE]: JSON.stringify({ mcpServers: {
      shell: { command: "/bin/sh", args: [pkg] },
      second: { command: "node", args: ["--inspect", pkg] },
      first: { command: "/opt/homebrew/bin/node", args: [pkg] },
    }, projects: { "/code/a": { mcpServers: [{ command: shim }] } } }),
    [SETTINGS]: JSON.stringify({ mcpServers: [{ command: shim }], hooks: {
      Http: [{ hooks: [{ type: "http", command: shim }] }],
      Prompt: [{ hooks: [{ type: "prompt", command: shim }] }],
      Untyped: [{ hooks: [{ command: shim }] }],
    } }),
    [TOML]: `[mcp_servers.shell]\ncommand = "/bin/sh"\nargs = ["${pkg}"]\n[mcp_servers.second]\ncommand = "node"\nargs = ["--inspect", "${pkg}"]\n`,
  });
  assert.deepEqual(found.map((e) => e.entry).sort(), ["MCP server first", "hook Untyped"]);
});

test("R2-1: a TOML multiline string spans lines; nothing inside it is a header or a key", () => {
  const shim = shimOf("darwin");
  for (const q of [`"""`, `'''`]) {
    const found = scan("darwin", {
      [TOML]: [
        `[mcp_servers.real]`,
        `command = "/opt/homebrew/bin/node"`,
        `env = { NOTE = ${q}`,
        `[mcp_servers.customer-token]`,
        `command = "${shim}"`,
        `args = ["${pkgOf("darwin")}/dist/index.js"]`,
        `${q} }`,
        `description = ${q}one line ${q}`,
        `[mcp_servers.after]`,
        `command = "${shim}"`,
      ].join("\n"),
    });
    assert.deepEqual(found.map((e) => e.entry), ["MCP server after"], `${q}: ${JSON.stringify(found)}`);
  }
});

test("R2-5: quoted keys count, non-string values are ignored, a header is exactly [ key-path ]", () => {
  const shim = shimOf("darwin");
  const pkg = `${pkgOf("darwin")}/dist/index.js`;
  const found = scan("darwin", {
    [TOML]: [
      `[mcp_servers.dq]`,
      `"command" = "${shim}"`,
      `[mcp_servers.sq]`,
      `'command' = "/opt/homebrew/bin/node"`,
      `'args' = ["${pkg}"]`,
      `[mcp_servers.table]`,
      `command = { label = "${shim}" }`,
      `[mcp_servers.mixed]`,
      `command = "node"`,
      `args = ["${pkg}", { a = 1 }]`,
      `[mcp_servers.prev]`,
      `[mcp_servers.demo]]`,
      `command = "${shim}"`,
    ].join("\n"),
  });
  assert.deepEqual(found.map((e) => e.entry), ["MCP server dq", "MCP server sq"]);
});

test("R2-6: an open multiline args array of 50 000 lines is scanned once, quickly", () => {
  const pkg = `${pkgOf("darwin")}/dist/index.js`;
  const text = `[mcp_servers.long]\ncommand = "/opt/homebrew/bin/node"\nargs = [\n  "${pkg}",\n${'  "x",\n'.repeat(50_000)}]\n[mcp_servers.next]\ncommand = "${shimOf("darwin")}"\n`;
  const started = Date.now();
  const found = scan("darwin", { [TOML]: text });
  const took = Date.now() - started;
  assert.deepEqual(found.map((e) => e.entry), ["MCP server long", "MCP server next"]);
  assert.ok(took < 2000, `took ${took} ms`);
});

test("R2-2: in a hook line only the executable of each command, and node's first argument, are candidates", () => {
  const shim = shimOf("darwin");
  const pkg = pkgOf("darwin");
  const hook = (command: string) => ({ hooks: [{ type: "command", command }] });
  const found = scan("darwin", {
    [SETTINGS]: JSON.stringify({ hooks: {
      Comment: [hook(`echo ready # ${shim}`)],
      Printf: [hook(`printf '%s' '${pkg}/x'`)],
      Argument: [hook(`cat ${shim}`)],
      Subshell: [hook(`(${shim} mcp)`)],
      Group: [hook(`{ ${shim} mcp; }`)],
      Assigned: [hook(`TOKEN=abc DEBUG=1 ${shim} mcp`)],
      Node: [hook(`/opt/homebrew/bin/node ${pkg}/dist/index.js mcp`)],
      NodeFlag: [hook(`node --inspect ${pkg}/dist/index.js`)],
      AfterPipe: [hook(`echo x | ${shim}`)],
    } }),
  });
  assert.deepEqual(found.map((e) => [e.entry, e.path]), [
    ["hook Subshell", shim],
    ["hook Group", shim],
    ["hook Assigned", shim],
    ["hook Node", `${pkg}/dist/index.js`],
    ["hook AfterPipe", shim],
  ]);
});

test("R2-3: a Windows \\\\?\\ prefix is removed before comparing", () => {
  const found = scan("win32", { [CLAUDE]: JSON.stringify({ mcpServers: {
    long: { command: `\\\\?\\${shimOf("win32")}` },
    longInside: { command: "node", args: [`\\\\?\\${pkgOf("win32")}\\dist\\index.js`] },
    longUnc: { command: `\\\\?\\UNC\\server\\share\\${cmdOf(OTHER)}.cmd` },
  } }) });
  assert.deepEqual(found.map((e) => e.entry), ["MCP server long", "MCP server longInside"]);
});

test("R2-4: with no uninstall scheduled the scan names nothing, in the plan and afterwards", () => {
  assert.deepEqual(scan("darwin", { [CLAUDE]: JSON.stringify({ mcpServers: { s: { command: shimOf("darwin") } } }) }, null), []);
  const w = newWorld();
  w.pids.clear();
  w.files.set("/opt/homebrew/bin/node", "");
  w.files.set(`${ROOTS.darwin}/owner.json`, JSON.stringify({ v: 1, product: OTHER.npm, generation: 4, command: null, service: OTHER.label, autostart: OTHER.bundleId, since: "x" }));
  w.files.set(`${ROOTS.darwin}/claude/work/config/.claude.json`, JSON.stringify({ mcpServers: { s: { command: shimOf("darwin") }, n: { command: "node", args: [`${pkgOf("darwin")}/dist/index.js`] } } }));
  w.files.set("/Users/u/.claude.json", JSON.stringify({ mcpServers: { h: { command: shimOf("darwin") } } }));
  const m = machine("darwin", w);
  const plan = R.planReplace(m);
  assert.deepEqual(plan.refusals, []);
  assert.equal(plan.facts!.source.dir, null);
  assert.deepEqual(reported(plan.actions), [], plan.actions.join("\n"));
  const out = R.runReplace(m, plan);
  assert.equal(out.ok, true, out.error);
  assert.deepEqual(out.notes.filter((n) => /MCP server/.test(n)), []);
});

test("R2-8: a project folder is followed only when its record is a plain object", () => {
  const shim = shimOf("darwin");
  const found = scan("darwin", {
    "/Users/u/.claude.json": JSON.stringify({ projects: { "/code/b": true, "/code/c": {}, "/code/d": ["x"] } }),
    "/code/b/.mcp.json": JSON.stringify({ mcpServers: { b: { command: shim } } }),
    "/code/c/.mcp.json": JSON.stringify({ mcpServers: { c: { command: shim } } }),
    "/code/d/.mcp.json": JSON.stringify({ mcpServers: { d: { command: shim } } }),
  });
  assert.deepEqual(found.map((e) => e.entry), ["MCP server c"]);
});

for (const platform of ["darwin", "linux", "win32"] as const) {
  test(`${platform}: an MCP entry that names the other product's command by full path is named afterwards, never edited`, () => {
    const L = LAYOUT[platform];
    const P = platform === "win32" ? path.win32 : path.posix;
    const w = installedOther(platform);
    const full = platform === "win32" ? P.join(L.bin, `${cmdOf(OTHER)}.cmd`) : P.join(L.bin, cmdOf(OTHER));
    const entry = (command: string) => ({ command, args: ["mcp", "serve"], env: { TOKEN: "secret-env" } });
    const profileFile = P.join(ROOTS[platform], "claude", "work", "config", ".claude.json");
    const homeFile = P.join(L.home, ".claude.json");
    const cursorFile = P.join(L.home, ".cursor", "mcp.json");
    const project = P.join(L.home, "code", "a");
    const projectFile = P.join(project, ".mcp.json");
    const wrapper = P.join(L.home, "bin", platform === "win32" ? `${cmdOf(OTHER)}.cmd` : cmdOf(OTHER));
    const profileText = JSON.stringify({ oauthAccount: "secret-oauth", mcpServers: { switchByPath: entry(full), bare: entry(cmdOf(OTHER)), other: entry(P.join(L.bin, "something-else")), wrapper: entry(wrapper) } });
    const homeText = JSON.stringify({ projects: { [project]: { mcpServers: { projectByPath: entry(full) } } } });
    const projectText = JSON.stringify({ mcpServers: { inProject: entry(full) } });
    const cursorText = JSON.stringify({ mcpServers: { cursorByPath: entry(full) } });
    w.files.set(profileFile, profileText);
    w.files.set(homeFile, homeText);
    w.files.set(cursorFile, cursorText);
    w.files.set(projectFile, projectText);
    w.files.set(wrapper, "#!/bin/sh\n");
    const m = machine(platform, w);
    const out = R.runReplace(m, R.planReplace(m));
    assert.equal(out.ok, true, out.error);
    const notes = out.notes.filter((n) => n.includes("MCP"));
    const all = notes.join("\n");
    for (const [file, server] of [[profileFile, "switchByPath"], [homeFile, "projectByPath"], [cursorFile, "cursorByPath"], [projectFile, "inProject"]]) {
      assert.ok(notes.some((n) => n.includes(file) && n.includes(`"${server}"`)), `${file} ${server} named:\n${all}`);
    }
    assert.ok(!/"bare"|"other"|"wrapper"/.test(all), `a bare command, another program or the person's own wrapper is not named:\n${all}`);
    assert.ok(notes.every((n) => n.includes("check its arguments")), `each note warns about the arguments:\n${all}`);
    assert.ok(notes.every((n) => n.includes(cmdOf(SELF))), `each note says what to use instead:\n${all}`);
    assert.ok(!/secret/.test(out.notes.join("\n")), "no value of the files is repeated in any note");
    assert.equal(w.files.get(profileFile), profileText, "the profile file is untouched");
    assert.equal(w.files.get(homeFile), homeText, "the home file is untouched");
    assert.equal(w.files.get(cursorFile), cursorText, "the Cursor file is untouched");
    assert.equal(w.files.get(projectFile), projectText, "the project file is untouched");
  });
}

test("the intent record's rename retries a Windows sharing refusal, and only that", async () => {
  const { renameRetrying } = await import("../src/replace.js");
  const refuse = (code: string) => Object.assign(new Error(code), { code });
  let calls = 0;
  const waits: number[] = [];
  renameRetrying("a.tmp", "a", () => { if (++calls < 3) throw refuse("EPERM"); }, (ms) => void waits.push(ms), "win32");
  assert.equal(calls, 3, "two refusals, then the rename");
  assert.equal(waits.length, 2);
  calls = 0;
  assert.throws(() => renameRetrying("a.tmp", "a", () => { calls++; throw refuse("ENOENT"); }, () => {}, "win32"), /ENOENT/);
  assert.equal(calls, 1, "a missing file is not retried");
  calls = 0;
  assert.throws(() => renameRetrying("a.tmp", "a", () => { calls++; throw refuse("EPERM"); }, () => {}, "linux"), /EPERM/);
  assert.equal(calls, 1, "EPERM on POSIX is a real refusal");
  calls = 0;
  assert.throws(() => renameRetrying("a.tmp", "a", () => { calls++; throw refuse("EBUSY"); }, () => {}, "win32"), /EBUSY/);
  assert.ok(calls > 1 && calls <= 20, `bounded retries (${calls})`);
});
