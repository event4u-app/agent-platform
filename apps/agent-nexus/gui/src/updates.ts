/**
 * Update checking: notify by default, install only where the user opted in.
 *
 * The app asks the GitHub Releases API whether a newer version exists. By
 * default it only announces it; installing in place (`agent-nexus update`,
 * npm) happens per release kind the user switched on in Settings › Updates, or
 * on their click there. A withdrawn version (`npm deprecate`, or a `Withdrawn:`
 * line in its release notes) is never installed — {@link withdrawnReason} says why.
 *
 * The version math + release parsing are pure and unit-tested; only
 * {@link currentVersion}, the fetches and {@link withdrawnReason} touch the outside world.
 */

import { getVersion } from "@tauri-apps/api/app";

/** 8.1: what this module reads from outside is untrusted (src/provenance.ts). */
export const FETCHED = { source: "GitHub releases and the npm registry: versions and release notes", provenance: "untrusted" } as const;

/** The public repo whose GitHub Releases are the update source of truth. */
export const UPDATE_REPO = "event4u-app/agent-platform";

/** Parse a version tag (`v1.2.3`, `1.2.3`, `1.2`) into numeric components.
 *  A leading `v`/`V` and any pre-release/build suffix (`-beta.1`, `+meta`) are
 *  stripped; non-numeric or missing components collapse to 0 so a malformed tag
 *  can never throw — it just compares low. */
export function parseVersion(tag: string): number[] {
  const core = String(tag)
    .trim()
    .replace(/^[vV]/, "")
    .split(/[-+]/, 1)[0]; // drop pre-release / build metadata
  return core.split(".").map((p) => {
    const n = Number.parseInt(p, 10);
    return Number.isFinite(n) ? n : 0;
  });
}

/** Compare two version tags. Returns -1 (a<b), 0 (equal), 1 (a>b). Components
 *  are compared left-to-right; a missing component counts as 0 so `1.2` == `1.2.0`. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

/** True when `latest` is strictly newer than `current`. */
export function isNewer(latest: string, current: string): boolean {
  return compareVersions(latest, current) > 0;
}

/** A semver bump class, used to gate which updates auto-install. */
export type UpdateKind = "major" | "minor" | "patch";

/** Classify the bump from `current` to `latest`: a higher first component is a
 *  major bump, a higher second (same major) a minor, otherwise a patch. Returns
 *  null when `latest` is not strictly newer. Pure. */
export function releaseKind(current: string, latest: string): UpdateKind | null {
  if (!isNewer(latest, current)) return null;
  const c = parseVersion(current);
  const l = parseVersion(latest);
  if ((l[0] ?? 0) > (c[0] ?? 0)) return "major";
  if ((l[1] ?? 0) > (c[1] ?? 0)) return "minor";
  return "patch";
}

/** The subset of the GitHub release payload the UI needs. */
export interface ReleaseInfo {
  tag: string;
  name: string;
  url: string;
  notes: string;
  publishedAt: string;
}

/** Release tags of this product in the platform repository, which also holds the
 *  other product's releases. */
export const TAG_PREFIX = "nexus-v";
const PLAIN_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** What a release tag means for `repo`: in the platform repository only own
 *  tags count, as their plain version; any other repository keeps its tag. */
function tagFor(tag: string, repo: string): string {
  if (repo !== UPDATE_REPO) return tag;
  const version = tag.startsWith(TAG_PREFIX) ? tag.slice(TAG_PREFIX.length) : "";
  return PLAIN_VERSION.test(version) ? version : "";
}

/** Reshape a raw GitHub `releases/latest` payload into {@link ReleaseInfo}.
 *  Returns null when the payload is a draft/prerelease or lacks a tag — the UI
 *  treats that as "no usable release". Pure — no network. `repo` only supplies
 *  the fallback URL for a payload missing `html_url`; it defaults to this app's
 *  own repo so existing callers are unaffected. */
export function parseRelease(raw: unknown, repo: string = UPDATE_REPO): ReleaseInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.draft === true || r.prerelease === true) return null;
  const tag = typeof r.tag_name === "string" ? tagFor(r.tag_name, repo) : "";
  if (!tag) return null;
  return {
    tag,
    name: typeof r.name === "string" && r.name ? r.name : tag,
    url: typeof r.html_url === "string" ? r.html_url : `https://github.com/${repo}/releases`,
    notes: typeof r.body === "string" ? r.body : "",
    publishedAt: typeof r.published_at === "string" ? r.published_at : "",
  };
}

/** Reshape a raw GitHub `/releases` array (drafts and prereleases dropped by
 *  {@link parseRelease}'s existing rule) and order it newest version first, so
 *  the ordering is the version math rather than GitHub's creation order. Pure. */
export function parseReleases(raw: unknown, repo: string = UPDATE_REPO): ReleaseInfo[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((r) => parseRelease(r, repo))
    .filter((r): r is ReleaseInfo => r !== null)
    .sort((a, b) => compareVersions(b.tag, a.tag));
}

/** The releases strictly newer than `current`, newest first — i.e. everything
 *  the user has not seen yet, which is what "what changed" actually means for
 *  someone several versions behind. Pure. */
export function releasesNewerThan(releases: readonly ReleaseInfo[], current: string): ReleaseInfo[] {
  return releases.filter((r) => isNewer(r.tag, current)).sort((a, b) => compareVersions(b.tag, a.tag));
}

/** The running app version (from the Tauri app metadata). Falls back to
 *  "0.0.0" outside a Tauri context (tests) so callers never crash. */
export async function currentVersion(): Promise<string> {
  try {
    return await getVersion();
  } catch {
    return "0.0.0";
  }
}

/** Fetch the latest published release. Returns null when the repo has no
 *  releases yet (404 — a normal empty state, not an error). Throws on any other
 *  network/HTTP failure so the caller can surface it distinctly.
 *
 *  Uses the webview's `fetch` directly — the GitHub API sends
 *  `Access-Control-Allow-Origin: *`, so no HTTP plugin or credential is needed;
 *  the unauthenticated endpoint is rate-limited (60/h per IP), ample for a
 *  24h/manual check. */
export async function fetchLatestRelease(repo: string = UPDATE_REPO): Promise<ReleaseInfo | null> {
  // "latest" is repository-wide, so the platform repository is listed and filtered.
  if (repo === UPDATE_REPO) return (await fetchReleases(repo, 100))[0] ?? null;
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (res.status === 404) return null; // no releases published yet
  if (!res.ok) throw new Error(`GitHub API returned ${res.status}`);
  return parseRelease(await res.json(), repo);
}

/** Recent releases for a repo, newest first. `[]` when the repo has none (404)
 *  — a normal empty state. Throws on any other network/HTTP failure so the
 *  caller can fall back to {@link fetchLatestRelease} rather than silently
 *  reporting "nothing new". One request per sweep, same unauthenticated,
 *  CORS-open posture as {@link fetchLatestRelease}. */
export async function fetchReleases(repo: string = UPDATE_REPO, perPage = 20): Promise<ReleaseInfo[]> {
  const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=${perPage}`, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`GitHub API returned ${res.status}`);
  return parseReleases(await res.json(), repo);
}

/** The npm package `agent-nexus update` installs. */
export const NPM_PACKAGE = "@event4u/agent-nexus";

/** A maintainer withdraws a release by adding a `Withdrawn: <reason>` line to
 *  its GitHub release notes (bold markers allowed). Returns the reason, or null
 *  when no such line starts a line of the notes. Pure. */
export function withdrawnInNotes(notes: string): string | null {
  const m = /^[ \t]*[*_]{0,2}withdrawn[*_]{0,2}[ \t]*:[*_]{0,2}[ \t]*(\S[^\n]*?)[ \t]*$/im.exec(notes ?? "");
  return m ? m[1] : null;
}

/** The `deprecated` message npm carries for exactly this version (`npm
 *  deprecate` is npm's own withdraw marker), or null when the version has none
 *  or npm does not know it. Throws when the registry cannot answer, so a caller
 *  never reads an outage as "not withdrawn". The registry is CORS-open. */
export async function fetchNpmDeprecation(tag: string, pkg: string = NPM_PACKAGE): Promise<string | null> {
  const version = tag.replace(/^[vV]/, "");
  const res = await fetch(`https://registry.npmjs.org/${pkg.replace("/", "%2F")}/${encodeURIComponent(version)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`npm registry returned ${res.status}`);
  const body = (await res.json()) as { deprecated?: unknown };
  return typeof body.deprecated === "string" && body.deprecated.trim() ? body.deprecated.trim() : null;
}

/** Why `release` must not be installed, or null when nothing withdraws it: the
 *  GitHub release's own marker first (already fetched), then npm. */
export async function withdrawnReason(release: ReleaseInfo): Promise<string | null> {
  return withdrawnInNotes(release.notes) ?? (await fetchNpmDeprecation(release.tag));
}

/** The result of a single update check, as a discriminated union the UI renders
 *  directly. `current` is always present so the UI can show the running version
 *  even on failure. */
export type UpdateCheck =
  | { kind: "uptodate"; current: string; latest: string }
  | { kind: "available"; current: string; release: ReleaseInfo }
  | { kind: "no-releases"; current: string }
  | { kind: "error"; current: string; message: string };

/** Run the full check: read the current version, fetch the latest release, and
 *  classify. Never throws — a network failure becomes an `error` result. */
export async function checkForUpdate(repo: string = UPDATE_REPO): Promise<UpdateCheck> {
  const current = await currentVersion();
  try {
    const release = await fetchLatestRelease(repo);
    if (!release) return { kind: "no-releases", current };
    if (isNewer(release.tag, current)) return { kind: "available", current, release };
    return { kind: "uptodate", current, latest: release.tag };
  } catch (e) {
    return { kind: "error", current, message: e instanceof Error ? e.message : String(e) };
  }
}
