// What each window may call (src-tauri/capabilities/*.json against the app's
// command list).
import mainRs from "../src-tauri/src/main.rs?raw";
import buildRs from "../src-tauri/build.rs?raw";
import infoPlist from "../src-tauri/Info.plist?raw";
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
  "cli_end_input",
  "cli_execute",
  "cli_kill",
  "cli_spawn",
  "cli_write",
  "crowd_start",
  "environment_keep_forever",
  "environment_share",
  "image_export",
  "image_read",
  "image_save",
  "pet_hide",
  "pet_reset_position",
  "pet_show",
  "quit",
  "read_exchange_file",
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
  "voice_command",
  "voice_mute",
  "voice_start",
  "voice_state",
  "voice_stop",
  "voice_tone",
];
const TRAY = ["cli_execute", "environment_share", "show_window", "tray_hide", "tray_resize", "voice_mute", "voice_state"];
const PET = ["pet_hide", "pet_reset_position", "show_window", "voice_state"];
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

  it("the main window and the tray may share an environment through the native confirmation; only the main window keeps one indefinitely (environments 2.3)", () => {
    const holders = (p: string) => capabilities.filter((c) => ids(c).includes(p)).flatMap((c) => c.windows ?? []).sort();
    expect(holders("allow-environment-share")).toEqual(["main", "tray"]);
    expect(holders("allow-environment-keep-forever")).toEqual(["main"]);
    expect(PET).not.toContain("environment_share");
  });

  it("only the main window may read a match exchange file; the tray, the pet and any other window may not (boards 2.2)", () => {
    const holders = capabilities.filter((c) => ids(c).includes("allow-read-exchange-file"));
    expect(holders.map((c) => c.identifier)).toEqual(["default"]);
    expect(holders[0]!.windows).toEqual(["main"]);
    expect(TRAY).not.toContain("read_exchange_file");
    expect(PET).not.toContain("read_exchange_file");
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

describe("voice: who may drive the ear", () => {
  const VOICE = ["voice_command", "voice_mute", "voice_start", "voice_state", "voice_stop", "voice_tone"];
  const voiceIn = (window: string) => appCommands(window).filter((c) => c.startsWith("voice_"));
  const voiceRs = import.meta.glob<string>("../src-tauri/src/voice.rs", { query: "?raw", import: "default", eager: true })["../src-tauri/src/voice.rs"]!;
  const signature = (name: string) => {
    // A command that waits (the tone plays to its end) is an `async fn`; its signature is read the same way.
    const plain = voiceRs.indexOf(`pub fn ${name}(`);
    const at = plain > -1 ? plain : voiceRs.indexOf(`pub async fn ${name}(`);
    expect(at, name).toBeGreaterThan(-1);
    return voiceRs.slice(at, voiceRs.indexOf("{", at));
  };

  it("the main window drives the ear, the tray may only mute it, the pet only reads its state", () => {
    expect(voiceIn("main")).toEqual(VOICE);
    expect(voiceIn("tray")).toEqual(["voice_mute", "voice_state"]);
    expect(voiceIn("pet")).toEqual(["voice_state"]);
  });

  it("the tone before a self-opening mic takes no value and plays only a fixed system sound (OQ-V6)", () => {
    expect(signature("voice_tone")).toMatch(/fn voice_tone\(\)/);
    expect(voiceRs).toMatch(/TONE_SOUND: &str = "\/System\/Library\/Sounds\/Tink\.aiff"/);
  });

  it("what the tray may call can only close the mic: voice_mute takes no value, and unmuting is a voice_command", () => {
    expect(signature("voice_mute")).not.toMatch(/\bbool\b|\bon\s*:/);
    expect(voiceRs).toMatch(/MUTE_LINE: &str = r#"\{"cmd":"mute","on":true\}"#/);
    expect(voiceIn("tray")).not.toContain("voice_command");
    expect(signature("voice_state")).toMatch(/-> Option<String>/);
  });

  it("the main window hears the ear over a channel it passes to voice_start, and no event reaches it", () => {
    expect(signature("voice_start")).toMatch(/Channel</);
    expect(/const LISTENERS: \[&str; \d\] = \[([^\]]*)\]/.exec(voiceRs)?.[1]).toBe('"tray", "pet"');
  });

  // emit_to reaches every listener registered without a target, in any webview: only the
  // tray and the pet may listen, and the event carries the state alone.
  it("only the tray and the pet subscribe to the voice event, and Rust sends it nothing but the state", () => {
    const subscribe = /\bonVoiceLine\b|VOICE_LINE_EVENT|voice:\/\/line/;
    const users = Object.entries(sources).filter(([, raw]) => subscribe.test(raw)).map(([f]) => f).sort();
    expect(users).toEqual(["./voice/bridge.ts", "./voice/status.tsx"]);
    const importers = (mod: RegExp) => Object.entries(sources).filter(([, raw]) => mod.test(raw)).map(([f]) => f).sort();
    expect(importers(/from "[./]*\/voice\/status(\.js)?"|from "\.\/status(\.js)?"/)).toEqual(["./pet/voice.tsx", "./v3/adapter/V3TrayApp.tsx"]);
    expect(importers(/from "[./]*\/?pet\/voice(\.js)?"/)).toEqual(["./pet-main.ts"]);
    const deliver = voiceRs.slice(voiceRs.indexOf("fn deliver("), voiceRs.indexOf("\n}\n", voiceRs.indexOf("fn deliver(")));
    expect(deliver).toMatch(/for_listeners\(v\)/);
    expect(deliver).not.toMatch(/emit_to\(label, LINE_EVENT, v\)/);
  });

  it("every voice command is registered, declared to the ACL and granted only to local windows", () => {
    for (const c of VOICE) {
      expect(registered, c).toContain(c);
      expect(declared, c).toContain(c);
    }
    for (const c of capabilities) {
      expect(c.remote, c.identifier).toBeUndefined();
      const voice = ids(c).filter((p) => p.startsWith("allow-voice-") || p.startsWith("deny-voice-"));
      if (voice.some((p) => p !== "allow-voice-state")) for (const w of c.windows ?? []) expect(["main", "tray"], c.identifier).toContain(w);
    }
  });

  it("no capability file mentions a remote origin at all", () => {
    for (const [file, raw] of Object.entries(capabilityFiles)) expect(raw, file).not.toMatch(/"remote"/);
  });
});

describe("macOS microphone prompt", () => {
  const plist = infoPlist.replace(/\r\n/g, "\n");

  it("Info.plist explains the microphone before macOS asks", () => {
    const m = /<key>NSMicrophoneUsageDescription<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
    expect(m, "NSMicrophoneUsageDescription").not.toBeNull();
    const text = m![1]!;
    expect(text).toMatch(/Agent Nexus/);
    expect(text).toMatch(/only while you speak/i);
    expect(text).toMatch(/on this (computer|Mac)/i);
    expect(text).toMatch(/no audio/i);
  });

  it("keeps the existing Apple Events explanation", () => {
    expect(plist).toMatch(/<key>NSAppleEventsUsageDescription<\/key>/);
  });
});
