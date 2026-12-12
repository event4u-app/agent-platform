/**
 * Whether the window shows Agent Environment's clock warnings as notices (`environment-notices`, road-to-environments-
 * started-from-nexus 2.5). Read when the window starts and kept here, so the environment reading and the switch in
 * Settings › Environments see the same value; read again when the window is shown or focused (environments.tsx) and
 * when that page opens, so `agent-nexus environment-notices off` in a terminal reaches an open window. Until it is
 * known the reading waits; a CLI that cannot answer (older-cli.ts) counts as on, which is what the window did before
 * the setting existed, and a re-read it cannot answer keeps the value it had.
 */

import * as ipc from "../../ipc.js";

export type NoticesState = "unknown" | "on" | "off";

export interface NoticesStore {
  get(): NoticesState;
  set(on: boolean): void;
  subscribe(listener: () => void): () => void;
  /** Reads the setting once; later calls do nothing. */
  load(): void;
  /** Reads the setting again (the first read while it is still unknown). */
  reload(): void;
}

export function createNoticesStore(read: () => Promise<boolean>): NoticesStore {
  let state: NoticesState = "unknown";
  let loading = false;
  /** Counts the values set here: a re-read that answers after one of them is older than it and dropped. */
  let sets = 0;
  const listeners = new Set<() => void>();
  const put = (next: NoticesState) => {
    if (next === state) return;
    state = next;
    for (const l of [...listeners]) l();
  };
  function load() {
    if (loading || state !== "unknown") return;
    loading = true;
    read().then(
      (on) => state === "unknown" && put(on ? "on" : "off"),
      () => state === "unknown" && put("on"),
    );
  }
  return {
    get: () => state,
    set: (on) => {
      sets += 1;
      put(on ? "on" : "off");
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    load,
    reload() {
      if (state === "unknown") return load();
      const at = sets;
      read().then(
        (on) => at === sets && put(on ? "on" : "off"),
        () => {},
      );
    },
  };
}

export const ENVIRONMENT_NOTICES: NoticesStore = createNoticesStore(() => ipc.getEnvironmentNotices());
