/**
 * Where a sign-in shows its page (owner, 2026-11-29): Agent Switch's own sign-in
 * window (default) or the account's browser seat (`login --window browser`, or
 * a chosen `--browser`). The window exists only when `login` runs in the app's
 * terminal (`AGENT_SWITCH_ORIGIN=pty`); from a plain terminal the sign-in uses
 * the browser seat as before. The sign-in dialog remembers the choice.
 *
 * The app learns what to show from the terminal stream: an OSC escape
 * (`ESC ] 7771 ; <op> ; <base64 url> BEL`) that the app's terminal consumes and
 * never prints. `open` shows the provider's page, `nav` the login mail's link in
 * the same window (its session is the one that asked for the mail), `close` ends
 * it, `hint` the account's address, which the window types into the sign-in
 * form. The app opens only https pages of the sign-in hosts (gui/src-tauri/src/signin.rs).
 */

export const SIGN_IN_OSC = 7771;

/** The app's terminal runs this process, so its sign-in window can be used. */
export const inAppTerminal = (env: NodeJS.ProcessEnv = process.env): boolean => env.AGENT_SWITCH_ORIGIN === "pty";

/** Whether this sign-in shows in the app's window: in the app's terminal, unless `--window browser` asked for the browser. */
export function useAppWindow(window: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  return inAppTerminal(env) && window !== "browser";
}

/** The terminal escape that asks the app to `op` (with `url`, base64 so nothing in it can end the escape). */
export function signInEscape(op: "open" | "nav" | "hint" | "close", url = ""): string {
  return `\x1b]${SIGN_IN_OSC};${op};${Buffer.from(url, "utf8").toString("base64")}\x07`;
}

/**
 * `$BROWSER` for a sign-in in the app's window: the provider's CLI hands it the
 * page, it writes the escape to the terminal and returns at once. Pure.
 */
export function appWindowWrapperScript(): string {
  return [
    "#!/bin/sh",
    `u=$(printf '%s' "$1" | base64 | tr -d '\\n')`,
    // The terminal the app reads; a test points it at a file.
    `t="\${AGENT_SWITCH_SIGNIN_TTY:-/dev/tty}"`,
    `printf '\\033]${SIGN_IN_OSC};open;%s\\007' "$u" > "$t" 2>/dev/null || printf '\\033]${SIGN_IN_OSC};open;%s\\007' "$u"`,
    "exit 0",
    "",
  ].join("\n");
}
