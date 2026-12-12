// The products of this repository and the identifiers each one owns (installed
// clients and the registry know a product by them). A release or publish is
// refused when a module drifts from them; identity, release tags, boundaries
// and test isolation all read this file, so a new product is one entry here.
//
//   kind         tauri: a CLI with a desktop app (gui/src-tauri/tauri.conf.json);
//                cli: a package only.
//   dir          the product's folder, relative to the repository root.
//   tagPrefix    release tags are <tagPrefix><semver>.
//   npm          the package name.
//   bundleId,
//   productName  Tauri only: the app's identifier and product name.
//   importedFrom  the repository sync-line imports the product from: its folder
//                may not exist yet, and the checks skip it until it does. A
//                product without it must have its folder.
//   releasedFrom  set while another repository still releases the product: a
//                release tag here is refused (release-target) until the cutover.
//   notReleased  set while the product may not be released at all, with the
//                reason: a release tag and a real release run are refused.
//   mayNameOthers  files (relative to dir) that may name another product's
//                package as data, never import it (check-boundaries).
//   isolation    what scripts/test-isolated.mjs keeps from the installed product:
//     stripEnv   prefixes of variables that point at a real installation;
//     stateEnv   variables set to a folder of that name below the temporary home;
//     socketEnv  variables set to the run's own tmux socket;
//     services   launchd labels and systemd user units whose real entries must
//                not change during a run.
import * as fs from "node:fs";
import * as path from "node:path";

export const PRODUCTS = {
  "agent-switch": {
    name: "Agent Switch",
    kind: "tauri",
    dir: "apps/agent-switch",
    tagPrefix: "switch-v",
    npm: "@event4u/agent-switch",
    bundleId: "com.event4u.agent-switch",
    productName: "agent-switch",
    // The install check finds the other product by its package name, and the
    // bridge (with its test) runs the Nexus CLI it finds by that name.
    mayNameOthers: ["src/other-product.ts", "src/nexus-bridge.ts", "tests/nexus-bridge.test.ts", "src/tooling.ts", "tests/tooling.test.ts", "gui/src/agent-config.ts"],
    isolation: {
      stripEnv: ["AGENT_SWITCH"],
      stateEnv: { AGENT_SWITCH_HOME: ".agent-switch" },
      socketEnv: ["AGENT_SWITCH_HOST_SOCKET"],
      services: { launchd: ["com.event4u.agent-switch"], systemd: ["agent-switch.service"] },
    },
  },
  "agent-nexus": {
    name: "Agent Nexus",
    kind: "tauri",
    dir: "apps/agent-nexus",
    tagPrefix: "nexus-v",
    npm: "@event4u/agent-nexus",
    bundleId: "com.event4u.agent-nexus",
    productName: "agent-nexus",
    // The install check and replace find Agent Switch by its package name; the
    // tests that fake an installed Switch write that name.
    mayNameOthers: ["src/other-product.ts", "tests/cli-e2e.test.ts", "tests/service.test.ts", "src/tooling.ts", "tests/tooling.test.ts", "gui/src/agent-config.ts"],
    isolation: {
      stripEnv: ["EVENT4U"],
      stateEnv: {},
      socketEnv: [],
      services: { launchd: [], systemd: [] },
    },
  },
  "agent-space": {
    name: "Agent Space",
    kind: "cli",
    dir: "apps/agent-space",
    tagPrefix: "space-v",
    npm: "@event4u/agent-space",
    // The name is checked before the first public version (E6, owner-open).
    notReleased: "no public version before the name check (road-to-a-memory-that-travels-with-its-owner, E6)",
    // The owner's memory: a headless CLI whose files live in the Space home
    // (roadmap road-to-a-memory-that-travels-with-its-owner, E1 and D4).
    isolation: {
      stripEnv: ["EVENT4U_SPACE"],
      stateEnv: { EVENT4U_SPACE_HOME: ".event4u-space" },
      socketEnv: [],
      services: { launchd: [], systemd: [] },
    },
  },
  "agent-environment": {
    name: "Agent Environment",
    kind: "cli",
    dir: "apps/agent-environment",
    tagPrefix: "environment-v",
    npm: "@event4u/agent-environment",
    // The names are checked before the first public version (roadmap
    // road-to-an-environment-every-tree-can-start, 1.1 and OQ-5).
    notReleased: "no public version before the owner settles the name check (road-to-an-environment-every-tree-can-start 1.1, OQ-5)",
    // Running copies of a project: a headless CLI whose state lives in the
    // Environment home (roadmap road-to-an-environment-every-tree-can-start).
    isolation: {
      stripEnv: ["EVENT4U_ENVIRONMENT"],
      stateEnv: { EVENT4U_ENVIRONMENT_HOME: ".event4u-environment" },
      socketEnv: [],
      services: { launchd: [], systemd: [] },
    },
  },
  "agent-config": {
    name: "agent-config",
    kind: "cli",
    dir: "apps/agent-config",
    tagPrefix: "config-v",
    npm: "@event4u/agent-config",
    // Until the cutover (road-to-agent-config-in-the-platform 6.3) the
    // event4u-app/agent-config repository writes and publishes it; the copy
    // here follows by sync-line.
    importedFrom: "event4u-app/agent-config",
    // Names the Switch package as install advice, never imports it.
    mayNameOthers: ["src/install/agentSwitchDetection.ts", "tests/install/agentSwitchDetection.test.ts"],
    releasedFrom: "event4u-app/agent-config",
    isolation: {
      stripEnv: ["AGENT_CONFIG"],
      stateEnv: {},
      socketEnv: [],
      services: { launchd: [], systemd: [] },
    },
  },
};

/** The products a check covers below `root`, and the names of imported
 *  products whose folder has not arrived yet. Any other product counts as
 *  present, so a missing folder of one still fails its check. */
export function presentProducts(products, root) {
  const present = {};
  const missing = [];
  for (const [name, p] of Object.entries(products)) {
    if (p.importedFrom && !fs.existsSync(path.join(root, p.dir))) missing.push(name);
    else present[name] = p;
  }
  return { present, missing };
}

/** One line naming the products a check skips because their folder does not exist yet. */
export const skippedNote = (missing, products) =>
  missing.map((name) => `skipped ${name}: ${products[name].dir} does not exist yet (registered before its import)`).join("\n");
