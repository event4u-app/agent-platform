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
  calls: string[];
}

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
  const isDir = (p: string) => [...f.keys()].some((k) => k.startsWith(p + P.sep));
  const installPkg = (name: string, v: string) => {
    const dir = P.join(L.npmRoot, ...name.split("/"));
    f.set(P.join(dir, "package.json"), JSON.stringify({ name, version: v }));
    f.set(P.join(dir, "dist", "index.js"), "// cli");
    const shim = platform === "win32" ? P.join(L.bin, "agent-switch.cmd") : P.join(L.bin, "agent-switch");
    f.set(shim, "");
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
      if (a[0] === "list") return { status: world.loaded.has(a[1]) && ![...f.keys()].some((k) => k.endsWith(`${a[1]}.plist`)) ? 0 : 1, stdout: "" };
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
    tasklist: (a) => {
      if (a[1].startsWith("PID eq ")) {
        const pid = Number(a[1].slice(7));
        return { status: 0, stdout: world.pids.has(pid) ? `"${world.programs.get(pid) ?? "node.exe"}","${pid}"` : "INFO: No tasks are running" };
      }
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
    env: { PATH: L.bin, AGENT_SWITCH_HOST_SOCKET: "as-test" },
    sys: (p) => (platform === "win32" ? p : p),
    read: (file) => {
      const v = f.get(file);
      if (v === "\0unreadable") throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      return v ?? null;
    },
    exists: (p) => f.has(p) || isDir(p),
    list: (dir) => [...new Set([...f.keys()].filter((k) => k.startsWith(dir + P.sep)).map((k) => k.slice(dir.length + 1).split(P.sep)[0]))],
    run: (cmd, args, vars) => {
      world.calls.push([cmd, ...args, ...(vars?.AGENT_PLATFORM_REPLACE ? ["(replace)"] : [])].join(" "));
      return tools[cmd] ? tools[cmd](args) : null;
    },
    write: (file, text) => void f.set(file, text),
    create: (file, text) => (f.has(file) ? false : (f.set(file, text), true)),
    remove: removeTree,
    trash: (p) => {
      for (const k of [...f.keys()]) if (k === p || k.startsWith(p + P.sep)) {
        f.set(P.join(L.home, ".Trash", P.basename(p)) + k.slice(p.length), f.get(k)!);
        f.delete(k);
      }
    },
    pidAlive: (pid) => world.pids.has(pid),
    kill: (pid) => void world.pids.delete(pid),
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
  const world: World = { files: new Map(), loaded: new Set(), tasks: new Map(), run: new Map(), pids: new Set([4242]), programs: new Map(), running: new Set(), calls: [] };
  const f = world.files;
  const dir = P.join(L.npmRoot, ...OTHER.npm.split("/"));
  const index = P.join(dir, "dist", "index.js");
  f.set(P.join(dir, "package.json"), JSON.stringify({ name: OTHER.npm, version: "2.14.3" }));
  f.set(index, "// cli");
  f.set(L.node, "");
  f.set(platform === "win32" ? P.join(L.bin, "agent-switch.cmd") : P.join(L.bin, "agent-switch"), "");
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
  const otherHook = `${OTHER.npm.endsWith("nexus") ? `'${P.join(root, "bin", "as-hook")}' ` : ""}agent-switch __hook-event`;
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

const clone = (w: World): World => ({ files: new Map(w.files), loaded: new Set(w.loaded), tasks: new Map(w.tasks), run: new Map(w.run), pids: new Set(w.pids), programs: new Map(w.programs), running: new Set(w.running), calls: [] });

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
    else assert.match(cmds[0], /as-hook(\.exe)?' agent-switch __hook-event$/, "managed hook goes through this product's relay");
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
  assert.throws(() => R.runReplace(m, plan), /another replace started at the same time/);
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
  const commitAt = w.calls.findIndex((c) => c === `systemctl --user enable --now ${SELF.unit}`);
  const restartAt = w.calls.lastIndexOf(`systemctl --user restart ${SELF.unit}`);
  assert.ok(commitAt >= 0 && restartAt > commitAt, w.calls.join("\n"));
});
