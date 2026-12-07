// One identity toward the hosts Agent Nexus drives: the Codex app-server and an ACP agent
// hear the package's own name and version, never the other product's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { ChildProcess } from "node:child_process";

import { clientInfo } from "../src/client-info.js";
import { AcpBridge } from "../src/bridge/acp-bridge.js";
import { AppServer } from "../src/bridge/codex-bridge.js";
import { CODEX_REFRESH_REQUEST } from "../src/login-keepalive.js";
import { currentVersion } from "../src/updates.js";

const MODULE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const pkg = JSON.parse(fs.readFileSync(path.join(MODULE, "package.json"), "utf8")) as { name: string; version: string };

type Json = Record<string, any>;

/** A host on a pipe that answers `initialize` and records what it was sent. */
function host(initResult: Json) {
  const child = new EventEmitter() as ChildProcess & EventEmitter;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  Object.assign(child, { stdin, stdout, stderr: new PassThrough() });
  const seen: Json[] = [];
  let buf = "";
  stdin.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const m = JSON.parse(buf.slice(0, i)) as Json;
      buf = buf.slice(i + 1);
      seen.push(m);
      if (m.method === "initialize") stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: initResult }) + "\n");
      if (m.method === "session/new") stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { sessionId: "s-1" } }) + "\n");
    }
  });
  stdin.on("finish", () => child.emit("exit", 0));
  return { server: new AppServer(child), seen };
}

test("the identity is the package's unscoped name and the version the CLI reports", () => {
  // currentVersion reads the package.json beside the build; the test build has none beside it.
  assert.deepEqual(clientInfo(), { name: pkg.name.replace(/^@[^/]+\//, ""), version: currentVersion() });
  assert.equal(clientInfo().name, "agent-nexus");
});

test("the Codex app-server hears it at initialize", async () => {
  const { server, seen } = host({});
  await server.initialize();
  assert.deepEqual(seen.find((m) => m.method === "initialize")!.params.clientInfo, clientInfo());
});

test("an ACP agent hears it at initialize", async () => {
  const { server, seen } = host({ protocolVersion: 1, agentCapabilities: {} });
  const b = new AcpBridge({ key: "acp/gemini/", sessionId: null, cwd: "/w", server, out: () => {}, onSession: () => {} });
  await b.start();
  assert.deepEqual(seen.find((m) => m.method === "initialize")!.params.clientInfo, clientInfo());
});

test("the login refresh names the same client", () => {
  const init = JSON.parse(CODEX_REFRESH_REQUEST.split("\n")[0]);
  assert.equal(init.params.clientInfo.name, clientInfo().name);
  assert.equal(init.params.clientInfo.version, clientInfo().version);
});
