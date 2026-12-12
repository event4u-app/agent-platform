// The manifest schema 1: what parses, what is refused with a key path and a
// line, and the project section the environment-repository roadmap fills.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { formatClock, loadManifest, MANIFEST_FILE, parseClock, parseManifest, refPath, resolveRef } from "../src/manifest.js";
import { tempDir } from "./helpers.js";

const GOOD = `schema: 1
name: shop
environment:
  repositories:
    api: ../shop-api
    web: ../shop-web
  compose:
    - api:compose.yaml
    - api:docker/compose.env.yaml
  parts:
    api:
      repository: api
      services: [api, worker]
    web:
      repository: web
      services: [web]
    maps:
      repository: api
      services: [maps-api]
      switch: off
      when_off:
        MAPS_URL: ""
  entry:
    routes:
      /: web:3000
      /api/: api:8080
  values:
    - template: api:.env.example
      parts: [api]
  secrets:
    from: main-checkout
    keys: [DB_PASSWORD]
  data:
    class: synthetic
  lifetime:
    default: 8h
    maximum: 3d
    retention: 7d
    share: 2h
x-team-note: kept for its owner
`;

test("a full manifest parses: paths resolve against its folder, clocks, switches and routes", () => {
  const dir = path.resolve("/projects/shop-environment");
  const { manifest, errors } = parseManifest(GOOD, dir);
  assert.deepEqual(errors, []);
  assert.ok(manifest);
  assert.equal(manifest.name, "shop");
  assert.equal(manifest.environment.repositories.api, path.resolve(dir, "../shop-api"));
  assert.deepEqual(manifest.environment.compose[1], { repository: "api", path: "docker/compose.env.yaml" });
  assert.equal(refPath(manifest, manifest.environment.compose[1]!), path.join(path.resolve(dir, "../shop-api"), "docker", "compose.env.yaml"));
  assert.equal(manifest.environment.parts.maps?.switch, "off");
  assert.deepEqual(manifest.environment.parts.maps?.whenOff, { MAPS_URL: "" });
  assert.equal(manifest.environment.parts.api?.switch, undefined, "a part without switch always runs");
  assert.deepEqual(manifest.environment.entry.routes["/api/"], { service: "api", port: 8080 });
  assert.deepEqual(manifest.environment.lifetime.default, { ms: 8 * 3_600_000 });
  assert.deepEqual(manifest.environment.secrets.keys, ["DB_PASSWORD"]);
});

test("CRLF line endings parse the same", () => {
  const { errors } = parseManifest(GOOD.replace(/\n/g, "\r\n"), path.resolve("/p"));
  assert.deepEqual(errors, []);
});

test("an unknown key, a bad clock and a dangling reference are refused with the key and its line", () => {
  const bad = GOOD.replace("  data:\n", "  datta:\n").replace("default: 8h", "default: 8 hours").replace("api:docker/compose.env.yaml", "nope:compose.yaml");
  const { manifest, errors } = parseManifest(bad, path.resolve("/p"));
  assert.equal(manifest, null);
  const byKey = new Map(errors.map((e) => [e.key, e]));
  const lines = bad.split("\n");
  const lineOf = (needle: string): number => lines.findIndex((l) => l.includes(needle)) + 1;
  assert.equal(byKey.get("environment.datta")?.line, lineOf("datta:"));
  assert.equal(byKey.get("environment.lifetime.default")?.line, lineOf("8 hours"));
  assert.equal(byKey.get("environment.compose[1]")?.line, lineOf("nope:compose.yaml"));
});

test("paths that only work on one machine or escape a repository are refused", () => {
  for (const [from, to, key] of [
    ["    api: ../shop-api", "    api: /Users/someone/shop-api", "environment.repositories.api"],
    ["    api: ../shop-api", "    api: ~/shop-api", "environment.repositories.api"],
    ["    - api:compose.yaml", "    - api:../compose.yaml", "environment.compose[0]"],
    ["    - api:compose.yaml", "    - api:/etc/compose.yaml", "environment.compose[0]"],
    ["    - api:compose.yaml", "    - api:docker\\\\compose.yaml", "environment.compose[0]"],
  ] as const) {
    const { errors } = parseManifest(GOOD.replace(from, to), path.resolve("/p"));
    assert.ok(errors.some((e) => e.key === key), `${to}: ${JSON.stringify(errors)}`);
  }
});

test("a service in two parts, a route to no part, when_off on an always-on part and a bad data class are refused", () => {
  const cases: [string, string, string][] = [
    ["      services: [web]", "      services: [web, api]", "environment.parts.web.services"],
    ["      /: web:3000", "      /: ghost:3000", "environment.entry.routes./"],
    ["      services: [api, worker]\n", "      services: [api, worker]\n      when_off: {A: b}\n", "environment.parts.api.when_off"],
    ["    class: synthetic", "    class: mixed", "environment.data.class"],
    ["name: shop", "name: Shop!", "name"],
    ["schema: 1", "schema: 2", "schema"],
  ];
  for (const [from, to, key] of cases) {
    const { errors } = parseManifest(GOOD.replace(from, to), path.resolve("/p"));
    assert.ok(errors.some((e) => e.key === key), `${key}: ${JSON.stringify(errors)}`);
  }
});

test("without environment.repositories, the project section's members are the repositories", () => {
  const text = `schema: 1
name: shop
project:
  main: api
  members:
    api: { path: shop-api, remote: "git@example.invalid:shop/api.git", branch: main }
    web: { path: shop-web, optional: true }
environment:
  compose: [api:compose.yaml]
  parts:
    api: { repository: api, services: [api] }
`;
  const dir = path.resolve("/envrepo");
  const { manifest, errors } = parseManifest(text, dir);
  assert.deepEqual(errors, []);
  assert.equal(manifest?.environment.repositories.web, path.join(dir, "shop-web"));
  assert.equal(manifest?.project?.main, "api");
  assert.equal(manifest?.project?.members.web?.optional, true);
  const noMain = parseManifest(text.replace("main: api", "main: db"), dir);
  assert.ok(noMain.errors.some((e) => e.key === "project.main"));
});

test("no repositories and no members is one error, not a crash", () => {
  const { errors } = parseManifest("schema: 1\nname: shop\nenvironment:\n  compose: [api:compose.yaml]\n  parts: {}\n", path.resolve("/p"));
  assert.ok(errors.some((e) => e.key === "environment.repositories"));
});

test("YAML that does not parse yields an error with its line", () => {
  const { manifest, errors } = parseManifest("schema: 1\nname: [unclosed\n", path.resolve("/p"));
  assert.equal(manifest, null);
  assert.ok(errors.length > 0 && errors[0]!.line > 0);
});

test("loadManifest takes a file or its folder and lists every error on refusal", (t) => {
  const dir = tempDir(t);
  assert.throws(() => loadManifest(dir), (e: { exit?: number }) => e.exit === 1);
  fs.writeFileSync(path.join(dir, MANIFEST_FILE), GOOD);
  assert.equal(loadManifest(dir).name, "shop");
  assert.equal(loadManifest(path.join(dir, MANIFEST_FILE)).dir, dir);
  fs.writeFileSync(path.join(dir, MANIFEST_FILE), GOOD.replace("name: shop", "name: Bad Name"));
  assert.throws(() => loadManifest(dir), (e: { exit?: number; message: string }) => e.exit === 2 && /agent-environment\.yml:2 name/.test(e.message));
});

test("clocks: minutes, hours, days and never, and nothing else", () => {
  assert.deepEqual(parseClock("30m"), { ms: 1_800_000 });
  assert.deepEqual(parseClock("7d"), { ms: 604_800_000 });
  assert.equal(parseClock("never"), "never");
  for (const bad of ["0h", "8", "8H", "1.5h", "-1h", "8h30m", ""]) assert.equal(parseClock(bad), null, bad);
  assert.equal(formatClock({ ms: 86_400_000 * 2 }), "2d");
  assert.equal(formatClock({ ms: 90 * 60_000 }), "90m");
});

// Review findings A, C, D and E.
test("Windows spellings are refused in a file reference: streams, trailing dots or spaces, device names", () => {
  for (const bad of ["api:compose.yaml:other", "api:docker./compose.yaml", "api:compose.yaml.", "api:docker /compose.yaml", "api:con", "api:CON.yaml", "api:docker/nul.txt", "api:Com1.yaml", "api:lpt9"]) {
    const { errors } = parseManifest(GOOD.replace("    - api:compose.yaml", `    - "${bad}"`), path.resolve("/p"));
    assert.ok(errors.some((e) => e.key === "environment.compose[0]"), `${bad}: ${JSON.stringify(errors)}`);
  }
  for (const good of ["api:console.yaml", "api:com10.yaml", "api:docker/compose.yaml"]) {
    const { errors } = parseManifest(GOOD.replace("    - api:compose.yaml", `    - "${good}"`), path.resolve("/p"));
    assert.deepEqual(errors, [], good);
  }
});

test("an inherited object property is no member and no part", () => {
  const text = `schema: 1
name: shop
project:
  main: constructor
  members:
    api: { path: shop-api }
environment:
  compose: [api:compose.yaml]
  parts:
    api: { repository: api, services: [api] }
  values:
    - template: api:.env.example
      parts: [constructor]
`;
  const { errors } = parseManifest(text, path.resolve("/p"));
  assert.ok(errors.some((e) => e.key === "project.main"), JSON.stringify(errors));
  assert.ok(errors.some((e) => e.key === "environment.values[0].parts"), JSON.stringify(errors));
});

test("a when_off key named __proto__ is kept as a value, not swallowed", () => {
  const { manifest, errors } = parseManifest(GOOD.replace('        MAPS_URL: ""', '        MAPS_URL: ""\n        __proto__: "x"'), path.resolve("/p"));
  assert.deepEqual(errors, []);
  assert.ok(Object.hasOwn(manifest!.environment.parts.maps!.whenOff, "__proto__"));
});

test("a route's container port is 1 to 65535", () => {
  for (const bad of ["web:99999", "web:65536", "web:0"]) {
    const { errors } = parseManifest(GOOD.replace("      /: web:3000", `      /: ${bad}`), path.resolve("/p"));
    assert.ok(errors.some((e) => e.key === "environment.entry.routes./"), `${bad}: ${JSON.stringify(errors)}`);
  }
  assert.deepEqual(parseManifest(GOOD.replace("      /: web:3000", "      /: web:65535"), path.resolve("/p")).errors, []);
});

test("resolveRef refuses a reference whose real path leaves the repository through a symlink", (t) => {
  if (process.platform === "win32") return t.skip("symlinks need privileges on Windows");
  const root = tempDir(t);
  const envDir = path.join(root, "env");
  const api = path.join(root, "shop-api");
  const other = path.join(root, "other");
  fs.mkdirSync(envDir);
  fs.mkdirSync(api);
  fs.mkdirSync(path.join(other, "docker"), { recursive: true });
  fs.writeFileSync(path.join(other, "docker", "compose.yaml"), "services: {}\n");
  fs.writeFileSync(path.join(api, "compose.yaml"), "services: {}\n");
  fs.symlinkSync(path.join(other, "docker"), path.join(api, "docker"));
  const text = "schema: 1\nname: shop\nenvironment:\n  repositories:\n    api: ../shop-api\n  compose: [api:compose.yaml, api:docker/compose.yaml, api:missing.yaml]\n  parts:\n    api: { repository: api, services: [api] }\n";
  fs.writeFileSync(path.join(envDir, MANIFEST_FILE), text);
  const m = loadManifest(envDir);
  assert.equal(resolveRef(m, m.environment.compose[0]!), path.join(api, "compose.yaml"));
  assert.throws(() => resolveRef(m, m.environment.compose[1]!), (e: { exit?: number; message: string }) => e.exit === 2 && /outside/.test(e.message));
  assert.equal(resolveRef(m, m.environment.compose[2]!), path.join(api, "missing.yaml"), "a missing file resolves lexically so the caller reports it missing");
});
