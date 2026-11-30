// The platform repository holds the releases of two products. Agent Switch sees
// only its own channel (platform roadmap 2.1).
import assert from "node:assert/strict";
import { test } from "node:test";

import { ownReleases, pickReleaseAsset } from "../src/gui-launch.js";
import { TAG_PREFIX, UPDATE_REPO, checkForUpdate, fetchLatestRelease, parseReleases } from "../src/updates.js";

const rel = (tag: string, extra: object = {}) => ({ tag_name: tag, assets: [{ name: "x.AppImage", browser_download_url: `https://example.com/${tag}` }], ...extra });

const MIXED = [
  rel("nexus-v9.0.0"),
  rel("switch-v2.15.0"),
  rel("9.9.9"),
  rel("legacy/switch/2.14.3"),
  rel("switch-vnext"),
  rel("switch-v2.16.0", { prerelease: true }),
  rel("switch-v2.9.0"),
];

function withFetch<T>(respond: (url: string) => { status: number; body: unknown }, run: (urls: string[]) => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    urls.push(url);
    const { status, body } = respond(url);
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return run(urls).finally(() => {
    globalThis.fetch = real;
  });
}

test("the channel is switch-v", () => {
  assert.equal(TAG_PREFIX, "switch-v");
});

test("only this product's releases count, as plain versions, newest first", () => {
  assert.deepEqual(
    parseReleases(MIXED).map((r) => r.tag),
    ["2.15.0", "2.9.0"],
  );
});

test("another repository's tags stay as they are", () => {
  assert.deepEqual(
    parseReleases([rel("20.10.0"), rel("v19.0.0")], "event4u-app/agent-config").map((r) => r.tag),
    ["20.10.0", "v19.0.0"],
  );
});

test("the latest release is found by listing, never by the repository-wide latest", () =>
  withFetch(
    () => ({ status: 200, body: MIXED }),
    async (urls) => {
      assert.equal((await fetchLatestRelease())?.tag, "2.15.0");
      assert.ok(urls.every((u) => u.startsWith(`https://api.github.com/repos/${UPDATE_REPO}/releases?`)), urls.join(" "));
    },
  ));

test("another repository's latest release is still asked directly", () =>
  withFetch(
    () => ({ status: 200, body: rel("20.10.0") }),
    async (urls) => {
      assert.equal((await fetchLatestRelease("event4u-app/agent-config"))?.tag, "20.10.0");
      assert.deepEqual(urls, ["https://api.github.com/repos/event4u-app/agent-config/releases/latest"]);
    },
  ));

test("a repository with only the other product's releases has none", () =>
  withFetch(
    () => ({ status: 200, body: [rel("nexus-v9.0.0")] }),
    async () => {
      assert.equal((await checkForUpdate()).kind, "no-releases");
    },
  ));

test("the desktop download takes assets from this product's releases only", () => {
  const hit = pickReleaseAsset(ownReleases(MIXED), /\.AppImage$/);
  assert.equal(hit?.tag, "2.15.0");
  assert.equal(hit?.url, "https://example.com/switch-v2.15.0");
});
