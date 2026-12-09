// Preloaded with `node --import` by the no-network test: every way out of the
// process through Node's network modules throws, and each attempt is appended
// to $SPACE_NET_LOG so the test can count them.
import * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";

const require = createRequire(import.meta.url);
const log = process.env.SPACE_NET_LOG;

function block(modName, fnName) {
  const mod = require(modName);
  if (typeof mod[fnName] !== "function") return;
  mod[fnName] = function blocked() {
    if (log) fs.appendFileSync(log, `${modName}.${fnName}\n`);
    throw new Error(`network blocked by test: ${modName}.${fnName}`);
  };
}

for (const fn of ["connect", "createConnection", "createServer"]) block("net", fn);
for (const fn of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny", "resolveSrv", "resolveTxt"]) block("dns", fn);
for (const fn of ["connect", "createServer"]) block("tls", fn);
for (const m of ["http", "https"]) for (const fn of ["request", "get", "createServer"]) block(m, fn);
for (const fn of ["connect", "createServer", "createSecureServer"]) block("http2", fn);
block("dgram", "createSocket");
const net = require("net");
const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function blocked(...args) {
  if (log) fs.appendFileSync(log, "net.Socket.connect\n");
  void originalConnect;
  throw new Error("network blocked by test: net.Socket.connect");
};
const dnsPromises = require("dns").promises;
for (const fn of ["lookup", "resolve"]) {
  dnsPromises[fn] = () => {
    if (log) fs.appendFileSync(log, `dns.promises.${fn}\n`);
    throw new Error(`network blocked by test: dns.promises.${fn}`);
  };
}
globalThis.fetch = () => {
  if (log) fs.appendFileSync(log, "fetch\n");
  throw new Error("network blocked by test: fetch");
};
syncBuiltinESMExports();
