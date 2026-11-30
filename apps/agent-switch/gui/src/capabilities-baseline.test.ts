// @vitest-environment node
// Agent Switch grants no more than its last release before the move
// (src-tauri/capabilities.baseline.json). The one intended difference: the
// links it may open name the platform repository instead of the old one.
import { describe, expect, it } from "vitest";
import baselineJson from "../src-tauri/capabilities.baseline.json?raw";
import confJson from "../src-tauri/tauri.conf.json?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import buildRs from "../src-tauri/build.rs?raw";

/** SHA-256 of the baseline as written from the tag; changing the baseline changes this test too. */
const BASELINE_SHA256 = "c5d7843b2f83d7f0f4341d57c5f243ce8a956e18d8c1b670d44536095be0148e";

// Everything tauri-build reads as a capability (./capabilities/**/*, any format), and every config file next to tauri.conf.json.
const capabilityFiles = import.meta.glob<string>("../src-tauri/capabilities/**/*", { query: "?raw", import: "default", eager: true });
const configFiles = Object.keys(import.meta.glob(["../src-tauri/tauri*", "../src-tauri/Tauri*"]));

type Permission = string | { identifier: string; allow?: unknown[]; deny?: unknown[] };
interface Capability {
  identifier: string;
  windows?: string[];
  webviews?: string[];
  remote?: unknown;
  local?: boolean;
  platforms?: string[];
  permissions: Permission[];
}

const baseline = JSON.parse(baselineJson) as {
  tag: string;
  files: string[];
  capabilities: Record<string, Capability>;
  app: Record<string, unknown> & { security: Record<string, unknown> };
  plugins: Record<string, Record<string, unknown>>;
  commands: string[];
};
const conf = JSON.parse(confJson) as { app: Record<string, unknown> & { security: Record<string, unknown> }; plugins: Record<string, Record<string, unknown>> };
const current = Object.entries(capabilityFiles)
  .filter(([file]) => file.endsWith(".json"))
  .map(([, s]) => JSON.parse(s) as Capability);
const registered = [.../generate_handler!\[([\s\S]*?)\]/.exec(mainRs)![1]!.matchAll(/(?:\w+::)?(\w+)\s*(?:,|$)/g)].map((m) => m[1]!).sort();

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What `cap` grants beyond `base`, one line per extra grant. */
function wider(cap: Capability, base: Capability | undefined): string[] {
  if (!base) return [`new capability ${cap.identifier}`];
  const out: string[] = [];
  for (const w of cap.windows ?? []) if (!(base.windows ?? []).includes(w)) out.push(`${cap.identifier}: window ${w}`);
  for (const w of cap.webviews ?? []) if (!(base.webviews ?? []).includes(w)) out.push(`${cap.identifier}: webview ${w}`);
  if (cap.remote !== undefined && !same(cap.remote, base.remote)) out.push(`${cap.identifier}: remote ${JSON.stringify(cap.remote)}`);
  if (cap.local === false && base.local !== false) out.push(`${cap.identifier}: local flag`);
  if (base.platforms && (!cap.platforms || cap.platforms.some((p) => !base.platforms!.includes(p)))) out.push(`${cap.identifier}: platforms`);
  for (const p of cap.permissions) {
    if (typeof p === "string") {
      if (!base.permissions.includes(p)) out.push(`${cap.identifier}: ${p}`);
      continue;
    }
    const b = base.permissions.find((x): x is Exclude<Permission, string> => typeof x === "object" && x.identifier === p.identifier);
    // A scoped grant is no wider when its bare form was already granted without a scope.
    if (!b) {
      if (!base.permissions.includes(p.identifier)) out.push(`${cap.identifier}: ${p.identifier}`);
      continue;
    }
    for (const entry of p.allow ?? []) if (!(b.allow ?? []).some((e) => same(e, entry))) out.push(`${cap.identifier}: ${p.identifier} allows ${JSON.stringify(entry)}`);
    for (const entry of b.deny ?? []) if (!(p.deny ?? []).some((e) => same(e, entry))) out.push(`${cap.identifier}: ${p.identifier} lost deny ${JSON.stringify(entry)}`);
  }
  return out;
}

describe(`Agent Switch is no wider than ${baseline.tag}`, () => {
  it("the baseline is the release's own: three capabilities, a blanket CLI grant in main only, no CSP", async () => {
    const bytes = new TextEncoder().encode(baselineJson.replace(/\r\n/g, "\n"));
    const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(hex, "the baseline is pinned; a wider app cannot come with a wider baseline").toBe(BASELINE_SHA256);
    expect(Object.keys(baseline.capabilities).sort()).toEqual(["default", "pet", "tray"]);
    expect(baseline.app.security.csp).toBeNull();
    expect(baseline.commands.length).toBeGreaterThan(20);
  });

  it("reads capabilities and config from the same files as the release, no more", () => {
    const rel = (p: string) => p.replace("../src-tauri/", "");
    expect([...Object.keys(capabilityFiles), ...configFiles].map(rel).sort()).toEqual(baseline.files);
    expect(buildRs).not.toMatch(/capabilities_path_pattern/);
  });

  it("every capability grants a subset of the release's", () => {
    expect(current.length).toBeGreaterThan(0);
    expect(current.flatMap((c) => wider(c, baseline.capabilities[c.identifier]))).toEqual([]);
  });

  it("registers no command the release did not", () => {
    expect(registered.filter((c) => !baseline.commands.includes(c))).toEqual([]);
  });

  it("app security keeps every setting of the release, except a CSP where the release had none", () => {
    const { csp, ...rest } = conf.app.security;
    const { csp: baseCsp, ...baseRest } = baseline.app.security;
    if (baseCsp !== null) expect(csp).toEqual(baseCsp);
    expect(rest).toEqual(baseRest);
    // Windows included: a remote url or devtools on a window would widen it.
    const { security: _s, ...app } = conf.app;
    const { security: _bs, ...baseApp } = baseline.app;
    expect(app).toEqual(baseApp);
  });

  it("plugin settings are the release's, with the platform repository in the link list", () => {
    const { shell, ...plugins } = conf.plugins;
    const { shell: baseShell, ...basePlugins } = baseline.plugins;
    expect(plugins).toEqual(basePlugins);
    const { open, ...shellRest } = shell ?? {};
    const { open: baseOpen, ...baseShellRest } = baseShell ?? {};
    expect(shellRest).toEqual(baseShellRest);
    expect(String(baseOpen)).toContain("event4u-app/(agent-switch|agent-config)");
    expect(open).toBe(String(baseOpen).replace("event4u-app/(agent-switch|agent-config)", "event4u-app/(agent-platform|agent-config)"));
  });
});
