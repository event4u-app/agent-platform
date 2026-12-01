// `logout`: the stored login goes, the account folder, its settings and its pin stay.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-logout-"));
process.env.AGENT_SWITCH_HOME = path.join(home, ".agent-switch");
process.env.HOME = home;

const { cmdLogout } = await import("../src/commands/profiles.js");
const { configDir, profileDir } = await import("../src/profiles.js");
const { provider } = await import("../src/providers.js");

async function refused(run: () => unknown): Promise<string> {
  const said: string[] = [];
  const { log, error } = console;
  const exit = process.exit;
  console.log = (...a: unknown[]) => void said.push(a.join(" "));
  console.error = (...a: unknown[]) => void said.push(a.join(" "));
  process.exit = ((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as typeof process.exit;
  try {
    await assert.rejects(async () => run(), /exit 1/);
  } finally {
    Object.assign(console, { log, error });
    process.exit = exit;
  }
  return said.join("\n");
}

async function quiet(run: () => unknown): Promise<string> {
  const said: string[] = [];
  const { log } = console;
  console.log = (...a: unknown[]) => void said.push(a.join(" "));
  try {
    await run();
  } finally {
    console.log = log;
  }
  return said.join("\n");
}

function claudeProfile(name: string): string {
  const cfg = configDir("claude", name);
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ theme: "dark", oauthAccount: { emailAddress: `${name}@example.com` } }));
  fs.writeFileSync(path.join(cfg, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "x", refreshToken: "y" } }));
  fs.writeFileSync(path.join(cfg, "settings.json"), "{}");
  fs.writeFileSync(path.join(profileDir("claude", name), "account.json"), JSON.stringify({ accountUuid: null, email: `${name}@example.com`, orgUuid: null, pinnedAt: "2026-12-01T00:00:00.000Z", pinnedBy: "sign-in" }));
  return cfg;
}

test("logout claude: the stored login is gone; settings, the stamp and the pin stay", async () => {
  const cfg = claudeProfile("work");
  const text = await quiet(() => cmdLogout("claude", "work", true));
  assert.match(text, /Signed claude\/work out \(work@example\.com\)/);
  assert.equal(fs.existsSync(path.join(cfg, ".credentials.json")), false);
  assert.equal(fs.existsSync(path.join(cfg, "settings.json")), true);
  assert.match(fs.readFileSync(path.join(cfg, ".claude.json"), "utf8"), /work@example\.com/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(profileDir("claude", "work"), "account.json"), "utf8")).email, "work@example.com");
});

test("logout codex: auth.json goes, the rest stays", async () => {
  const cfg = provider("codex").configDirFor(configDir("codex", "side"));
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, "auth.json"), JSON.stringify({ tokens: { access_token: "x" } }));
  fs.writeFileSync(path.join(cfg, "config.toml"), "");
  await quiet(() => cmdLogout("codex", "side", true));
  assert.equal(fs.existsSync(path.join(cfg, "auth.json")), false);
  assert.equal(fs.existsSync(path.join(cfg, "config.toml")), true);
});

test("logout refuses Antigravity (its login lives in the provider's own keychain) and an unknown profile", async () => {
  fs.mkdirSync(configDir("antigravity", "ag"), { recursive: true });
  assert.match(await refused(() => cmdLogout("antigravity", "ag", true)), /Antigravity/);
  assert.match(await refused(() => cmdLogout("claude", "ghost", true)), /ghost/);
});

test("logout refuses a profile in a rebind, and says how to end it", async () => {
  const cfg = claudeProfile("bound");
  fs.writeFileSync(path.join(cfg, ".agent-switch-rebind.json"), JSON.stringify({ boundToProfile: "other", runningOwnStash: "s-own", targetOrigStash: "s-target" }));
  const text = await refused(() => cmdLogout("claude", "bound", true));
  assert.match(text, /rebind --restore/);
  assert.equal(fs.existsSync(path.join(cfg, ".credentials.json")), true, "nothing removed");
});
