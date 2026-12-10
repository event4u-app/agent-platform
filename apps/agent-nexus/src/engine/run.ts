/**
 * Start the engine side of the daemon: open the store, bring the hook rings in,
 * listen on the protocol socket, keep parsed transcripts in memory for
 * `timeline`. Every failure is reported and leaves the daemon's 2.x work running — a missing SQLite (Node 20) or a second engine is
 * not a reason to stop polling usage.
 */

import type * as net from "node:net";

import { engineAddress, type WatchTopic } from "../protocol/messages.js";
import { Store, importEventRings, storeFile } from "../store/store.js";
import { startEngineServer, storeHandler } from "./server.js";
import { WatchHub } from "./watch.js";
import { TimelineCache } from "./timelines.js";
import { watchRunFolders } from "./run-folders.js";
import { pruneLaunches } from "../commands/launches.js";

export interface RunningEngine {
  address: string;
  stop(): Promise<void>;
  /** Tell every watcher of `topic` (a notice, no data). */
  notify(topic: WatchTopic): void;
}

export async function startEngine(root: string, log: (l: string) => void): Promise<RunningEngine | null> {
  let store: Store;
  try {
    store = await Store.open(storeFile(root));
  } catch (err: any) {
    log(`engine off: ${err?.message ?? err}`);
    return null;
  }
  const imported = importEventRings(store, root);
  if (imported.stored > 0) log(`engine: imported ${imported.stored} hook events`);
  const address = engineAddress(root);
  const hub = new WatchHub();
  // Parsed transcripts, in memory only; dropped when the engine stops.
  const timelines = new TimelineCache();
  let server: net.Server;
  try {
    server = await startEngineServer(address, storeHandler(store, root, hub), { hub, timelines });
  } catch (err: any) {
    store.close();
    log(`engine off: ${err?.message ?? err}`);
    return null;
  }
  log(`engine listening on ${address} (${store.db.name})`);
  // `runs`: the run folders of known sessions, watched only while a watcher asks for them.
  const stopRuns = watchRunFolders(hub, () => {
    try {
      return store.recentCwds();
    } catch {
      return [];
    }
  });
  // Housekeeping for the launch records, once per engine start; status never waits for it.
  setTimeout(() => {
    try {
      pruneLaunches({ root, scan: true });
    } catch (err: any) {
      log(`engine: launch records not reconciled: ${err?.message ?? err}`);
    }
  }, 1_000).unref();
  return {
    address,
    notify: (topic) => hub.publish(topic),
    stop: () =>
      new Promise((resolve) => {
        stopRuns();
        server.close(() => {
          timelines.clear();
          store.close();
          resolve();
        });
      }),
  };
}
