// The readers of what a repository already says. Fixture: tests/fixtures/shop (fake).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { absoluteHost, composeVariables, envKeys, findComposeFiles, findDevContainer, findEnvTemplates, findPackageManifests, insideReal, maskInterpolation, parseJsonc, readCompose, rel } from "../src/sources.js";
import { FIXTURES, tempDir } from "./helpers.js";

const API = path.join(FIXTURES, "shop", "shop-api");
const WEB = path.join(FIXTURES, "shop", "shop-web");

test("Compose files: base first, then overrides, in the root and docker/", () => {
  assert.deepEqual(findComposeFiles(API).map((f) => rel(API, f)), ["compose.yaml", "docker/compose.override.yaml"]);
  assert.deepEqual(findComposeFiles(path.join(FIXTURES, "nope")), []);
});

test("a Compose file yields its services with lines and every row doctor reads", () => {
  const c = readCompose(path.join(API, "compose.yaml"));
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.services.map((s) => s.name), ["api", "worker", "db", "maps-api"]);
  const api = c.services[0]!;
  assert.equal(api.line, 3);
  assert.deepEqual(api.containerName, { value: "shop-api", line: 5 });
  assert.deepEqual(api.ports, [{ value: "8080:8080", line: 7 }]);
  assert.deepEqual(api.absoluteMounts.map((m) => m.value), ["/var/run/docker.sock:/var/run/docker.sock"]);
  assert.deepEqual(api.dependsOn, ["db"]);
  assert.equal(c.services[3]!.privileged?.line, 34);
  assert.deepEqual(c.services[3]!.expose.map((e) => e.value), ["9000"]);
  assert.deepEqual(c.externalNetworks, [{ value: "shared", line: 41 }]);
  const vars = new Map(c.variables.map((v) => [v.name, v]));
  assert.equal(vars.get("DB_PASSWORD")?.hasDefault, false);
  assert.equal(vars.get("MAPS_URL")?.hasDefault, true);
});

test("variables: defaults, required forms, $$ escapes and comments", () => {
  const v = composeVariables("a: ${A}\nb: ${B:-x} ${C-y} ${D:?e} ${E+z}\nc: $$NOT $F\n# ${G}\n");
  assert.deepEqual(v.map((x) => [x.name, x.hasDefault, x.line]), [["A", false, 1], ["B", true, 2], ["C", true, 2], ["D", false, 2], ["E", true, 2], ["F", false, 3]]);
});

test("a host path is machine-bound when absolute, home-relative or $HOME-based", () => {
  for (const p of ["/srv", "~/x", "C:\\data", "C:/data", "${HOME}/x", "$HOME/x", "\\\\server\\share"]) assert.equal(absoluteHost(p), true, p);
  for (const p of ["./x", ".", "data", "../shared"]) assert.equal(absoluteHost(p), false, p);
});

test("long-syntax ports and binds, and a Windows host path, are read", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "compose.yaml");
  fs.writeFileSync(file, 'services:\n  a:\n    image: x\n    ports:\n      - target: 80\n        published: "8081"\n    volumes:\n      - type: bind\n        source: /opt/data\n        target: /data\n      - "C:\\\\data:/data"\n');
  const s = readCompose(file).services[0]!;
  assert.deepEqual(s.ports.map((p) => p.value), ["8081:80"]);
  assert.deepEqual(s.absoluteMounts.map((m) => m.value), ["/opt/data", "C:\\data:/data"]);
});

test("a Compose file that does not parse yields its error and no services", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "compose.yaml");
  fs.writeFileSync(file, "services:\n  a: [unclosed\n");
  const c = readCompose(file);
  assert.equal(c.services.length, 0);
  assert.ok(c.errors.length > 0 && c.errors[0]!.line > 0);
});

test("env templates give key names and lines, never values", () => {
  assert.deepEqual(findEnvTemplates(API).map((f) => rel(API, f)), [".env.example"]);
  const keys = envKeys(path.join(API, ".env.example"));
  assert.deepEqual(keys, [
    { key: "APP_URL", line: 2 },
    { key: "DB_HOST", line: 3 },
    { key: "DB_PASSWORD", line: 4 },
    { key: "MAIL_TOKEN", line: 5 },
    { key: "QUEUE", line: 6 },
  ]);
  assert.ok(!JSON.stringify(keys).includes("change-me"));
});

test("the development-container file is read as JSON with comments and trailing commas", () => {
  const d = findDevContainer(API);
  assert.ok(d);
  assert.equal(d.error, undefined);
  assert.deepEqual(d.composeFiles, [path.join(API, "compose.yaml")]);
  assert.equal(d.service, "api");
  assert.deepEqual(d.forwardPorts, [8080]);
  assert.equal(findDevContainer(WEB), null);
  assert.deepEqual(parseJsonc('{"a": "http://x//y", /* c */ "b": [1,],}'), { a: "http://x//y", b: [1] });
});

test("package manifests give their name and script names, never the commands", () => {
  const web = findPackageManifests(WEB);
  assert.deepEqual(web.map((m) => [m.kind, m.name, m.scripts]), [["npm", "shop-web", ["build", "dev"]]]);
  assert.deepEqual(findPackageManifests(API).map((m) => [m.kind, m.name]), [["composer", "example/shop-api"]]);
});

// Review findings A, F, G, H and I.
const REVIEW = path.join(FIXTURES, "review-compose");
const canLink = process.platform !== "win32";

test("a merge key (<<: *anchor) gives a service its merged keys; an explicit key wins", () => {
  const c = readCompose(path.join(REVIEW, "compose.yaml"));
  assert.deepEqual(c.errors, []);
  const merged = c.services.find((s) => s.name === "merged")!;
  assert.equal(merged.privileged?.value, true);
  assert.equal(merged.containerName?.value, "merged-name");
  assert.deepEqual(merged.ports.map((p) => p.value), ["8088:80"]);
  assert.deepEqual(merged.absoluteMounts.map((m) => m.value), ["/srv/merged:/merged"]);
  assert.equal(merged.networkMode?.value, "host");
  assert.equal(merged.image?.value, "example/merged");
  const over = c.services.find((s) => s.name === "overridden")!;
  assert.equal(over.privileged, undefined, "an explicit privileged: false wins over the merged true");
});

test("a short bind whose host side is an interpolation with an absolute default is machine-bound", () => {
  const c = readCompose(path.join(REVIEW, "compose.yaml"));
  const s = c.services.find((x) => x.name === "interpolated")!;
  assert.equal(s.absoluteMounts.length, 1, JSON.stringify(s.absoluteMounts));
  assert.equal(s.absoluteMounts[0]!.value, "${DATA_DIR:-…}:/data");
});

test("no interpolation default reaches any text field readCompose returns", () => {
  const c = readCompose(path.join(REVIEW, "compose.yaml"));
  const all = JSON.stringify(c.services);
  for (const raw of ["demo-secret-value", "fake-image-default-value", "fake-build-default-value", "fake-cname-default-value", "fake-expose-default-value", "fake-data-default-value", "fake-netmode-default-value", "fake-envfile-default-value"]) {
    assert.ok(!all.includes(raw), `${raw} leaked: ${all}`);
  }
  const s = c.services.find((x) => x.name === "interpolated")!;
  assert.deepEqual(s.ports.map((p) => p.value), ["${PORT:-…}:80"]);
  assert.equal(s.image?.value, "${IMAGE:-…}");
});

test("maskInterpolation keeps the name and operator and drops the word", () => {
  assert.equal(maskInterpolation("a ${X:-d} ${Y-d} ${Z:?must} ${W?e} ${V:+alt} ${U+alt} ${T} $S"), "a ${X:-…} ${Y-…} ${Z:?…} ${W?…} ${V:+…} ${U+…} ${T} $S");
  assert.equal(maskInterpolation("${A:-${B:-inner-secret}}/x"), "${A:-…}/x");
});

test("JSONC: a trailing-comma pattern inside a string is kept", () => {
  assert.deepEqual(parseJsonc('{"dockerComposeFile": "compose,}.yaml", "a": [1, "x,]",],}'), { dockerComposeFile: "compose,}.yaml", a: [1, "x,]"] });
});

/** A repository with a symlinked docker/ folder and file leading into another checkout. */
function escapeRepo(t: { after: (fn: () => void) => void }): { repo: string; other: string } {
  const root = tempDir(t);
  const repo = path.join(root, "repo");
  const other = path.join(root, "other");
  fs.mkdirSync(path.join(other, "docker"), { recursive: true });
  fs.mkdirSync(path.join(other, ".devcontainer"), { recursive: true });
  fs.writeFileSync(path.join(other, "docker", "compose.yaml"), "services: {}\n");
  fs.writeFileSync(path.join(other, "docker", ".env.example"), "OTHER=1\n");
  fs.writeFileSync(path.join(other, "compose.yaml"), "services: {}\n");
  fs.writeFileSync(path.join(other, ".devcontainer", "devcontainer.json"), '{"dockerComposeFile": "../compose.yaml"}\n');
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, "compose.yml"), "services: {}\n");
  fs.symlinkSync(path.join(other, "docker"), path.join(repo, "docker"));
  fs.symlinkSync(path.join(other, "compose.yaml"), path.join(repo, "compose.override.yaml"));
  return { repo, other };
}

test("discovery skips a symlinked folder or file whose real path leaves the repository", (t) => {
  if (!canLink) return t.skip("symlinks need privileges on Windows");
  const { repo } = escapeRepo(t);
  assert.deepEqual(findComposeFiles(repo).map((f) => rel(repo, f)), ["compose.yml"]);
  assert.deepEqual(findEnvTemplates(repo), []);
});

test("discovery keeps a symlink that stays inside the repository", (t) => {
  if (!canLink) return t.skip("symlinks need privileges on Windows");
  const repo = path.join(tempDir(t), "repo");
  fs.mkdirSync(path.join(repo, "real-docker"), { recursive: true });
  fs.writeFileSync(path.join(repo, "real-docker", "compose.yaml"), "services: {}\n");
  fs.symlinkSync(path.join(repo, "real-docker"), path.join(repo, "docker"));
  fs.writeFileSync(path.join(repo, "compose.base.yml"), "services: {}\n");
  fs.symlinkSync(path.join(repo, "compose.base.yml"), path.join(repo, "compose.yaml"));
  assert.deepEqual(findComposeFiles(repo).map((f) => rel(repo, f)), ["compose.yaml", "compose.base.yml", "docker/compose.yaml"]);
});

test("a development-container file behind a symlink out of the repository is not read; compose files outside are dropped and named", (t) => {
  if (!canLink) return t.skip("symlinks need privileges on Windows");
  const { repo, other } = escapeRepo(t);
  fs.symlinkSync(path.join(other, ".devcontainer"), path.join(repo, ".devcontainer"));
  assert.equal(findDevContainer(repo), null);
  const repo2 = path.join(tempDir(t), "repo2");
  fs.mkdirSync(path.join(repo2, ".devcontainer"), { recursive: true });
  fs.writeFileSync(path.join(repo2, "compose.yaml"), "services: {}\n");
  fs.symlinkSync(other, path.join(repo2, "linked"));
  fs.writeFileSync(path.join(repo2, ".devcontainer", "devcontainer.json"), '{"dockerComposeFile": ["../compose.yaml", "../linked/compose.yaml", "../../other/compose.yaml"]}\n');
  const d = findDevContainer(repo2)!;
  assert.deepEqual(d.composeFiles, [path.join(repo2, "compose.yaml")]);
  assert.deepEqual(d.outside, [path.join(repo2, "linked", "compose.yaml"), path.join(path.dirname(repo2), "other", "compose.yaml")]);
});

test("insideReal resolves through symlinks and answers null outside the repository", (t) => {
  if (!canLink) return t.skip("symlinks need privileges on Windows");
  const { repo, other } = escapeRepo(t);
  assert.equal(insideReal(repo, path.join(repo, "docker", "compose.yaml")), null);
  assert.equal(insideReal(repo, path.join(repo, "compose.yml")), path.join(repo, "compose.yml"));
  assert.equal(insideReal(repo, path.join(repo, "missing", "x.yaml")), path.join(repo, "missing", "x.yaml"));
  assert.equal(insideReal(repo, path.join(repo, "..", "other", "compose.yaml")), null);
  assert.ok(other);
});
