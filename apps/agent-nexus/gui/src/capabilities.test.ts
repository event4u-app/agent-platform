// What each window may call (src-tauri/capabilities/*.json against the app's
// command list).
import mainRs from "../src-tauri/src/main.rs?raw";
import buildRs from "../src-tauri/build.rs?raw";
import { describe, expect, it } from "vitest";

// Everything tauri-build reads as a capability (./capabilities/**/*, any format), and every config file next to tauri.conf.json.
const capabilityFiles = import.meta.glob<string>("../src-tauri/capabilities/**/*", { query: "?raw", import: "default", eager: true });
const configFiles = Object.keys(import.meta.glob(["../src-tauri/tauri*", "../src-tauri/Tauri*"]));
const sources = import.meta.glob<string>(["./**/*.ts", "./**/*.tsx", "!./**/*.test.ts", "!./**/*.test.tsx"], { query: "?raw", import: "default", eager: true });

type Permission = string | { identifier: string };
interface Capability {
  identifier: string;
  windows?: string[];
  webviews?: string[];
  remote?: unknown;
  permissions: Permission[];
}

const capabilities: Capability[] = Object.values(capabilityFiles).map((s) => JSON.parse(s) as Capability);

const ids = (c: Capability) => c.permissions.map((p) => (typeof p === "string" ? p : p.identifier));

/** The app commands a window may invoke: its `allow-<command>` permissions. */
function appCommands(window: string): string[] {
  return capabilities
    .filter((c) => c.windows?.includes(window))
    .flatMap(ids)
    .filter((p) => p.startsWith("allow-"))
    .map((p) => p.slice("allow-".length).replace(/-/g, "_"))
    .sort();
}

/** The commands main.rs registers (module prefix dropped). */
const registered = [.../generate_handler!\[([\s\S]*?)\]/.exec(mainRs)![1]!.matchAll(/(?:\w+::)?(\w+)\s*(?:,|$)/g)].map((m) => m[1]!).sort();

/** The commands build.rs declares to the ACL (each gets allow-/deny- permissions). */
const declared = /AppManifest::new\(\)\.commands\(COMMANDS\)/.test(buildRs)
  ? [...(/const COMMANDS: &\[&str\] = &\[([\s\S]*?)\];/.exec(buildRs)?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1]!).sort()
  : [];

/** `invoke("name")` calls in one source file (path as import.meta.glob names it). */
function invokesIn(file: string): string[] {
  return [...sources[file]!.matchAll(/invoke(?:<[^>]*>)?\(\s*"(\w+)"/g)].map((m) => m[1]!);
}

const MAIN = [
  "ac_api",
  "ac_discover",
  "ac_ensure",
  "ac_force_restart",
  "ac_open_in_browser",
  "ac_open_settings_window",
  "ac_release",
  "browser_open",
  "browsers_list",
  "cli_execute",
  "cli_kill",
  "cli_spawn",
  "cli_write",
  "crowd_start",
  "image_export",
  "image_read",
  "image_save",
  "pet_hide",
  "pet_reset_position",
  "pet_show",
  "quit",
  "restart_app",
  "set_minimize_to_dock",
  "set_tray_popover",
  "set_tray_tooltip",
  "show_window",
  "signin_window",
  "signin_window_place",
  "term_close",
  "term_open",
  "term_resize",
  "term_write",
];
const TRAY = ["cli_execute", "show_window", "tray_hide", "tray_resize"];
const PET = ["pet_hide", "pet_reset_position", "show_window"];
const allow = (commands: string[]) => commands.map((c) => `allow-${c.replace(/_/g, "-")}`);

/** Every permission of each capability, core and plugin ones included. */
const PERMISSIONS: Record<string, string[]> = {
  default: [
    "core:default",
    "core:window:allow-show",
    "core:window:allow-hide",
    "core:window:allow-set-focus",
    "core:window:allow-start-dragging",
    "autostart:allow-enable",
    "autostart:allow-disable",
    "autostart:allow-is-enabled",
    "notification:default",
    "shell:allow-open",
    "notification:allow-remove-active",
    "notification:allow-register-listener",
  ],
  tray: ["core:default", "core:window:allow-hide", "core:window:allow-set-focus", "autostart:allow-is-enabled", "shell:allow-open"],
  pet: [
    "core:default",
    "core:window:allow-set-position",
    "core:window:allow-set-size",
    "core:window:allow-outer-position",
    "core:window:allow-outer-size",
    "core:window:allow-available-monitors",
    "core:window:allow-current-monitor",
    "core:window:allow-scale-factor",
  ],
};
const APP: Record<string, string[]> = { default: MAIN, tray: TRAY, pet: PET };

describe("Nexus capabilities", () => {
  it("are the three JSON files in capabilities/, and tauri.conf.json is the only config", () => {
    expect(Object.keys(capabilityFiles).sort()).toEqual(["../src-tauri/capabilities/default.json", "../src-tauri/capabilities/pet.json", "../src-tauri/capabilities/tray.json"]);
    expect(configFiles).toEqual(["../src-tauri/tauri.conf.json"]);
    expect(buildRs).not.toMatch(/capabilities_path_pattern/);
  });

  it("each capability holds exactly its listed permissions, core and plugin ones included", () => {
    expect(capabilities.map((c) => c.identifier).sort()).toEqual(["default", "pet", "tray"]);
    for (const c of capabilities) expect([...ids(c)].sort(), c.identifier).toEqual([...PERMISSIONS[c.identifier]!, ...allow(APP[c.identifier]!)].sort());
  });

  it("says that the main window is trusted with terminal input", () => {
    const main = capabilities.find((c) => c.identifier === "default") as Capability & { description?: string };
    expect(main.description).toMatch(/trusted/);
    expect(main.description).toMatch(/terminal/);
  });

  it("every app command goes through the ACL: build.rs declares exactly what main.rs registers", () => {
    expect(registered.length).toBeGreaterThan(20);
    expect(declared).toEqual(registered);
  });

  it("each window is granted only the app commands it uses", () => {
    expect(appCommands("main")).toEqual(MAIN);
    expect(appCommands("tray")).toEqual(TRAY);
    expect(appCommands("pet")).toEqual(PET);
  });

  it("no capability names a window, webview or remote origin beyond main, tray and pet", () => {
    for (const c of capabilities) {
      expect(c.remote, c.identifier).toBeUndefined();
      expect(c.webviews, c.identifier).toBeUndefined();
      for (const w of c.windows ?? []) expect(["main", "tray", "pet"], c.identifier).toContain(w);
    }
  });

  it("no window holds the shell plugin's process permissions: CLI calls go through cli_execute and cli_spawn", () => {
    for (const c of capabilities)
      for (const p of ids(c)) if (p.startsWith("shell:")) expect(p, c.identifier).toBe("shell:allow-open");
    expect(ids(capabilities.find((c) => c.identifier === "pet")!).filter((p) => p.startsWith("shell:"))).toEqual([]);
  });

  it("only the main window may start a crowd run, and nothing grants the dialog plugin to a webview", () => {
    const holders = capabilities.filter((c) => ids(c).includes("allow-crowd-start"));
    expect(holders.map((c) => c.identifier)).toEqual(["default"]);
    expect(holders[0]!.windows).toEqual(["main"]);
    for (const c of capabilities) expect(ids(c).filter((p) => p.startsWith("dialog:")), c.identifier).toEqual([]);
  });

  it("every command the GUI invokes is registered and granted to some window", () => {
    const granted = new Set([...MAIN, ...TRAY, ...PET]);
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    for (const f of Object.keys(sources)) for (const name of invokesIn(f)) expect(granted.has(name) && registered.includes(name), `${f}: ${name}`).toBe(true);
  });

  it("the pet and tray pages invoke only what their windows are granted", () => {
    for (const name of invokesIn("./pet-main.ts")) expect(PET, name).toContain(name);
    for (const name of invokesIn("./redesign/tray/TrayApp.tsx")) expect(TRAY, name).toContain(name);
  });
});
