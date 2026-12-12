// @vitest-environment node
// The window grants no more than src-tauri/capabilities.baseline.json, the
// authority it first shipped with (the shape of Agent Switch's check).
import { describe, expect, it } from "vitest";
import baselineJson from "../src-tauri/capabilities.baseline.json?raw";
import confJson from "../src-tauri/tauri.conf.json?raw";
import cargoToml from "../src-tauri/Cargo.toml?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import buildRs from "../src-tauri/build.rs?raw";

/** SHA-256 of the baseline; a wider app cannot come with a quietly wider baseline. */
const BASELINE_SHA256 = "ba4fd3eba1d359a98c88d147d16570da83f4cfdb64bdc7995021468a5b487dd8";

const capabilityFiles = import.meta.glob<string>("../src-tauri/capabilities/**/*", { query: "?raw", import: "default", eager: true });
const configFiles = Object.keys(import.meta.glob(["../src-tauri/tauri*", "../src-tauri/Tauri*"]));

interface Capability {
  identifier: string;
  windows?: string[];
  webviews?: string[];
  remote?: unknown;
  permissions: (string | { identifier: string })[];
}

const baseline = JSON.parse(baselineJson) as {
  files: string[];
  capabilities: Record<string, Capability>;
  app: Record<string, unknown>;
  plugins: Record<string, unknown>;
  commands: string[];
};
const conf = JSON.parse(confJson) as { app: Record<string, unknown>; plugins?: Record<string, unknown> };
const current = Object.entries(capabilityFiles)
  .filter(([f]) => f.endsWith(".json"))
  .map(([, s]) => JSON.parse(s) as Capability);
const registered = [.../generate_handler!\[([\s\S]*?)\]/.exec(mainRs)![1]!.matchAll(/(?:\w+::)?(\w+)\s*(?:,|$)/g)].map((m) => m[1]!).sort();
const manifestCommands = [.../commands\(&\[([\s\S]*?)\]/.exec(buildRs)![1]!.matchAll(/"(\w+)"/g)].map((m) => m[1]!).sort();

function wider(cap: Capability, base: Capability | undefined): string[] {
  if (!base) return [`new capability ${cap.identifier}`];
  const out: string[] = [];
  for (const w of cap.windows ?? []) if (!(base.windows ?? []).includes(w)) out.push(`${cap.identifier}: window ${w}`);
  for (const w of cap.webviews ?? []) out.push(`${cap.identifier}: webview ${w}`);
  if (cap.remote !== undefined) out.push(`${cap.identifier}: remote`);
  for (const p of cap.permissions) {
    if (!base.permissions.some((b) => JSON.stringify(b) === JSON.stringify(p))) out.push(`${cap.identifier}: ${JSON.stringify(p)}`);
  }
  return out;
}

describe("the window is no wider than its baseline", () => {
  it("the baseline is pinned", async () => {
    const bytes = new TextEncoder().encode(baselineJson.replace(/\r\n/g, "\n"));
    const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(hex).toBe(BASELINE_SHA256);
  });

  it("reads capabilities and config from the baseline's files, no more", () => {
    const rel = (p: string) => p.replace("../src-tauri/", "");
    expect([...Object.keys(capabilityFiles), ...configFiles].map(rel).sort()).toEqual(baseline.files);
    expect(buildRs).not.toMatch(/capabilities_path_pattern/);
  });

  it("every capability grants a subset of the baseline's", () => {
    expect(current.length).toBe(2);
    expect(current.flatMap((c) => wider(c, baseline.capabilities[c.identifier]))).toEqual([]);
  });

  it("registers and lists no command the baseline does not, and every registered command needs a grant", () => {
    expect(registered).toEqual(baseline.commands);
    expect(manifestCommands).toEqual(baseline.commands);
  });

  it("has no plugin: no shell, no opener, no file system", () => {
    expect(conf.plugins ?? {}).toEqual(baseline.plugins);
    expect(cargoToml).not.toMatch(/tauri-plugin-/);
  });

  it("keeps the app section, its CSP and windows, as the baseline has them", () => {
    expect(conf.app).toEqual(baseline.app);
    expect(String((conf.app.security as { csp?: unknown }).csp)).toContain("default-src 'self'");
  });
});
