/** English copy — `envcard` namespace: the environment card on the project, the tree and the session's status bar
 *  (road-to-environments-started-from-nexus 2.1). The card itself speaks through packages/environment-ui's own
 *  tables. Keys are "envcard.<name>". */
export const envcard = {
  "envcard.project.tab": "Environment",
  "envcard.project.loading": "Reading environments…",
  "envcard.project.empty": "No environment runs for this project. Start one in a folder of it with:",
  "envcard.project.absent": "Agent Environment is not installed. Install it with:",
  "envcard.project.lacking": "This Agent Nexus is too old to read environments. Update Agent Nexus.",
  "envcard.project.unavailable": "Agent Environment does not answer: {message}",
  "envcard.tree.button": "Environment of this tree",
  "envcard.tree.title": "Environment {id}: {state}",
  "envcard.chip.aria": "Environment {id}: {state}. Show its card",
  "envcard.chip.title": "Environment {id}: {state}",
  "envcard.panel.label": "Environment {id}",
  "envcard.collisions.title": "Shared service name",
  "envcard.collisions.line": "{alias} on {network}: answered by {projects}",
  "envcard.collisions.hint": "A client on that network may reach either project.",
  "envcard.collisions.none": "No shared service names",
  "envcard.collisions.off": "Collision check off for this project",
  "envcard.collisions.failed": "Collision check could not be read",
};
