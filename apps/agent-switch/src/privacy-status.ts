// `privacy status` (privacy roadmap 4.1): what the product stores, read from
// its own store manifest (docs/contracts/store-manifest.md), with the guard's
// hit counters and what the quarantine holds (2.7). Never content, never a
// resolved path: a row's path is the manifest's relative pattern. The same
// file is in the other product; keep the two equal.
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";

import type { QuarantineState } from "./store-guard.js";

export type ManifestRow = {
  name: string;
  path: string;
  root?: string;
  privacy: string;
  owner: string;
  status: string;
  read_only?: boolean;
  writer?: string[];
  guard?: string | { reason: string };
  /** The store keeps text that came out of a session (prompts, transcripts, titles, summaries, messages). */
  session_text?: boolean;
};
export type Manifest = { product: string; stores: ManifestRow[] };
export type GuardHits = Record<string, { count: number; categories: Record<string, number>; last: string }>;

export type StoreLine = {
  name: string;
  path: string;
  privacy: string;
  owner: string;
  root: string;
  written: boolean;
  /** "secret-guard", or "none: <reason>". */
  guard: string;
  status: string;
  /** The row's `session_text`: the store keeps text that came out of a session. */
  session_text: boolean;
};

export type PrivacyReport = {
  schema: 1;
  product: string;
  stores: StoreLine[];
  totals: { stores: number; written: number; guarded: number; unguarded: number; by_privacy: Record<string, number> };
  /** Every written store without a named guard, with the reason it has none. */
  unguarded: { name: string; privacy: string; reason: string }[];
  hits: { store: string; count: number; categories: Record<string, number>; last: string; in_manifest: boolean }[];
  quarantine: QuarantineState & { hint: string | null };
};

const CLASS_ORDER = ["secret", "personal", "project", "public"];
const NO_GUARD = "no guard declared";

/** The rule scripts/check-stores.mjs applies: an active row with a writer that is not read only. */
export function isWritten(r: ManifestRow): boolean {
  return r.status === "active" && !r.read_only && (r.writer ?? []).length > 0;
}

function guardOf(r: ManifestRow, written: boolean): string {
  if (typeof r.guard === "string") return r.guard;
  if (r.guard && typeof r.guard.reason === "string") return `none: ${r.guard.reason}`;
  if (written) return `none: ${NO_GUARD}`;
  return r.read_only ? "none: read only" : "none: nothing written";
}

const byClass = (a: { privacy: string; name: string }, b: { privacy: string; name: string }): number => {
  const ia = CLASS_ORDER.indexOf(a.privacy), ib = CLASS_ORDER.indexOf(b.privacy);
  return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.name.localeCompare(b.name);
};

/** The whole report from its three inputs; no file is read here. */
export function privacyReport(manifest: Manifest, hits: GuardHits, quarantine: QuarantineState, cli: string): PrivacyReport {
  const stores: StoreLine[] = manifest.stores.map((r) => {
    const written = isWritten(r);
    return { name: r.name, path: r.path, privacy: r.privacy, owner: r.owner, root: r.root ?? "repo", written, guard: guardOf(r, written), status: r.status, session_text: r.session_text === true };
  }).sort(byClass);
  const unguarded = manifest.stores
    .filter((r) => isWritten(r) && typeof r.guard !== "string")
    .map((r) => ({ name: r.name, privacy: r.privacy, reason: typeof r.guard === "object" && r.guard?.reason ? r.guard.reason : NO_GUARD }))
    .sort(byClass);
  const by_privacy: Record<string, number> = {};
  for (const s of stores) by_privacy[s.privacy] = (by_privacy[s.privacy] ?? 0) + 1;
  const names = new Set(manifest.stores.map((r) => r.name));
  return {
    schema: 1,
    product: manifest.product,
    stores,
    totals: {
      stores: stores.length,
      written: stores.filter((s) => s.written).length,
      guarded: stores.filter((s) => s.written && !s.guard.startsWith("none")).length,
      unguarded: unguarded.length,
      by_privacy,
    },
    unguarded,
    hits: Object.entries(hits)
      .map(([store, h]) => ({ store, count: h.count, categories: { ...h.categories }, last: h.last, in_manifest: names.has(store) }))
      .sort((a, b) => b.count - a.count || a.store.localeCompare(b.store)),
    quarantine: { ...quarantine, hint: quarantine.total > 0 ? `${cli} privacy rearm` : null },
  };
}

function table(rows: string[][]): string[] {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(w[i]))).join("  ").trimEnd());
}

/** The default human output: a summary, the stores grouped by class, every unguarded written store, hits, quarantine. */
export function renderPrivacyStatus(r: PrivacyReport, cli: string): string {
  const out: string[] = [];
  const classes = Object.entries(r.totals.by_privacy).sort((a, b) => byClass({ privacy: a[0], name: "" }, { privacy: b[0], name: "" }));
  out.push(`${cli} privacy status · ${r.totals.stores} stores in store-manifest.json`);
  out.push(`  written ${r.totals.written} · guarded by a named guard ${r.totals.guarded} · unguarded ${r.totals.unguarded} (named below)`);
  out.push(`  classes: ${classes.map(([c, n]) => `${c} ${n}`).join(" · ")}`);
  out.push("");
  out.push("Stores (class, owner, where, guard, status; no content, paths in --json are relative)");
  const head = ["STORE", "OWNER", "ROOT", "GUARD", "STATUS"];
  for (const [cls] of classes) {
    const rows = r.stores.filter((s) => s.privacy === cls);
    out.push(`  ${cls} (${rows.length})`);
    const cells = rows.map((s) => [s.name, s.owner, s.root, s.written ? (s.guard.startsWith("none") ? "none (unguarded)" : s.guard) : s.guard.slice("none: ".length), s.status]);
    for (const line of table([head, ...cells])) out.push(`    ${line}`);
  }
  out.push("");
  out.push(`Unguarded written stores (${r.unguarded.length}): written without a named guard, and why`);
  if (r.unguarded.length === 0) out.push("  none");
  for (const u of r.unguarded) out.push(`  ${u.name} [${u.privacy}]: ${u.reason}`);
  out.push("");
  out.push("Guard hits on this machine (counts only, never a value)");
  if (r.hits.length === 0) out.push("  none");
  for (const h of r.hits) {
    const cats = Object.entries(h.categories).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, n]) => `${k} ${n}`).join(", ");
    out.push(`  ${h.store}: ${h.count}${cats ? ` (${cats})` : ""}${h.last ? ` · last ${h.last}` : ""}${h.in_manifest ? "" : " · not a manifest row"}`);
  }
  out.push("");
  if (r.quarantine.total === 0) out.push("Quarantine: nothing held");
  else {
    const per = Object.entries(r.quarantine.stores).sort((a, b) => a[0].localeCompare(b[0])).map(([s, n]) => `${s} ${n}`).join(", ");
    out.push(`Quarantine: ${r.quarantine.total} held ${r.quarantine.total === 1 ? "entry" : "entries"} (${per}); the credential check was not working when they were written.`);
    out.push(`  Run \`${r.quarantine.hint}\` to check them once it works again.`);
  }
  return out.join("\n") + "\n";
}

/**
 * The product's own manifest, shipped beside dist/ (package.json "files").
 * From dist/ it is one folder up; from the test build (dist-test/src/) two.
 */
export function loadManifest(product: string): Manifest {
  for (const rel of ["../store-manifest.json", "../../store-manifest.json"]) {
    const file = fileURLToPath(new URL(rel, import.meta.url));
    let m: Manifest;
    try {
      m = JSON.parse(fs.readFileSync(file, "utf8")) as Manifest;
    } catch {
      continue;
    }
    if (m && m.product === product && Array.isArray(m.stores)) return m;
  }
  throw new Error(`store-manifest.json of ${product} not found beside the installed program`);
}
