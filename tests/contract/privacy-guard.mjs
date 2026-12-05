// Loaded into every product process of the privacy contract tests (NODE_OPTIONS
// --import). Two jobs:
//   - no network: a test's synthetic credentials must never reach a provider, so
//     every connection to a host other than this machine fails at once;
//   - a read log: every file the process opens is appended to PRIVACY_FS_LOG, so
//     a test can say which profile's files a command touched.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { fileURLToPath } from "node:url";

const LOG = process.env.PRIVACY_FS_LOG;
const NET_LOG = process.env.PRIVACY_NET_LOG;
const own = { appendFileSync: fs.appendFileSync, openSync: fs.openSync, readFileSync: fs.readFileSync, open: fs.open, readFile: fs.readFile, createReadStream: fs.createReadStream };
const pOwn = { open: fs.promises.open, readFile: fs.promises.readFile };
let busy = false;
const note = (file) => {
  if (!LOG || busy || typeof file !== "string" && !(file instanceof URL)) return;
  busy = true;
  try {
    own.appendFileSync(LOG, `${String(file instanceof URL ? fileURLToPath(file) : file)}\n`);
  } catch {
    /* the log is best effort */
  } finally {
    busy = false;
  }
};
fs.openSync = function (file, ...rest) {
  note(file);
  return own.openSync.call(this, file, ...rest);
};
fs.readFileSync = function (file, ...rest) {
  note(file);
  return own.readFileSync.call(this, file, ...rest);
};
fs.open = function (file, ...rest) {
  note(file);
  return own.open.call(this, file, ...rest);
};
fs.readFile = function (file, ...rest) {
  note(file);
  return own.readFile.call(this, file, ...rest);
};
fs.createReadStream = function (file, ...rest) {
  note(file);
  return own.createReadStream.call(this, file, ...rest);
};
fs.promises.open = function (file, ...rest) {
  note(file);
  return pOwn.open.call(this, file, ...rest);
};
fs.promises.readFile = function (file, ...rest) {
  note(file);
  return pOwn.readFile.call(this, file, ...rest);
};

const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);
const blocked = (host) => {
  if (NET_LOG) {
    try {
      own.appendFileSync(NET_LOG, `${host}\n`);
    } catch {
      /* best effort */
    }
  }
  return Object.assign(new Error(`connect ECONNREFUSED ${host} (network blocked by the privacy contract test)`), { code: "ECONNREFUSED" });
};
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const opts = args[0] && typeof args[0] === "object" && !Array.isArray(args[0]) ? args[0] : null;
  if (opts && opts.path) return connect.apply(this, args);
  if (!opts && typeof args[0] === "string" && !/^\d+$/.test(args[0])) return connect.apply(this, args); // a pipe path
  const host = opts ? opts.host ?? "localhost" : typeof args[1] === "string" ? args[1] : "localhost";
  if (LOCAL.has(host)) return connect.apply(this, args);
  const err = blocked(host);
  process.nextTick(() => this.destroy(err));
  return this;
};
globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input?.url ?? String(input);
  let host = url;
  try {
    host = new URL(url).hostname;
  } catch {
    /* keep the raw text */
  }
  if (LOCAL.has(host)) throw new TypeError("fetch failed (the privacy contract test serves nothing locally)");
  throw new TypeError("fetch failed", { cause: blocked(host) });
};
// Products import `node:fs` as a namespace; this carries the patches into it.
syncBuiltinESMExports();
