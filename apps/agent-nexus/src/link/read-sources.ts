/**
 * Where the read group (src/link/read.ts) reads from: the same local sources
 * as `sessions`, `needs` and `timeline`, read-only. Reading the queue here does
 * not fold it into the attention state — only the person's own look does.
 */

import * as fs from "node:fs";

import { liveSessions } from "../api.js";
import { attentionFile, buildQueue, readAttention } from "../attention.js";
import { findTarget } from "../commands/bridge.js";
import { gatherCandidates } from "../commands/needs.js";
import { configDir, listProfiles, ROOT } from "../profiles.js";
import { awaitingAnswer, lastEventMs, listCodexSessions, listSessions, readSessionHeader, type SessionRow } from "../sessions.js";
import { loadProjects } from "../projects.js";
import { readClaudeTranscript } from "../timeline/claude.js";
import type { ReadDeps, ReadSession } from "./read.js";

function liveIds(provider: "claude" | "codex", cfg: string): Set<string> {
  if (provider !== "claude") return new Set();
  return new Set(liveSessions(cfg).map((l) => l.sessionId).filter((id): id is string => !!id));
}

function row(provider: "claude" | "codex", account: string, r: SessionRow, live: Set<string>): ReadSession {
  return { key: `${provider}/${account}/${r.sessionId}`, provider, account, cwd: r.cwd, title: r.summary, lastActiveMs: r.mtimeMs, live: live.has(r.sessionId) };
}

export const readSources: ReadDeps = {
  sessions: (limit) => {
    const out: ReadSession[] = [];
    for (const provider of ["claude", "codex"] as const) {
      for (const account of listProfiles(provider)) {
        const cfg = configDir(provider, account);
        const rows = provider === "claude" ? listSessions(cfg, limit) : listCodexSessions(cfg, limit);
        const live = liveIds(provider, cfg);
        for (const r of rows) out.push(row(provider, account, r, live));
      }
    }
    return out.sort((a, b) => b.lastActiveMs - a.lastActiveMs).slice(0, limit);
  },
  session: (ref) => {
    const t = findTarget(ref);
    if ("error" in t || !t.sessionId) return null;
    const provider = t.provider === "codex" ? "codex" : "claude";
    const file = t.transcript;
    let lastActiveMs = 0;
    if (file) {
      try {
        lastActiveMs = lastEventMs(file) ?? fs.statSync(file).mtimeMs;
      } catch {
        // the transcript went away between the lookup and now
      }
    }
    const claude = provider === "claude" && file !== null;
    return {
      key: t.key,
      provider,
      account: t.account,
      cwd: t.cwd,
      title: claude ? readSessionHeader(file).summary : null,
      lastActiveMs,
      live: liveIds(provider, configDir(provider, t.account)).has(t.sessionId),
      ...(claude ? { waiting: awaitingAnswer(file) } : {}),
    };
  },
  needs: () => buildQueue(gatherCandidates({ readOnly: true }), readAttention(attentionFile(ROOT))),
  projects: () => loadProjects(),
  history: (key) => {
    const t = findTarget(key);
    if ("error" in t) return { error: t.error };
    if (t.provider !== "claude") return { error: `${t.key}: Codex history is read in the Agent Nexus app (timeline), not over MCP yet` };
    return { events: t.transcript ? readClaudeTranscript(t.transcript).events : [] };
  },
};
