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
//   mayNameOthers  files (relative to dir) that may name another product's
//                package as data, never import it (check-boundaries).
//   isolation    what scripts/test-isolated.mjs keeps from the installed product:
//     stripEnv   prefixes of variables that point at a real installation;
//     stateEnv   variables set to a folder of that name below the temporary home;
//     socketEnv  variables set to the run's own tmux socket;
//     services   launchd labels and systemd user units whose real entries must
//                not change during a run.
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
    mayNameOthers: ["src/other-product.ts", "src/nexus-bridge.ts", "tests/nexus-bridge.test.ts"],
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
    mayNameOthers: ["src/other-product.ts", "tests/cli-e2e.test.ts", "tests/service.test.ts"],
    isolation: {
      stripEnv: ["EVENT4U"],
      stateEnv: {},
      socketEnv: [],
      services: { launchd: [], systemd: [] },
    },
  },
};
