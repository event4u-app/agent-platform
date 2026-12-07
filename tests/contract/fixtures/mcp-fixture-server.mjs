#!/usr/bin/env node
// A minimal stdio MCP server that plants one fault, so the conformance check can
// be shown to fail on it (docs/contracts/mcp.md § Conformance test).
//
//   node mcp-fixture-server.mjs <ok|missing-hint|ro-destructive|bad-name|stray-stdout|foreign-uncapped|too-many|detail-uncapped>
import { createInterface } from "node:readline";

const fault = process.argv[2] ?? "ok";
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const tool = (name, annotations) => ({ name, title: name, description: "fixture", inputSchema: { type: "object", properties: {} }, annotations });

const tools = [tool("link_status", READ)];
if (fault === "missing-hint") tools.push(tool("limits_get", { readOnlyHint: true, openWorldHint: false }));
if (fault === "ro-destructive") tools.push(tool("limits_get", { ...READ, destructiveHint: true }));
if (fault === "bad-name") tools.push(tool("getLimits", READ));
if (fault === "too-many") for (let i = 0; i < 12; i++) tools.push(tool("link_status", READ));

const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    continue;
  }
  if (msg.id === undefined) continue;
  if (msg.method === "initialize") {
    if (fault === "stray-stdout") process.stdout.write("fixture: booted\n");
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "fixture", version: "0" } } });
  } else if (msg.method === "tools/list") send({ jsonrpc: "2.0", id: msg.id, result: { tools } });
  else if (msg.method === "tools/call") {
    const structuredContent =
      fault === "foreign-uncapped"
        ? { title: { foreign: true, source: "session:claude/a/b", text: "x".repeat(5000), truncated: false } }
        : fault === "detail-uncapped"
          ? { items: [{ id: "r1", outcome: { ok: false, detail: "x".repeat(5000) } }] }
          : {};
    send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent, isError: false } });
  }
  else send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } });
}
