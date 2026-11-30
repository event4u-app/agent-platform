#!/usr/bin/env node
// npm preinstall: Agent Switch and Agent Nexus both publish the `agent-switch`
// command and share one state folder, so a user installs one of them. A global
// install stops here while the other one is in the same global folder or owns
// the state folder, and names the replace that moves everything over. The
// replace's own install (and its undo) carries the replace's id and goes through.
//
// A defence in depth, not the guarantee: npm skips this with --ignore-scripts,
// and the CLI refuses again on first use. Same file in both packages; it reads
// which product it is from its own package.json. No dependencies.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const PRODUCTS = {
  "@event4u/agent-switch": "Agent Switch",
  "@event4u/agent-nexus": "Agent Nexus",
};

function json(read, file) {
  try {
    const text = read(file);
    return text === null ? null : JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Why this global install must stop, or null. `read` returns null for a missing file. */
export function verdict({ self, env, platform, home, read }) {
  if (env.npm_config_global !== "true") return null;
  const other = Object.keys(PRODUCTS).find((n) => n !== self);
  const p = platform === "win32" ? path.win32 : path.posix;
  const root = env.AGENT_SWITCH_HOME || p.join(home, ".agent-switch");
  const replace = `npx ${self} replace`;

  const intent = json(read, p.join(root, "replace.json"));
  if (intent !== null) {
    const ours = intent && env.AGENT_PLATFORM_REPLACE && intent.id === env.AGENT_PLATFORM_REPLACE;
    if (ours) return null;
    const to = PRODUCTS[intent?.to] ? intent.to : self;
    return `A replace of ${PRODUCTS[intent?.from] ?? "a product"} with ${PRODUCTS[intent?.to] ?? "a product"} is in progress (${p.join(root, "replace.json")}). Finish it with \`npx ${to} replace --recover\`, then install again.`;
  }
  const owner = json(read, p.join(root, "owner.json"));
  const prefix = env.npm_config_prefix;
  const pkg = prefix ? (platform === "win32" ? p.join(prefix, "node_modules", ...other.split("/"), "package.json") : p.join(prefix, "lib", "node_modules", ...other.split("/"), "package.json")) : null;
  const installed = pkg ? json(read, pkg)?.name === other : false;
  if (owner?.product === other || installed) {
    return [
      `${PRODUCTS[other]} is installed for this user. Only one of ${PRODUCTS[self]} and ${PRODUCTS[other]} can be installed, because both use the \`agent-switch\` command and the same state folder.`,
      `To move to ${PRODUCTS[self]} with every account, usage history and routing, run: ${replace}`,
      `Nothing was installed.`,
    ].join("\n");
  }
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const self = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8")).name;
  const read = (f) => {
    try {
      return fs.readFileSync(f, "utf8");
    } catch (e) {
      if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null;
      throw e;
    }
  };
  const msg = verdict({ self, env: process.env, platform: process.platform, home: os.homedir(), read });
  if (msg) {
    console.error(msg);
    process.exit(1);
  }
}
