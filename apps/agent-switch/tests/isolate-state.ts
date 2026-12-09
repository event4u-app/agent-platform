// Loaded before every test file (`node --import`): the state folder is a
// throw-away one, so a test run never writes into the user's own, whatever the
// shell that starts it has set, and on macOS the keychain tool answers "no such
// entry" (some code reads an entry under a fixed, real name).
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-state-"));
process.env.AGENT_SWITCH_HOME = dir;
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
// An Agent Nexus the developer has installed must not take the commands a test
// starts; the bridge's own tests build their machine and turn it back on.
process.env.AGENT_SWITCH_BRIDGE = "off";
// A commit in a test repository can start `git maintenance run --auto` detached; its lock files then
// appear and vanish while a test walks or removes the folder. No background git in a test run.
const gitConfig: Array<[string, string]> = [["maintenance.auto", "false"], ["gc.auto", "0"]];
const base = Number(process.env.GIT_CONFIG_COUNT ?? 0) || 0;
gitConfig.forEach(([k, v], i) => {
  process.env[`GIT_CONFIG_KEY_${base + i}`] = k;
  process.env[`GIT_CONFIG_VALUE_${base + i}`] = v;
});
process.env.GIT_CONFIG_COUNT = String(base + gitConfig.length);

// The opt-in runs against a real login or keychain say so themselves.
if (process.platform === "darwin" && !process.env.AGENT_SWITCH_SWITCH_TESTS && !process.env.AGENT_SWITCH_CONTRACT_TESTS) {
  fs.writeFileSync(path.join(dir, "security"), "#!/bin/sh\nexit 44\n", { mode: 0o755 });
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH ?? ""}`;
}
