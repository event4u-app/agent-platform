/**
 * Where a piece of text came from (road-to-one-harness-under-every-product 8.1,
 * D12). Only the owner's own typed text is `owner`; everything Agent Nexus
 * fetches — mail, a web API, the GitHub CLI, a git remote — is `untrusted`, and
 * so is anything that carries no label at all. A fetcher can only say
 * `untrusted`: {@link fetched} has no other answer.
 *
 * Every module that brings outside content in exports `FETCHED = fetched(…)`;
 * tests/fetcher-labels.test.ts finds every such module and fails on one without
 * it. Content that travels further on its own (a mail message) also carries
 * `provenance` itself.
 *
 * Local types on purpose: `packages/harness` will carry the shared taint types;
 * this module switches to them in a later step.
 */

export type Provenance = "owner" | "untrusted";

/** A fetcher's label: what it reads, and that what it reads is untrusted. */
export interface FetchLabel {
  readonly source: string;
  readonly provenance: "untrusted";
}

/** The label of a fetcher reading `source`. */
export function fetched(source: string): FetchLabel {
  if (!source.trim()) throw new Error("a fetcher names its source");
  return { source, provenance: "untrusted" };
}

/** The provenance of a value: `owner` only when it says so exactly; unlabelled is untrusted. Pure. */
export function provenanceOf(value: unknown): Provenance {
  return value !== null && typeof value === "object" && (value as { provenance?: unknown }).provenance === "owner" ? "owner" : "untrusted";
}
