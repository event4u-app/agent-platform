/** English copy — `engines` namespace. Keys are "engines.<name>"; `{param}` interpolates;
 *  plural sets use the suffixes _one / _other (Intl.PluralRules categories).
 *
 *  `engines.notice.*` are the notifications the GUI records into the shared log.
 *  The log keeps the English text (the daemon's dedup and the pet's click routing
 *  match it), so these English strings are also the parse templates that turn a
 *  logged notice back into the live language at display time — change one only
 *  together with every reader of that text. */
export const engines = {
  "engines.notice.limitNearTitle": "Usage limit near",
  "engines.notice.limitNearRebind":
    "{tool}/{account} hit ≥{threshold}% — suggested profile: {tool}/{target}. Run `agent-nexus rebind` to switch (no automatic switch).",
  "engines.notice.limitNearManual": "{tool}/{account} hit ≥{threshold}% — suggested profile: {tool}/{target}. Switch manually (no automatic switch).",
  "engines.notice.switchedTitle": "Account switched",
  "engines.notice.switchedBody": "{tool} is now using {name}.",
  "engines.notice.deactivatedTitle": "Account deactivated",
  "engines.notice.deactivatedBodyNamed": "Deactivated the active {tool} account ({name}).",
  "engines.notice.deactivatedBody": "Deactivated the active {tool} account.",
  "engines.notice.updatedTitle": "Updated to {tag}",
  "engines.notice.updatedBody": "Restart agent-nexus to apply.",
  "engines.notice.updatedBodyBusy": "Restart agent-nexus once the sessions it hosts are done — it does not restart while one runs.",
  "engines.notice.updateFailedTitle": "Update to {tag} failed",
  "engines.notice.updateFailedBody": "Open Settings › Updates to retry.",
  "engines.notice.updateAvailableTitle": "Update available — {tag}",
  "engines.notice.updateAvailableBody": "Open Settings › Updates to install it.",
  "engines.notice.updateAvailableBodyKind": "Open Settings › Updates to install it ({kind}).",
  "engines.notice.updateUncheckedBody": "Not installed automatically: whether this release was withdrawn could not be checked. Open Settings › Updates to install it.",
  "engines.notice.updateWithdrawnTitle": "Update {tag} withdrawn",
  "engines.notice.updateWithdrawnBody": "This release was withdrawn and is not installed: {reason}",
  "engines.notice.agentConfigTitle": "agent-config update available",
  "engines.notice.agentConfigBodyHighlight": "v{current} → v{latest} — {highlight} · read what's new under Tools → agent-config.",
  "engines.notice.agentConfigBody": "v{current} → v{latest} · read what's new under Tools → agent-config.",
  "engines.notice.toolUpdateTitle": "{tool} update available",
  "engines.notice.toolUpdateBody": "v{current} → v{latest} — open Tooling to update.",
  "engines.notice.waitingTitle": "{project} is waiting for you",
  "engines.notice.waitingBody": "A session on {name} asks you something.",
  "engines.notice.usageFetchFailedTitle": "Usage fetch failed",
  "engines.notice.usageFetchFailedBody": "Could not fetch usage limits for {profile}.",
  "engines.notice.usageFetchFailedOutage": "Could not fetch usage limits for {profile} for {minutes} min. Keeping the last known values.",
  "engines.besideSwitch.body": "Agent Switch is installed too and passes its commands on to Agent Nexus. One of the two is enough: you can remove it with {remove}, or keep both.",
  "engines.besideSwitch.bodyApp": "Agent Switch is installed too. One of the two is enough: you can remove its app, or keep both.",
  "engines.older.unknown": "An older engine runs that does not say what it can do. Restart it to run the one of this version: {command}.",
  "engines.older.missing": "An older engine runs that cannot: {missing}. Restart it to run the one of this version: {command}.",
  "engines.older.restart": "Restart engine",
} as const;
