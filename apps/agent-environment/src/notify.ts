// The operating system's notification, for a warning no surface shows. One
// command per platform through an injectable runner (argument arrays, no
// shell), so tests never fire a real notification. macOS reads title and body
// as AppleScript arguments, never as script text.
import { execFile } from "node:child_process";

export type NotifyRunner = (bin: string, args: readonly string[]) => Promise<{ code: number; stderr: string }>;

export interface NotifyResult {
  sent: boolean;
  /** Why nothing was sent, in a sentence; null when it was. */
  reason: string | null;
}

export interface Notifier {
  notify(title: string, body: string): Promise<NotifyResult>;
}

export const execRunner: NotifyRunner = (bin, args) =>
  new Promise((resolve) => {
    execFile(bin, [...args], { timeout: 10_000, windowsHide: true }, (err, _stdout, stderr) => {
      if (err && (err as NodeJS.ErrnoException).code === "ENOENT") resolve({ code: 127, stderr: `${bin} was not found` });
      else resolve({ code: err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0, stderr: String(stderr) });
    });
  });

/** The notification command of `platform`, or the reason there is none. */
export function notifyCommand(platform: NodeJS.Platform, title: string, body: string): { bin: string; args: string[] } | { reason: string } {
  if (platform === "darwin") return { bin: "osascript", args: ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, body] };
  if (platform === "win32") return { reason: "Windows gets no notification from Agent Environment yet; the warning is in agent-environment status" };
  return { bin: "notify-send", args: ["--app-name", "Agent Environment", title, body] };
}

export function osNotifier(platform: NodeJS.Platform = process.platform, runner: NotifyRunner = execRunner): Notifier {
  return {
    async notify(title, body) {
      const c = notifyCommand(platform, title, body);
      if ("reason" in c) return { sent: false, reason: c.reason };
      const r = await runner(c.bin, c.args);
      return r.code === 0 ? { sent: true, reason: null } : { sent: false, reason: `${c.bin} failed: ${r.stderr.trim().split(/\r?\n/).pop() || `exit ${r.code}`}` };
    },
  };
}
