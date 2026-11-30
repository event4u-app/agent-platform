// A stand-in for launchctl, systemctl, schtasks, reg, npm, pgrep, tasklist and
// tmux, copied to `<probe root>/bin/<tool>.mjs`. The CLIs run it instead of the
// real tool only under the isolated runner's marker. State lives in
// `<probe root>/os.json`; `npm install -g` links a package to the built app in
// this repository, so nothing is installed for real.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const tool = path.basename(fileURLToPath(import.meta.url), ".mjs");
const base = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const stateFile = path.join(base, "os.json");
const os = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : { loaded: [], tasks: {}, calls: [] };
const args = process.argv.slice(2);
os.calls.push([tool, ...args].join(" "));
const done = (status, out = "") => {
  fs.writeFileSync(stateFile, JSON.stringify(os, null, 2));
  process.stdout.write(out);
  process.exit(status);
};
const cfg = JSON.parse(fs.readFileSync(path.join(base, "machine.json"), "utf8"));
const npmRoot = cfg.npmRoot;
const pkgDir = (name) => path.join(npmRoot, ...name.split("/"));
// npm links a global package's command into <prefix>/bin (the prefix itself on Windows).
const command = process.platform === "win32" ? path.join(cfg.prefix, "agent-switch.cmd") : path.join(cfg.prefix, "bin", "agent-switch");

switch (tool) {
  case "launchctl": {
    const label = (f) => /<key>Label<\/key>\s*<string>([^<]+)/.exec(fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "")?.[1];
    if (args[0] === "load") {
      const l = label(args[1]);
      if (!l) done(1);
      os.loaded = [...new Set([...os.loaded, l])];
      done(0);
    }
    if (args[0] === "unload") {
      const l = label(args[1]);
      os.loaded = os.loaded.filter((x) => x !== l);
      done(l ? 0 : 1);
    }
    if (args[0] === "remove") done((os.loaded = os.loaded.filter((x) => x !== args[1])), 0);
    done(1);
    break;
  }
  case "systemctl": {
    const unit = args[args.length - 1];
    if (args[1] === "enable") os.loaded = [...new Set([...os.loaded, unit])];
    if (args[1] === "disable") os.loaded = os.loaded.filter((x) => x !== unit);
    done(0);
    break;
  }
  case "schtasks": {
    const name = args[args.indexOf("/tn") + 1];
    if (args[0] === "/query") done(os.tasks[name] ? 0 : 1, os.tasks[name] ?? "");
    if (args[0] === "/delete") done(os.tasks[name] ? (delete os.tasks[name], 0) : 1);
    if (args[0] === "/run") done(os.tasks[name] ? 0 : 1);
    if (args[0] === "/create") {
      if (args.includes("/xml")) os.tasks[name] = fs.readFileSync(args[args.indexOf("/xml") + 1], "utf8");
      else {
        const m = /^"([^"]*)"\s*(.*)$/.exec(args[args.indexOf("/tr") + 1]);
        os.tasks[name] = `<Task><Actions><Exec><Command>"${m[1]}"</Command><Arguments>${m[2]}</Arguments></Exec></Actions></Task>`;
      }
      done(0);
    }
    done(1);
    break;
  }
  case "npm": {
    if (args[0] === "root") done(0, `${npmRoot}\n`);
    const name = args[2].replace(/@[^@/]*$/, "");
    if (args[0] === "uninstall") {
      // The package is a link to the built app: remove the link, never what it points at.
      const st = fs.lstatSync(pkgDir(name), { throwIfNoEntry: false });
      if (st?.isSymbolicLink()) fs.unlinkSync(pkgDir(name));
      else if (st) done(1, "not a link");
      fs.rmSync(command, { force: true });
      done(0);
    }
    if (args[0] === "install") {
      const app = cfg.apps[name];
      if (!app) done(1);
      // npm refuses another package's command.
      if (Object.keys(cfg.apps).some((n) => n !== name && fs.existsSync(path.join(pkgDir(n), "package.json")))) done(1, "EEXIST");
      // npm runs the package's preinstall as it would for a global install.
      const pre = spawnSync(process.execPath, [path.join(app, "scripts", "preinstall.mjs")], { env: { ...process.env, npm_config_global: "true", npm_config_prefix: cfg.prefix }, encoding: "utf8" });
      if (pre.status !== 0) {
        process.stderr.write(pre.stderr);
        done(pre.status ?? 1);
      }
      fs.mkdirSync(path.dirname(pkgDir(name)), { recursive: true });
      fs.symlinkSync(app, pkgDir(name), "junction");
      fs.mkdirSync(path.dirname(command), { recursive: true });
      fs.writeFileSync(command, `# ${name}\n`);
      done(0);
    }
    done(1);
    break;
  }
  case "tasklist":
    done(0, "INFO: No tasks are running which match the specified criteria.");
    break;
  default:
    // pgrep, tmux, reg: nothing running, nothing registered.
    done(1);
}
