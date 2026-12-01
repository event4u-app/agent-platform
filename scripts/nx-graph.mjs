#!/usr/bin/env node
// The Nx project graph, reduced to what a reviewer must notice: each project's
// folder, its product, part and scope tags, and the projects it depends on. Nx runs
// with no plugins and no source analysis (nx.json), so every edge here is an
// `implicitDependencies` entry in a project.json.
//
//   node scripts/nx-graph.mjs           print the graph Nx computes
//   node scripts/nx-graph.mjs --write   store it as tests/fixtures/nx-graph.json
//
// `declaredGraph` reads the same thing from the project.json files without Nx,
// so the snapshot test also runs where the workspace is not installed.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SNAPSHOT = path.join(ROOT, "tests", "fixtures", "nx-graph.json");
export const UPDATE = "node scripts/nx-graph.mjs --write";

const OWN_TAG = /^(product|part|scope):/;

function normalize(nodes) {
  const projects = {};
  for (const name of Object.keys(nodes).sort()) {
    const n = nodes[name];
    projects[name] = {
      root: n.root,
      tags: n.tags.filter((t) => OWN_TAG.test(t)).sort(),
      // A workspace dependency in package.json and its implicitDependencies entry are one edge.
      dependsOn: [...new Set(n.deps.filter((d) => !d.startsWith("npm:")))].sort(),
    };
  }
  return { projects };
}

// The folders pnpm treats as workspace packages (pnpm-workspace.yaml `packages`:
// one-level `*` globs, and `!` exclusions of a folder or of everything below it,
// which is all the file uses).
export function workspacePackages(root = ROOT) {
  const yaml = fs.readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8");
  const globs = [];
  const excluded = [];
  let inPackages = false;
  for (const line of yaml.split("\n")) {
    if (/^\S/.test(line)) inPackages = line.startsWith("packages:");
    else if (inPackages && /^\s+-\s+/.test(line)) {
      const glob = line.replace(/^\s+-\s+/, "").replace(/["']/g, "").trim();
      if (glob.startsWith("!")) excluded.push(glob.slice(1).replace(/\/\*\*$/, ""));
      else globs.push(glob);
    }
  }
  const isExcluded = (dir) => excluded.some((e) => dir === e || dir.startsWith(`${e}/`));
  const expand = (base, parts) => {
    if (parts.length === 0) return [base];
    const [head, ...rest] = parts;
    const abs = path.join(root, base);
    if (head !== "*") return fs.existsSync(path.join(abs, head)) ? expand(path.posix.join(base, head), rest) : [];
    if (!fs.existsSync(abs)) return [];
    return fs
      .readdirSync(abs, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== "node_modules")
      .flatMap((e) => expand(path.posix.join(base, e.name), rest));
  };
  return globs
    .flatMap((g) => expand("", g.split("/")))
    .filter((dir) => !isExcluded(dir) && fs.existsSync(path.join(root, dir, "package.json")))
    .sort();
}

// Folders whose subfolders hold no project of this workspace (.nxignore lines
// `<dir>/**/project.json`): an imported repository's fixtures.
function opaqueFolders(root) {
  const file = path.join(root, ".nxignore");
  if (!fs.existsSync(file)) return new Set();
  return new Set(
    fs.readFileSync(file, "utf8").split("\n").map((l) => /^([^!#\s][^*]*)\/\*\*\/project\.json$/.exec(l.trim())?.[1]).filter(Boolean),
  );
}

// Every project.json below apps/ and packages/, as Nx would read it (.nxignore
// included).
export function projectFiles(root = ROOT) {
  const found = [];
  const opaque = opaqueFolders(root);
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (!e.isDirectory() || ["node_modules", "dist", "dist-test", "target", ".astro"].includes(e.name)) continue;
      const sub = path.posix.join(dir, e.name);
      if (fs.existsSync(path.join(root, sub, "project.json"))) found.push(sub);
      if (!opaque.has(sub)) walk(sub);
    }
  };
  for (const top of ["apps", "packages"]) if (fs.existsSync(path.join(root, top))) walk(top);
  return found.sort();
}

export function declaredGraph(root = ROOT) {
  const nodes = {};
  for (const dir of projectFiles(root)) {
    const p = JSON.parse(fs.readFileSync(path.join(root, dir, "project.json"), "utf8"));
    nodes[p.name] = { root: dir, tags: p.tags ?? [], deps: p.implicitDependencies ?? [] };
  }
  return normalize(nodes);
}

export function nxBinary(root = ROOT) {
  const bin = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "nx.cmd" : "nx");
  return fs.existsSync(bin) ? bin : null;
}

export function nxGraph(root = ROOT) {
  const bin = nxBinary(root);
  if (!bin) throw new Error("nx is not installed: run `pnpm install` first");
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nx-graph-")), "graph.json");
  const r = spawnSync(bin, ["graph", `--file=${out}`], {
    cwd: root,
    encoding: "utf8",
    shell: process.platform === "win32",
    env: { ...process.env, NX_DAEMON: "false", NX_NO_CLOUD: "true", NX_TUI: "false" },
  });
  if (r.status !== 0) throw new Error(`nx graph failed:\n${r.stdout}\n${r.stderr}`);
  const { graph } = JSON.parse(fs.readFileSync(out, "utf8"));
  fs.rmSync(path.dirname(out), { recursive: true, force: true });
  const nodes = {};
  for (const [name, n] of Object.entries(graph.nodes)) {
    nodes[name] = { root: n.data.root, tags: n.data.tags ?? [], deps: (graph.dependencies[name] ?? []).map((d) => d.target) };
  }
  return normalize(nodes);
}

export const serialize = (graph) => JSON.stringify(graph, null, 2) + "\n";

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const graph = serialize(nxGraph());
  if (process.argv.includes("--write")) {
    fs.mkdirSync(path.dirname(SNAPSHOT), { recursive: true });
    fs.writeFileSync(SNAPSHOT, graph);
    console.log(`wrote ${path.relative(ROOT, SNAPSHOT)}`);
  } else process.stdout.write(graph);
}
