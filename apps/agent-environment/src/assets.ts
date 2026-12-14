// Which commit the built assets come from (road-to-an-environment-that-says-what-it-runs 1.4): a dev
// server's `marker` is a path behind the gateway where the build wrote the commit and time it was built
// from. It is read once per start, through the gateway, and shown beside the tree's HEAD. A dev server
// in `watch` serves its assets live: nothing is read, and a change there never restarts anything.
import type { Manifest } from "./manifest.js";
import { mainRepo } from "./manifest.js";
import { type CheckProbe, onGateway } from "./probe.js";
import type { RepositorySource } from "./source-record.js";

export interface AssetMarker {
  switch: string;
  state: string;
  /** null: watch, no marker named, or the marker could not be read. */
  commit: string | null;
  builtAt: string | null;
  /** The HEAD of the tree the assets belong to, when known. */
  head: string | null;
  /** Whether the assets were built from that HEAD; null when either side is unknown. */
  current: boolean | null;
  detail: string;
}

const COMMIT = /^[0-9a-f]{7,64}$/i;
/** Only an ISO date or time is kept from a marker: nothing else of a response body reaches the record. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** A marker body: JSON with commit/sha/revision and builtAt/time/built_at, or `key=value` lines. Nothing else of it is kept. */
export function parseMarker(body: string): { commit: string | null; builtAt: string | null } | null {
  const pick = (o: Record<string, unknown>, keys: string[]): string | null => {
    for (const k of keys) if (typeof o[k] === "string" && (o[k] as string).length <= 100) return o[k] as string;
    return null;
  };
  let o: Record<string, unknown> | null = null;
  const text = body.trim().slice(0, 4096);
  try {
    const j = JSON.parse(text) as unknown;
    if (j && typeof j === "object" && !Array.isArray(j)) o = j as Record<string, unknown>;
  } catch {
    o = Object.fromEntries(
      text
        .split(/\r?\n/)
        .map((l) => /^\s*([A-Za-z_]+)\s*[=:]\s*(\S+)\s*$/.exec(l))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => [m[1] as string, m[2] as string]),
    );
  }
  if (!o) return null;
  const commit = pick(o, ["commit", "sha", "revision", "git_commit"]);
  const builtAt = pick(o, ["builtAt", "built_at", "time", "date"]);
  if (commit === null && builtAt === null) return null;
  return { commit: commit !== null && COMMIT.test(commit) ? commit.toLowerCase() : null, builtAt: builtAt !== null && ISO_TIME.test(builtAt) && !Number.isNaN(Date.parse(builtAt)) ? builtAt : null };
}

/** Reads each dev server's marker through the gateway at `url`; `switches` are the record's states. */
export async function readMarkers(probe: CheckProbe, url: string, m: Manifest, switches: Readonly<Record<string, string>>, sources: readonly RepositorySource[]): Promise<AssetMarker[]> {
  const out: AssetMarker[] = [];
  for (const [name, s] of Object.entries(m.switches)) {
    if (s.kind !== "dev") continue;
    const state = switches[name] ?? s.default;
    const repo = s.repository ?? mainRepo(m);
    const head = sources.find((r) => r.repository === repo)?.head ?? null;
    const base = { switch: name, state, head };
    if (state === "watch") {
      out.push({ ...base, commit: null, builtAt: null, current: null, detail: "served live by the dev server; no marker is read and a change never restarts it" });
      continue;
    }
    if (!s.marker) {
      out.push({ ...base, commit: null, builtAt: null, current: null, detail: "built; the manifest names no marker" });
      continue;
    }
    const target = onGateway(url, s.marker);
    const a = await probe(target, 5000);
    const parsed = a.status !== null && a.status >= 200 && a.status < 300 ? parseMarker(a.body) : null;
    if (!parsed) {
      out.push({ ...base, commit: null, builtAt: null, current: null, detail: a.status === null ? `marker ${s.marker}: ${a.detail}` : `marker ${s.marker}: HTTP ${a.status}${a.status < 300 ? ", unreadable" : ""}` });
      continue;
    }
    const current = parsed.commit !== null && head !== null ? head.startsWith(parsed.commit) || parsed.commit.startsWith(head) : null;
    out.push({ ...base, ...parsed, current, detail: current === false ? `built from ${parsed.commit}, the tree is at ${head?.slice(0, 12)}: the assets are older than the tree` : parsed.commit ? `built from ${parsed.commit}` : "built (no commit in the marker)" });
  }
  return out;
}
