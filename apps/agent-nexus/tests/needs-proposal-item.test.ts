// road-to-one-session-behind-every-door 7.5: a proposal's Needs-you item carries
// what is proposed as fields (folder, account, session, the whole text), so the
// app can show it in the person's language and let them read every word they
// accept — the one-line `detail` is cut at 200 characters.
import { test } from "node:test";
import assert from "node:assert/strict";

import { proposalCandidates } from "../src/commands/needs.js";
import type { Proposal } from "../src/link/proposals.js";

const T0 = Date.parse("2026-12-06T12:00:00Z");
const base = { v: 1, origin: "mcp", client: "other-setup", createdAt: new Date(T0).toISOString(), expiresAt: new Date(T0 + 3_600_000).toISOString(), state: "pending" } as const;

test("a start proposal's item names the folder, the account and the whole prompt", () => {
  const prompt = `Write the tests\n${"x".repeat(300)}`;
  const p: Proposal = { ...base, id: "0123456789abcdef", what: { kind: "start", cwd: "/repos/shop", account: "claude/work", prompt } };
  const [c] = proposalCandidates([p], T0);
  assert.deepEqual(c!.proposal, { id: "0123456789abcdef", kind: "start", cwd: "/repos/shop", account: "claude/work", text: prompt });
});

test("a start without an account says so (null), never a guess", () => {
  const p: Proposal = { ...base, id: "1123456789abcdef", what: { kind: "start", cwd: "/repos/shop", account: null, prompt: "go" } };
  const item = proposalCandidates([p], T0)[0]!.proposal!;
  assert.equal(item.kind === "start" && item.account, null);
});

test("a message proposal's item names the session and the whole text", () => {
  const p: Proposal = { ...base, id: "2123456789abcdef", what: { kind: "message", session: "claude/work/aaaa1111", text: "Run lint" } };
  assert.deepEqual(proposalCandidates([p], T0)[0]!.proposal, { id: "2123456789abcdef", kind: "message", session: "claude/work/aaaa1111", text: "Run lint" });
});
