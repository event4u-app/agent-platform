/**
 * Notification and preference commands: notify, os-notify, keep-signed-in,
 * notifications, gui-settings, activity.
 */

import { parseQuietHours, formatQuietHours } from "../quiet-hours.js";
import { die, readOsNotifications, setOsNotifications, readQuietHours, setQuietHours, readKeepSignedIn, setKeepSignedIn, readTerminalSync, setTerminalSync, readCodexAutoReset, setCodexAutoReset, readPromptSuggestions, setPromptSuggestions, readOfferBranchDelete, setOfferBranchDelete, readEnvironmentNotices, setEnvironmentNotices, readActiveCliRepair, setActiveCliRepair } from "../profiles.js";
import { readActivity, ACTIVITY_MAX_LINES } from "../activity.js";
import { readGuiSettings, writeGuiSettings, applyGuiSetting, changedBy, type GuiSettingUpdate } from "../gui-settings.js";
import { appendNotification, readNotifications, clearNotifications, NotificationKind, readMutedNotices, storedMutedNotices, writeMutedNotices } from "../notifications.js";
import { NOTICE_CATEGORIES, isNoticeCategory } from "../notice-category.js";
import { logActivity } from "./shared.js";

const NOTIFICATION_KINDS: NotificationKind[] = ["success", "error", "warning", "info"];

/** `agent-nexus notify --kind <k> --title <t> --message <m> [--category <c>] [--json]` — record
 *  an event in the shared notification log. The GUI uses this for its own
 *  limit-fetch failures; the daemon appends directly via the module. `--json`
 *  echoes the created notification (or `null` when it was deduplicated). */
export function cmdNotify(flags: Record<string, string | boolean>): void {
  const kind = typeof flags.kind === "string" ? flags.kind : "info";
  const title = typeof flags.title === "string" ? flags.title : "";
  const message = typeof flags.message === "string" ? flags.message : "";
  if (!NOTIFICATION_KINDS.includes(kind as NotificationKind)) {
    die(`usage: agent-nexus notify --kind <${NOTIFICATION_KINDS.join("|")}> --title <t> --message <m> [--json]`);
  }
  if (!title && !message) die("agent-nexus notify needs at least --title or --message");
  const category = flags.category;
  if (category !== undefined && !isNoticeCategory(category)) die(`usage: agent-nexus notify … --category <${NOTICE_CATEGORIES.join("|")}>`);
  // --repeat: each occurrence is its own moment (a session waiting again), so
  // an identical notice is not collapsed into the last one.
  const created = appendNotification({ kind: kind as NotificationKind, title, message, ...(category ? { category } : {}) }, undefined, undefined, !flags.repeat);
  if (flags.json) console.log(JSON.stringify(created));
}

/** `agent-nexus os-notify [on|off|status] [--json]` — toggle whether the
 *  background daemon fires OS desktop notifications itself (for timeliness when
 *  the GUI is closed). Default off. */
export function cmdOsNotify(sub: string | undefined, json = false): void {
  if (sub === "on" || sub === "off") setOsNotifications(sub === "on");
  else if (sub && sub !== "status") die("usage: agent-nexus os-notify [on|off|status] [--json]");
  const enabled = readOsNotifications();
  if (json) console.log(JSON.stringify({ enabled }));
  else {
    console.log(`Daemon OS notifications ${enabled ? "ON" : "OFF"}.`);
    if (enabled && process.platform === "darwin") console.log("On macOS the daemon shows none itself — the Agent Nexus app shows them while it runs.");
  }
}

/** `agent-nexus notify-mute [status|none|<type>[,<type>…]] [--json]` — the
 *  alert types (switch, fetch, threshold, error) whose notices stay in the list
 *  but are not shown on the desktop, by the daemon or the app. */
export function cmdNotifyMute(sub: string | undefined, json = false): void {
  const usage = `usage: agent-nexus notify-mute [status|none|<type>[,<type>…]] [--json] — types: ${NOTICE_CATEGORIES.join(", ")}`;
  if (sub === "none") writeMutedNotices([]);
  else if (sub && sub !== "status") {
    const list = sub.split(",").map((x) => x.trim()).filter(Boolean);
    if (!list.length || !list.every(isNoticeCategory)) die(usage);
    writeMutedNotices(list.filter(isNoticeCategory));
  }
  const muted = readMutedNotices();
  if (json) console.log(JSON.stringify({ muted, set: storedMutedNotices() !== null }));
  else console.log(muted.length ? `Muted alert types: ${muted.join(", ")} (listed, not shown on the desktop).` : "No alert type muted.");
}

/** `agent-nexus quiet-hours [off|HH:MM-HH:MM|status] [--json]` — a daily
 *  local-time window in which no notice is handed to the OS (the daemon's and
 *  the app's); the notifications list still records them. A window may run
 *  over midnight. */
export function cmdQuietHours(sub: string | undefined, json = false): void {
  if (sub === "off") setQuietHours(null);
  else if (sub && sub !== "status") {
    const q = parseQuietHours(sub);
    if (!q) die("usage: agent-nexus quiet-hours [off|HH:MM-HH:MM|status] [--json] — e.g. 22:00-07:00 (start and end differ)");
    setQuietHours(formatQuietHours(q));
  }
  const window = readQuietHours();
  if (json) console.log(JSON.stringify({ window }));
  else console.log(window ? `Quiet hours ${window}: notices are listed but not shown on the desktop.` : "Quiet hours OFF.");
}

/** `agent-nexus keep-signed-in [on|off|status] [--json]` — whether the
 *  service has the provider's own CLI refresh a lapsed login (token-freshen.ts,
 *  login-keepalive.ts). Default on; Antigravity on macOS only. */
export function cmdKeepSignedIn(sub: string | undefined, json = false): void {
  if (sub === "on" || sub === "off") {
    const on = sub === "on";
    if (readKeepSignedIn() !== on) {
      setKeepSignedIn(on);
      logActivity("settings", null, `keep accounts signed in ${on ? "on" : "off"}`, "user changed it");
    }
  } else if (sub && sub !== "status") die("usage: agent-nexus keep-signed-in [on|off|status] [--json]");
  const enabled = readKeepSignedIn();
  if (json) console.log(JSON.stringify({ enabled }));
  else console.log(`Keep accounts signed in ${enabled ? "ON" : "OFF"} (Claude, Codex and Antigravity accounts; needs the background service).`);
}

/** `agent-nexus terminal-sync [on|off|status] [--json]` — whether a `claude` or
 *  `codex` typed in the user's own terminal runs in Agent Nexus's host, so the
 *  app can type into the same session (road-to-terminal-sessions-in-sync). Default on. */
export function cmdTerminalSync(sub: string | undefined, json = false): void {
  if (sub === "on" || sub === "off") {
    const on = sub === "on";
    if (readTerminalSync() !== on) {
      setTerminalSync(on);
      logActivity("settings", null, `terminal starts run in Agent Nexus ${on ? "on" : "off"}`, "user changed it");
    }
  } else if (sub && sub !== "status") die("usage: agent-nexus terminal-sync [on|off|status] [--json]");
  const enabled = readTerminalSync();
  if (json) console.log(JSON.stringify({ enabled }));
  else console.log(`Terminal starts run in Agent Nexus ${enabled ? "ON" : "OFF"}${enabled ? " — a claude or codex typed in your terminal can be typed into from the app too (needs tmux and the shell integration)" : ""}.`);
}

/** `agent-nexus auto-reset [on|off|status] [--json]` — whether the service
 *  redeems a banked Codex reset credit by itself when a Codex account reaches
 *  its limit (once per reset cycle). Default off: a credit cannot be returned. */
export function cmdAutoReset(sub: string | undefined, json = false): void {
  if (sub === "on" || sub === "off") {
    const on = sub === "on";
    if (readCodexAutoReset() !== on) {
      setCodexAutoReset(on);
      logActivity("settings", null, `redeem Codex resets automatically ${on ? "on" : "off"}`, "user changed it");
    }
  } else if (sub && sub !== "status") die("usage: agent-nexus auto-reset [on|off|status] [--json]");
  const enabled = readCodexAutoReset();
  if (json) console.log(JSON.stringify({ enabled }));
  else
    console.log(
      `Redeem Codex resets automatically ${enabled ? "ON" : "OFF"} — at 100 % the service redeems one banked reset, once per reset cycle (needs the background service).`,
    );
}

/** `agent-nexus notifications [clear] [--json]` — list the recent
 *  notifications (newest first) or clear the log. */
export function cmdNotifications(sub: string | undefined, json = false): void {
  if (sub === "clear") {
    clearNotifications();
    console.log(json ? "[]" : "Notifications cleared.");
    return;
  }
  const list = [...readNotifications()].reverse(); // newest first
  if (json) {
    console.log(JSON.stringify(list));
    return;
  }
  if (list.length === 0) {
    console.log("No notifications.");
    return;
  }
  for (const n of list) {
    const when = new Date(n.ts).toLocaleString();
    console.log(`[${when}] ${n.kind.toUpperCase()} ${n.title}${n.message ? ` — ${n.message}` : ""}`);
  }
}

/** `gui-settings [--json]` · `gui-settings set pet-welcomed` ·
 *  `gui-settings set autostart enabled|disabled --by first-run|user` ·
 *  `gui-settings set autostart-degraded --reason <text>|none`. The GUI's
 *  file-backed preferences (see gui-settings.ts); prints the result as JSON. */
export function cmdGuiSettings(sub: string | undefined, args: string[], flags: Record<string, string | boolean>): void {
  const usageLine = "usage: agent-nexus gui-settings [--json] | gui-settings set pet-welcomed | set autostart enabled|disabled --by first-run|user | set autostart-degraded --reason <text>|none";
  if (sub === undefined || sub === "get" || sub === "status") {
    console.log(JSON.stringify(readGuiSettings(), null, 2));
    return;
  }
  if (sub !== "set") die(usageLine);
  const [key, value] = args;
  let u: GuiSettingUpdate;
  if (key === "pet-welcomed") u = { key };
  else if (key === "autostart" && (value === "enabled" || value === "disabled")) {
    const by = flags.by === "first-run" || flags.by === "user" ? flags.by : die(usageLine);
    u = { key, state: value, by };
  } else if (key === "autostart-degraded") {
    const reason = typeof flags.reason === "string" ? flags.reason : die(usageLine);
    u = { key, reason: reason === "none" ? null : reason };
  } else die(usageLine);
  const before = readGuiSettings();
  let after;
  try {
    after = applyGuiSetting(before, u);
  } catch (e) {
    die((e as Error).message);
  }
  writeGuiSettings(after, undefined, changedBy(u));
  if (u.key === "autostart" && JSON.stringify(after.autostart) !== JSON.stringify(before.autostart)) {
    logActivity("autostart", null, `start at login ${u.state}`, u.by === "user" ? "user changed it in the desktop app" : "first-run default, confirmed with the OS");
  }
  if (u.key === "autostart-degraded" && u.reason) {
    logActivity("autostart", null, "start at login could not be confirmed", "first-run default; retried next launch", false);
  }
  console.log(JSON.stringify(after, null, 2));
}

export function cmdActivity(flags: Record<string, string | boolean>): void {
  const limit = typeof flags.limit === "string" ? Number(flags.limit) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) die("--limit must be a whole number of at least 1");
  const entries = readActivity(limit ?? (flags.json ? undefined : 50));
  if (flags.json) {
    console.log(JSON.stringify({ schema: 1, entries, capacity: ACTIVITY_MAX_LINES }, null, 2));
    return;
  }
  if (entries.length === 0) {
    console.log("No activity recorded yet.");
    return;
  }
  for (const e of entries) {
    console.log(`${e.at}  ${e.ok ? " " : "!"} ${e.kind.padEnd(10)} ${e.target ?? "-"}  ${e.action} — ${e.reason}`);
  }
}

/** `agent-nexus prompt-suggestions [on|off|status] [--json]` — whether a chat asks claude for
 *  a predicted next prompt after each turn (one small extra call on the session's account). */
export function cmdPromptSuggestions(sub: string | undefined, json = false): void {
  if (sub === "on" || sub === "off") {
    const on = sub === "on";
    if (readPromptSuggestions() !== on) {
      setPromptSuggestions(on);
      logActivity("settings", null, `suggest the next prompt in chats ${on ? "on" : "off"}`, "user changed it");
    }
  } else if (sub && sub !== "status") die("usage: agent-nexus prompt-suggestions [on|off|status] [--json]");
  const enabled = readPromptSuggestions();
  if (json) console.log(JSON.stringify({ enabled }));
  else console.log(`Suggest the next prompt in chats ${enabled ? "ON" : "OFF"}${enabled ? " — new chats ask claude for one after each turn" : ""}.`);
}

/** `agent-nexus worktree-branch-offer [on|off|status] [--json]` — whether the app, after Remove or
 *  Clean up took a tree, asks a second time about deleting its merged Nexus-made branch. Off by
 *  default; the deletion itself (`worktrees delete-branch`) is its own explicit act either way. */
export function cmdWorktreeBranchOffer(sub: string | undefined, json = false): void {
  if (sub === "on" || sub === "off") {
    const on = sub === "on";
    if (readOfferBranchDelete() !== on) {
      setOfferBranchDelete(on);
      logActivity("settings", null, `offer to delete a removed tree's merged branch ${on ? "on" : "off"}`, "user changed it");
    }
  } else if (sub && sub !== "status") die("usage: agent-nexus worktree-branch-offer [on|off|status] [--json]");
  const enabled = readOfferBranchDelete();
  if (json) console.log(JSON.stringify({ enabled }));
  else console.log(`Offer to delete a removed tree's merged branch ${enabled ? "ON" : "OFF"}${enabled ? " — after Remove or Clean up the app asks once more, and git checks again" : ""}.`);
}

/** `agent-nexus environment-notices [on|off|status] [--json]` — whether the window turns Agent
 *  Environment's clock warnings (`status --json` → `warnings`) into notices. On by default; off
 *  lets the product's own desktop notification reach the person. */
export function cmdEnvironmentNotices(sub: string | undefined, json = false): void {
  if (sub === "on" || sub === "off") {
    const on = sub === "on";
    if (readEnvironmentNotices() !== on) {
      setEnvironmentNotices(on);
      logActivity("settings", null, `environment warning notices ${on ? "on" : "off"}`, "user changed it");
    }
  } else if (sub && sub !== "status") die("usage: agent-nexus environment-notices [on|off|status] [--json]");
  const enabled = readEnvironmentNotices();
  if (json) console.log(JSON.stringify({ enabled }));
  else console.log(enabled
    ? "Environment warning notices ON — the window shows Agent Environment's clock warnings as notices, with Extend for a lifetime."
    : "Environment warning notices OFF — the window stays quiet about them, so Agent Environment's own desktop notification reaches you (macOS, Linux).");
}

/** `agent-nexus active-cli-repair [on|off|status] [--json]` — whether a command Agent Switch's CLI
 *  passed on points the shell wrapper's `active-cli` at this CLI, when that record names Switch's
 *  installed CLI (src/active-cli-repair.ts). Off by default; `agent-nexus activate` does it by hand. */
export function cmdActiveCliRepair(sub: string | undefined, json = false): void {
  if (sub === "on" || sub === "off") {
    const on = sub === "on";
    if (readActiveCliRepair() !== on) {
      setActiveCliRepair(on);
      logActivity("settings", null, `point terminals at Agent Nexus when Agent Switch passes a command on ${on ? "on" : "off"}`, "user changed it");
    }
  } else if (sub && sub !== "status") die("usage: agent-nexus active-cli-repair [on|off|status] [--json]");
  const enabled = readActiveCliRepair();
  if (json) console.log(JSON.stringify({ enabled }));
  else console.log(`Point terminals at Agent Nexus ${enabled ? "ON" : "OFF"}${enabled ? " — a prompt that still calls Agent Switch's CLI moves the shell wrapper onto this one" : ""}.`);
}
