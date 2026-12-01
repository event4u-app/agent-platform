// A third product of kind `cli`, for tests only: it joins the real registry in a
// copy of scripts/, so a test shows that adding a product needs no script change.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export const THIRD = {
  "agent-fixture": {
    name: "Agent Fixture",
    kind: "cli",
    dir: "apps/agent-fixture",
    tagPrefix: "fixture-v",
    npm: "@event4u/agent-fixture",
    isolation: {
      stripEnv: ["AGENT_FIXTURE"],
      stateEnv: { AGENT_FIXTURE_HOME: ".agent-fixture" },
      socketEnv: [],
      services: { launchd: [], systemd: [] },
    },
  },
};

/** A temporary root whose scripts/ is a copy of the real one, with the fixture product in its registry. */
export function rootWithThirdProduct() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "third-"));
  const scripts = path.join(root, "scripts");
  fs.mkdirSync(scripts);
  for (const name of fs.readdirSync(path.join(ROOT, "scripts")).filter((n) => n.endsWith(".mjs") && n !== "products.mjs")) {
    fs.copyFileSync(path.join(ROOT, "scripts", name), path.join(scripts, name));
  }
  const real = pathToFileURL(path.join(ROOT, "scripts", "products.mjs")).href;
  const fixture = pathToFileURL(fileURLToPath(import.meta.url)).href;
  fs.writeFileSync(
    path.join(scripts, "products.mjs"),
    `export * from ${JSON.stringify(real)};\nimport { PRODUCTS as REAL } from ${JSON.stringify(real)};\nimport { THIRD } from ${JSON.stringify(fixture)};\nexport const PRODUCTS = { ...REAL, ...THIRD };\n`,
  );
  return root;
}

/** Writes files below `root`; keys are paths relative to it. */
export function plant(root, files) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
}
