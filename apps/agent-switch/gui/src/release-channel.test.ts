// The platform repository holds the releases of two products. The app sees only
// its own channel (platform roadmap 2.1).
import { afterEach, describe, expect, it, vi } from "vitest";

import { TAG_PREFIX, UPDATE_REPO, fetchLatestRelease, parseReleases } from "./updates.js";

const MIXED = ["nexus-v9.0.0", "switch-v2.15.0", "9.9.9", "switch-v2.9.0"].map((tag_name) => ({ tag_name }));

afterEach(() => vi.unstubAllGlobals());

describe("release channel", () => {
  it("keeps only switch-v releases, as plain versions", () => {
    expect(TAG_PREFIX).toBe("switch-v");
    expect(parseReleases(MIXED).map((r) => r.tag)).toEqual(["2.15.0", "2.9.0"]);
  });

  it("finds the latest release by listing, not by the repository-wide latest", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(MIXED), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    expect((await fetchLatestRelease())?.tag).toBe("2.15.0");
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toContain(`/repos/${UPDATE_REPO}/releases?`);
  });

  it("leaves another repository's tags alone", () => {
    expect(parseReleases([{ tag_name: "20.10.0" }], "event4u-app/agent-config").map((r) => r.tag)).toEqual(["20.10.0"]);
  });
});
