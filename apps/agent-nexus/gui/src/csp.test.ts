// The content security policy the packaged pages run under (tauri.conf.json),
// and what the pages and sources need from it.
import { describe, expect, it } from "vitest";
import confJson from "../src-tauri/tauri.conf.json?raw";
import indexHtml from "../index.html?raw";
import trayHtml from "../tray.html?raw";
import petHtml from "../pet.html?raw";

const conf = JSON.parse(confJson) as { app: { security: { csp?: unknown; devCsp?: unknown; dangerousDisableAssetCspModification?: unknown } } };
const security = conf.app.security;
const sources = import.meta.glob<string>(["./**/*.ts", "./**/*.tsx", "!./**/*.test.ts", "!./**/*.test.tsx"], { query: "?raw", import: "default", eager: true });

type Policy = Record<string, string[]>;

function policy(raw: unknown): Policy {
  if (raw === null || raw === undefined) return {};
  if (typeof raw === "string")
    return Object.fromEntries(
      raw
        .split(";")
        .map((d) => d.trim().split(/\s+/))
        .filter((d) => d[0])
        .map(([name, ...values]) => [name!, values]),
    );
  return Object.fromEntries(Object.entries(raw as Record<string, string | string[]>).map(([k, v]) => [k, Array.isArray(v) ? v : v.split(/\s+/)]));
}

const csp = policy(security.csp);
const devCsp = policy(security.devCsp);

/** The origins the GUI fetches from: every `fetch(\`https://host/…` in the sources. */
const fetched = [...new Set(Object.values(sources).flatMap((s) => [...s.matchAll(/fetch\(\s*`(https:\/\/[^/`$]+)/g)].map((m) => m[1]!)))].sort();

/** Every use of a browser network API, comments left out. */
const NETWORK = /(?<![\w.$])fetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bsendBeacon\b|\bimportScripts\b|\bnew\s+Worker\b/g;
const uncommented = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const networkUses = Object.fromEntries(
  Object.entries(sources)
    .map(([file, s]) => [file, (uncommented(s).match(NETWORK) ?? []).length] as const)
    .filter(([, n]) => n > 0),
);

describe("production CSP", () => {
  it("is set", () => {
    expect(security.csp).not.toBeNull();
    expect(Object.keys(csp).length).toBeGreaterThan(5);
  });

  it("denies by default and loads script only from the app", () => {
    expect(csp["default-src"]).toEqual(["'none'"]);
    expect(csp["script-src"]).toEqual(["'self'"]);
    for (const d of ["object-src", "base-uri", "form-action", "frame-src", "frame-ancestors", "worker-src"]) expect(csp[d], d).toEqual(["'none'"]);
  });

  it("connects only to the app's IPC and the two update hosts, and those are what the sources fetch", () => {
    expect([...(csp["connect-src"] ?? [])].sort()).toEqual(["http://ipc.localhost", "https://api.github.com", "https://registry.npmjs.org", "ipc:"]);
    expect(fetched).toEqual(["https://api.github.com", "https://registry.npmjs.org"]);
  });

  it("only the two update readers use the network: a new request, in any spelling, needs its origin checked here", () => {
    expect(networkUses).toEqual({
      "./updates.ts": 3,
      "./tool-updates.ts": 1,
      // The loader's injected `fetch(provider, name)` member: a CLI read, not a request.
      "./vm/usage-loader.ts": 1,
    });
  });

  it("the security settings are the CSP and nothing else: no inline capabilities, no asset protocol", () => {
    expect(Object.keys(security).sort()).toEqual(["csp", "dangerousDisableAssetCspModification", "devCsp"]);
  });

  it("images and fonts come from the app or inline data only", () => {
    expect(csp["img-src"]).toEqual(["'self'", "data:"]);
    expect(csp["font-src"]).toEqual(["'self'", "data:"]);
  });

  it("no wildcard, scheme-wide source or eval anywhere; inline styles only, and only where Tauri leaves them effective", () => {
    for (const [d, values] of Object.entries(csp)) {
      for (const v of values) {
        expect(v, d).not.toMatch(/\*|^https?:$|'unsafe-eval'|'wasm-unsafe-eval'/);
        if (v === "'unsafe-inline'") expect(d, "the one directive allowed inline content").toBe("style-src");
      }
    }
    // A nonce next to 'unsafe-inline' disables it: Tauri must not add style nonces.
    if (csp["style-src"]?.includes("'unsafe-inline'")) expect(security.dangerousDisableAssetCspModification).toEqual(["style-src"]);
  });
});

describe("dev CSP", () => {
  it("adds only what the dev server needs to the production policy", () => {
    expect(Object.keys(devCsp).sort()).toEqual(Object.keys(csp).sort());
    for (const [d, values] of Object.entries(devCsp)) {
      const extra = values.filter((v) => !csp[d]!.includes(v));
      for (const v of extra) expect(["http://localhost:1420", "ws://localhost:1420", "'unsafe-inline'"], `${d} ${v}`).toContain(v);
      expect(csp[d]!.filter((v) => !values.includes(v)), d).toEqual([]);
    }
  });
});

describe("the packaged pages need nothing inline", () => {
  it.each([
    ["index.html", indexHtml],
    ["tray.html", trayHtml],
    ["pet.html", petHtml],
  ])("%s has no style block, style attribute, event handler or inline script", (_name, html) => {
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      expect(m[1], "a script loads a file").toMatch(/\ssrc=/);
      expect(m[2]!.trim(), "a script has no body").toBe("");
    }
  });
});

describe("pinned CSP", () => {
  it("the production CSP is exactly this; any change to it fails here", () => {
    expect(security.csp).toEqual({
      "default-src": "'none'",
      "script-src": "'self'",
      "style-src": "'self' 'unsafe-inline'",
      "img-src": "'self' data:",
      "font-src": "'self' data:",
      "connect-src": "ipc: http://ipc.localhost https://api.github.com https://registry.npmjs.org",
      "object-src": "'none'",
      "base-uri": "'none'",
      "form-action": "'none'",
      "frame-src": "'none'",
      "frame-ancestors": "'none'",
      "worker-src": "'none'",
    });
  });

  it("the dev CSP is exactly this; any change to it fails here", () => {
    expect(security.devCsp).toEqual({
      "default-src": "'none'",
      "script-src": "'self' 'unsafe-inline'",
      "style-src": "'self' 'unsafe-inline'",
      "img-src": "'self' data:",
      "font-src": "'self' data:",
      "connect-src": "ipc: http://ipc.localhost https://api.github.com https://registry.npmjs.org http://localhost:1420 ws://localhost:1420",
      "object-src": "'none'",
      "base-uri": "'none'",
      "form-action": "'none'",
      "frame-src": "'none'",
      "frame-ancestors": "'none'",
      "worker-src": "'none'",
    });
    expect(security.dangerousDisableAssetCspModification).toEqual(["style-src"]);
  });
});

describe("no microphone in the webview", () => {
  // The ear is a separate process; the webview only ever gets its event lines.
  const MIC = /\b(getUserMedia|mediaDevices|MediaRecorder|(?:webkit)?AudioContext|(?:webkit)?SpeechRecognition)\b/g;

  it("finds the sources it scans", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    expect(Object.keys(sources)).toContain("./voice/bridge.ts");
  });

  it("no GUI source uses a browser audio-capture or speech API, in code or in comments", () => {
    const uses = Object.fromEntries(
      Object.entries(sources)
        .map(([file, s]) => [file, s.match(MIC) ?? []] as const)
        .filter(([, m]) => m.length > 0),
    );
    expect(uses).toEqual({});
  });
});
