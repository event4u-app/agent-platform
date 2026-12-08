/**
 * The clips group of the MCP door: `clip_add` only. An agent may add a clip;
 * no tool lists, gets or searches clips — reading them is the owner's open
 * question, and until it is answered the answer is "never".
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { MAX_TEXT_BYTES, readSettings } from "../clips/settings.js";
import type { ClipStore } from "../clips/store.js";
import { obj, str, type Json, type Tool } from "./tool.js";

export interface ClipsDeps {
  /** The clips folder (`<root>/clips`). */
  dir: () => string;
  /** Opens the store in that folder; called only once clips are on. */
  open: () => ClipStore;
}

const MAX_NAME_CHARS = 255;

/** The MCP client names itself; only a plain identifier becomes the clip's source. */
export function sourceAppFor(client: string): string {
  const app = `agent:${client}`;
  return /^[A-Za-z0-9._:-]{1,100}$/.test(app) && client !== "" ? app : "agent:mcp";
}

export function clipTools(d: ClipsDeps): Tool[] {
  return [
    {
      name: "clip_add",
      title: "Add a clip",
      description:
        "Save text to the person's clips in Agent Nexus, for them to paste later. Only when they turned clips on. Text that looks like a secret is refused. Answers the new clip's id and size; no tool reads clips.",
      inputSchema: obj({ text: str("The text to keep (at most 1 MB)."), name: str("A short label (at most 255 characters).") }, ["text"]),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      tier: 1,
      group: "clips",
      call: (a: Json, client: string) => {
        const text = a.text;
        if (typeof text !== "string") throw new Error('"text" is required');
        if (a.name !== undefined && typeof a.name !== "string") throw new Error('"name" must be a string');
        if (typeof a.name === "string" && a.name.length > MAX_NAME_CHARS) throw new Error(`"name" is over ${MAX_NAME_CHARS} characters`);
        const dir = d.dir();
        // Checked before the store opens: opening creates the folder, and off must create nothing.
        if (!fs.existsSync(dir) || !readSettings(path.join(dir, "settings.json")).on) throw new Error("clips are off; the person turns them on in Agent Nexus");
        if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) throw new Error(`clip not added (too-large): text is over the ${MAX_TEXT_BYTES}-byte limit; nothing was saved`);
        const store = d.open();
        try {
          // The client names itself, so its source app cannot scope dedupe: two agents would learn of each other's clips.
          const r = store.add({ kind: "text", text, ...(a.name ? { name: a.name as string } : {}), sourceApp: sourceAppFor(client), dedupe: false });
          // The store's refusal message names a category, never the value.
          if (!r.ok) throw new Error(`clip not added (${r.reason}): ${r.message}`);
          return { id: r.clip.id, bytes: r.clip.bytes };
        } finally {
          store.close();
        }
      },
    },
  ];
}
