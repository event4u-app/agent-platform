// The two products of this repository and the identifiers each one owns
// (installed clients and the registry know a product by them). A release or
// publish is refused when a module drifts from them.
export const PRODUCTS = {
  "agent-switch": {
    name: "Agent Switch",
    tagPrefix: "switch-v",
    npm: "@event4u/agent-switch",
    bundleId: "com.event4u.agent-switch",
    productName: "agent-switch",
  },
  "agent-nexus": {
    name: "Agent Nexus",
    tagPrefix: "nexus-v",
    npm: "@event4u/agent-nexus",
    bundleId: "com.event4u.agent-nexus",
    productName: "agent-nexus",
  },
};
