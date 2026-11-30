import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-signin-"));
process.env.AGENT_SWITCH_HOME = home;
const { SIGN_IN_OSC, appWindowWrapperScript, signInEscape, useAppWindow } = await import("../src/sign-in-window.js");

test("the sign-in window is the default in the app's terminal; --window browser and a plain terminal use the browser", () => {
  assert.equal(useAppWindow(undefined, { AGENT_SWITCH_ORIGIN: "pty" }), true);
  assert.equal(useAppWindow("app", { AGENT_SWITCH_ORIGIN: "pty" }), true);
  assert.equal(useAppWindow("browser", { AGENT_SWITCH_ORIGIN: "pty" }), false);
  assert.equal(useAppWindow(undefined, {}), false, "a plain terminal has no window to show");
});

test("the escape carries the URL base64-encoded, so nothing in it can end the escape", () => {
  const url = "https://claude.ai/magic-link#a;b\x07c";
  const e = signInEscape("nav", url);
  const m = new RegExp(`^\\x1b\\]${SIGN_IN_OSC};nav;([A-Za-z0-9+/=]+)\\x07$`).exec(e);
  assert.ok(m, JSON.stringify(e));
  assert.equal(Buffer.from(m[1]!, "base64").toString("utf8"), url);
  assert.equal(signInEscape("close"), `\x1b]${SIGN_IN_OSC};close;\x07`);
  assert.equal(signInEscape("hint", "mathias.b@galawork.de"), `\x1b]${SIGN_IN_OSC};hint;${Buffer.from("mathias.b@galawork.de").toString("base64")}\x07`);
});

test("the $BROWSER wrapper hands the page to the app as the same escape and returns at once", { skip: process.platform === "win32" }, () => {
  const wrapper = path.join(home, "wrapper.sh");
  fs.writeFileSync(wrapper, appWindowWrapperScript(), { mode: 0o700 });
  const url = "https://claude.ai/oauth/authorize?code=true&client_id=x&state=y";
  const tty = path.join(home, "tty");
  const r = spawnSync("/bin/sh", [wrapper, url], { encoding: "utf8", env: { ...process.env, AGENT_SWITCH_SIGNIN_TTY: tty } });
  assert.equal(r.status, 0);
  assert.equal(fs.readFileSync(tty, "utf8"), signInEscape("open", url));
  // No terminal to write to: the escape goes to stdout, which is the terminal the provider's CLI runs in.
  const r2 = spawnSync("/bin/sh", [wrapper, url], { encoding: "utf8", env: { ...process.env, AGENT_SWITCH_SIGNIN_TTY: path.join(home, "missing", "tty") } });
  assert.equal(r2.stdout, signInEscape("open", url));
});
