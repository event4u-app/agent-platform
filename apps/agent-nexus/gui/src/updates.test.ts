import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getVersion } = vi.hoisted(() => ({ getVersion: vi.fn() }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion }));

import {
  parseVersion,
  compareVersions,
  isNewer,
  parseRelease,
  parseReleases,
  releasesNewerThan,
  checkForUpdate,
  fetchLatestRelease,
  fetchReleases,
  releaseKind,
  withdrawnInNotes,
  fetchNpmDeprecation,
  withdrawnReason,
} from "./updates.js";

describe("releaseKind", () => {
  it("classifies the bump by the highest changed component", () => {
    expect(releaseKind("1.2.3", "2.0.0")).toBe("major");
    expect(releaseKind("1.2.3", "2.5.9")).toBe("major"); // major wins even if minor/patch also jump
    expect(releaseKind("1.2.3", "1.3.0")).toBe("minor");
    expect(releaseKind("1.2.3", "1.2.4")).toBe("patch");
  });
  it("returns null when latest is not strictly newer", () => {
    expect(releaseKind("1.2.3", "1.2.3")).toBeNull();
    expect(releaseKind("1.2.3", "1.2.0")).toBeNull();
    expect(releaseKind("2.0.0", "1.9.9")).toBeNull();
  });
  it("tolerates a leading v and missing components", () => {
    expect(releaseKind("1.2.3", "v1.2.4")).toBe("patch");
    expect(releaseKind("1.0.0", "1.1")).toBe("minor"); // 1.1 == 1.1.0
  });
});

describe("parseVersion", () => {
  it("strips a leading v and splits on dots", () => {
    expect(parseVersion("v1.2.3")).toEqual([1, 2, 3]);
    expect(parseVersion("1.2.3")).toEqual([1, 2, 3]);
  });
  it("drops pre-release and build metadata", () => {
    expect(parseVersion("v2.0.0-beta.1")).toEqual([2, 0, 0]);
    expect(parseVersion("1.4.0+build.7")).toEqual([1, 4, 0]);
  });
  it("collapses non-numeric or missing components to 0 instead of throwing", () => {
    expect(parseVersion("v1.x.3")).toEqual([1, 0, 3]);
    expect(parseVersion("garbage")).toEqual([0]);
  });
});

describe("compareVersions", () => {
  it("orders by numeric component, left to right", () => {
    expect(compareVersions("1.2.0", "1.10.0")).toBe(-1); // numeric, not lexical
    expect(compareVersions("2.0.0", "1.9.9")).toBe(1);
    expect(compareVersions("1.0.1", "1.0.0")).toBe(1);
  });
  it("treats a missing trailing component as zero", () => {
    expect(compareVersions("1.2", "1.2.0")).toBe(0);
    expect(compareVersions("1.2.1", "1.2")).toBe(1);
  });
  it("is v-prefix agnostic", () => {
    expect(compareVersions("v1.1.0", "1.1.0")).toBe(0);
  });
});

describe("isNewer", () => {
  it("is strictly-greater — equal is not newer", () => {
    expect(isNewer("1.1.0", "1.0.0")).toBe(true);
    expect(isNewer("1.0.0", "1.0.0")).toBe(false);
    expect(isNewer("1.0.0", "1.1.0")).toBe(false);
  });
});

describe("parseRelease", () => {
  const base = {
    tag_name: "nexus-v1.1.0",
    name: "Release 1.1.0",
    html_url: "https://github.com/event4u-app/agent-switch/releases/tag/v1.1.0",
    body: "notes",
    published_at: "2026-07-16T00:00:00Z",
  };
  it("reshapes a well-formed payload", () => {
    expect(parseRelease(base)).toEqual({
      tag: "1.1.0",
      name: "Release 1.1.0",
      url: "https://github.com/event4u-app/agent-switch/releases/tag/v1.1.0",
      notes: "notes",
      publishedAt: "2026-07-16T00:00:00Z",
    });
  });
  it("rejects drafts and prereleases", () => {
    expect(parseRelease({ ...base, draft: true })).toBeNull();
    expect(parseRelease({ ...base, prerelease: true })).toBeNull();
  });
  it("rejects a payload with no tag", () => {
    expect(parseRelease({ ...base, tag_name: undefined })).toBeNull();
    expect(parseRelease(null)).toBeNull();
  });
  it("falls back to the tag for a missing name and a repo URL for a missing html_url", () => {
    const r = parseRelease({ tag_name: "nexus-v2.0.0" });
    expect(r?.name).toBe("2.0.0");
    expect(r?.url).toBe("https://github.com/event4u-app/agent-platform/releases");
  });
});

describe("fetchLatestRelease", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
  });
  it("returns null on 404 (no releases yet)", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ status: 404, ok: false } as Response);
    await expect(fetchLatestRelease("owner/repo")).resolves.toBeNull();
  });
  it("throws on a non-404 HTTP failure", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ status: 500, ok: false } as Response);
    await expect(fetchLatestRelease("owner/repo")).rejects.toThrow("500");
  });
  it("parses a 200 payload", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({ tag_name: "v1.2.0", html_url: "u", body: "b", published_at: "p" }),
    } as unknown as Response);
    const r = await fetchLatestRelease("owner/repo");
    expect(r?.tag).toBe("v1.2.0");
  });
});

describe("withdrawnInNotes", () => {
  it("reads a `Withdrawn:` line anywhere in the release notes, bold or not", () => {
    expect(withdrawnInNotes("## Fixes\n\nWithdrawn: breaks sign-in on macOS\n- x")).toBe("breaks sign-in on macOS");
    expect(withdrawnInNotes("**Withdrawn:** data loss in pools")).toBe("data loss in pools");
    expect(withdrawnInNotes("withdrawn:   use 1.2.4  ")).toBe("use 1.2.4");
  });
  it("ignores the word anywhere but at the start of a line, and an empty reason", () => {
    expect(withdrawnInNotes("The withdrawn flag from 1.0 is gone: nothing to do")).toBeNull();
    expect(withdrawnInNotes("Withdrawn:")).toBeNull();
    expect(withdrawnInNotes("")).toBeNull();
  });
});

describe("fetchNpmDeprecation", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
  });
  it("asks the registry for that exact version and returns its deprecation message", async () => {
    const f = vi.fn().mockResolvedValue({ status: 200, ok: true, json: async () => ({ version: "1.2.3", deprecated: "corrupts config" }) } as unknown as Response);
    globalThis.fetch = f;
    await expect(fetchNpmDeprecation("v1.2.3")).resolves.toBe("corrupts config");
    expect(f.mock.calls[0][0]).toBe("https://registry.npmjs.org/@event4u%2Fagent-nexus/1.2.3");
  });
  it("is null for a version without the marker, or one npm does not have", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ status: 200, ok: true, json: async () => ({ version: "1.2.3" }) } as unknown as Response);
    await expect(fetchNpmDeprecation("1.2.3")).resolves.toBeNull();
    globalThis.fetch = vi.fn().mockResolvedValue({ status: 404, ok: false } as Response);
    await expect(fetchNpmDeprecation("1.2.3")).resolves.toBeNull();
  });
  it("throws when the registry cannot answer, so the caller does not read it as 'not withdrawn'", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ status: 503, ok: false } as Response);
    await expect(fetchNpmDeprecation("1.2.3")).rejects.toThrow("503");
  });
  it("withdrawnReason prefers the release's own marker and only then asks npm", async () => {
    const f = vi.fn().mockResolvedValue({ status: 200, ok: true, json: async () => ({ deprecated: "from npm" }) } as unknown as Response);
    globalThis.fetch = f;
    const rel = { tag: "v1.2.3", name: "", url: "", notes: "Withdrawn: from GitHub", publishedAt: "" };
    await expect(withdrawnReason(rel)).resolves.toBe("from GitHub");
    expect(f).not.toHaveBeenCalled();
    await expect(withdrawnReason({ ...rel, notes: "" })).resolves.toBe("from npm");
  });
});

describe("checkForUpdate", () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => getVersion.mockResolvedValue("1.0.0"));
  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
  });

  function mockRelease(tag: string) {
    globalThis.fetch = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({ tag_name: tag, html_url: "u", body: "", published_at: "" }),
    } as unknown as Response);
  }

  it("classifies a newer release as available", async () => {
    mockRelease("v1.1.0");
    const r = await checkForUpdate("owner/repo");
    expect(r.kind).toBe("available");
    if (r.kind === "available") expect(r.release.tag).toBe("v1.1.0");
  });
  it("classifies the same version as uptodate", async () => {
    mockRelease("v1.0.0");
    const r = await checkForUpdate("owner/repo");
    expect(r).toEqual({ kind: "uptodate", current: "1.0.0", latest: "v1.0.0" });
  });
  it("classifies a 404 as no-releases", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ status: 404, ok: false } as Response);
    const r = await checkForUpdate("owner/repo");
    expect(r).toEqual({ kind: "no-releases", current: "1.0.0" });
  });
  it("never throws — a network failure becomes an error result", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("offline"));
    const r = await checkForUpdate("owner/repo");
    expect(r.kind).toBe("error");
    if (r.kind === "error") expect(r.message).toBe("offline");
  });
});

describe("parseReleases / releasesNewerThan", () => {
  it("drops drafts, prereleases and tagless entries and orders newest first", () => {
    const list = parseReleases([
      { tag_name: "nexus-v1.0.0", html_url: "a" },
      { tag_name: "nexus-v1.2.0", html_url: "c" },
      { tag_name: "nexus-v1.3.0", html_url: "d", draft: true },
      { tag_name: "nexus-v1.4.0", html_url: "e", prerelease: true },
      { name: "no tag" },
      { tag_name: "nexus-v1.1.0", html_url: "b" },
    ]);
    expect(list.map((r) => r.tag)).toEqual(["1.2.0", "1.1.0", "1.0.0"]);
  });

  it("orders by version math, not by GitHub's creation order", () => {
    const list = parseReleases([
      { tag_name: "nexus-v1.9.1", html_url: "late-backport" },
      { tag_name: "nexus-v1.10.0", html_url: "newer" },
    ]);
    expect(list.map((r) => r.tag)).toEqual(["1.10.0", "1.9.1"]);
  });

  it("tolerates a non-array payload", () => {
    expect(parseReleases(null)).toEqual([]);
    expect(parseReleases({ message: "Not Found" })).toEqual([]);
  });

  it("uses the given repo for the url fallback rather than this app's own", () => {
    expect(parseRelease({ tag_name: "1.0.0" }, "owner/other")?.url).toBe("https://github.com/owner/other/releases");
  });

  it("keeps only strictly newer releases, newest first", () => {
    const list = parseReleases([
      { tag_name: "nexus-v14.0.0", html_url: "a" },
      { tag_name: "nexus-v14.1.0", html_url: "b" },
      { tag_name: "nexus-v14.2.0", html_url: "c" },
    ]);
    expect(releasesNewerThan(list, "14.0.0").map((r) => r.tag)).toEqual(["14.2.0", "14.1.0"]);
    expect(releasesNewerThan(list, "14.2.0")).toEqual([]);
  });
});

describe("fetchReleases", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("requests the releases list and returns it newest first", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => [
        { tag_name: "1.0.0", html_url: "a" },
        { tag_name: "1.1.0", html_url: "b" },
      ],
    } as unknown as Response);
    globalThis.fetch = fetchMock;
    const list = await fetchReleases("owner/repo", 5);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.github.com/repos/owner/repo/releases?per_page=5",
      expect.anything(),
    );
    expect(list.map((r) => r.tag)).toEqual(["1.1.0", "1.0.0"]);
  });

  it("treats a repo with no releases (404) as an empty list, not an error", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ status: 404, ok: false } as Response);
    await expect(fetchReleases("owner/repo")).resolves.toEqual([]);
  });

  it("throws on any other HTTP failure so the caller can fall back", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ status: 403, ok: false } as Response);
    await expect(fetchReleases("owner/repo")).rejects.toThrow("403");
  });
});
