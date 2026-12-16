// road-to-parts-that-say-what-they-can-do 5.2: one capability record per
// provider, the fields the 5.1 inventory found, carried in `providers status
// --json` and `agents --json`; an ACP agent fills it from its `initialize`.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  NO_PROVIDER_CAPABILITIES,
  PROVIDER_CAPABILITIES,
  PROVIDER_CAPABILITY_KEYS,
  capabilitiesFromAcpInitialize,
  parseProviderCapabilities,
} from "../src/protocol/provider-capabilities.js";
import { PROVIDER_IDS, provider } from "../src/providers.js";
import { readAcpCapabilities, recordAcpCapabilities } from "../src/acp-capabilities.js";

const on = (c: Record<string, boolean>) => Object.keys(c).filter((k) => c[k]).sort();

test("the record's keys are the 5.1 questions, in one place (snapshot)", () => {
  assert.deepEqual([...PROVIDER_CAPABILITY_KEYS], [
    "usage", "liveSessions", "chat", "switchLive", "move", "takeover", "models", "signIn", "browserChoice",
    "terminalFocus", "preview", "trashUndo", "freeReset", "agentConfig", "remoteControl", "promptCache",
    "hostWaits", "deliberation", "plainStart", "advisor", "interrupt", "addDir",
  ]);
});

test("each provider's record (snapshot): what it can do is true, everything else false", () => {
  assert.deepEqual(on(PROVIDER_CAPABILITIES.claude), [
    "addDir", "advisor", "agentConfig", "browserChoice", "chat", "deliberation", "freeReset", "hostWaits", "interrupt", "liveSessions", "models", "move",
    "plainStart", "preview", "promptCache", "remoteControl", "signIn", "switchLive", "takeover", "terminalFocus", "usage",
  ]);
  assert.deepEqual(on(PROVIDER_CAPABILITIES.codex), ["chat", "interrupt", "models", "move", "plainStart", "signIn", "takeover", "trashUndo", "usage"]);
  // 0.2 (2026-12-16): Codex's hook half under an added folder was not observed, so it reaches its start checkout only.
  assert.equal(PROVIDER_CAPABILITIES.codex.addDir, false);
  assert.deepEqual(on(PROVIDER_CAPABILITIES.antigravity), ["addDir"]);
  for (const id of PROVIDER_IDS) assert.deepEqual(Object.keys(PROVIDER_CAPABILITIES[id]), [...PROVIDER_CAPABILITY_KEYS], id);
});

test("the provider carries the record, and its two older flags agree with it", () => {
  for (const id of PROVIDER_IDS) {
    const p = provider(id);
    assert.equal(p.capabilities, PROVIDER_CAPABILITIES[id]);
    assert.equal(p.capabilities.usage, p.hasUsageReadout, `${id} usage`);
    assert.equal(p.capabilities.liveSessions, p.hasLiveSessionSignal, `${id} liveSessions`);
  }
});

test("a record read back keeps only known keys; a missing key reads false; a non-record is null", () => {
  assert.deepEqual(parseProviderCapabilities({ usage: true, teleport: true, chat: "yes" }), { ...NO_PROVIDER_CAPABILITIES, usage: true });
  assert.equal(parseProviderCapabilities(null), null);
  assert.equal(parseProviderCapabilities([true]), null);
});

test("an ACP agent's record comes from what it answers at initialize, never from its name", () => {
  const init = { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } };
  assert.deepEqual(on(capabilitiesFromAcpInitialize(init)!), ["chat"]);
  // The function has no name to read: the same answer gives the same record for any agent.
  assert.equal(capabilitiesFromAcpInitialize.length, 1);
  assert.equal(capabilitiesFromAcpInitialize({ agentCapabilities: {} }), null, "no protocolVersion: not an initialize answer");
  assert.equal(capabilitiesFromAcpInitialize("claude"), null);
});

test("the ACP record is stored per agent and read back; a bad id or a broken file is nothing", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "acp-caps-")), "acp-capabilities.json");
  assert.deepEqual(readAcpCapabilities(file), {});
  recordAcpCapabilities("gemini", { ...NO_PROVIDER_CAPABILITIES, chat: true }, file);
  recordAcpCapabilities("../evil", { ...NO_PROVIDER_CAPABILITIES, chat: true }, file);
  assert.deepEqual(Object.keys(readAcpCapabilities(file)), ["gemini"]);
  assert.deepEqual(on(readAcpCapabilities(file).gemini!), ["chat"]);
  fs.writeFileSync(file, "{not json");
  assert.deepEqual(readAcpCapabilities(file), {});
});
