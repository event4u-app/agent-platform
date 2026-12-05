// The shared secret fixture corpus (roadmap road-to-privacy-that-holds-in-every-product,
// step 2.1). Every product's guard test reads it through this loader, so the
// files and their meaning stay in one place.
//
// The files never hold a credential-shaped string in one piece: each vendor
// prefix and PEM marker is split by CUT, which the loader removes. That keeps
// Git hosts' push protection and secret scanners from reading a fixture as a
// live credential, while every test sees the assembled text. All values are
// synthetic (FAKE / fixture markers, `.invalid` hosts) and grant nothing.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const CORPUS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const CUT = "{{cut}}";

/** Fixtures a guard must find at high confidence, unless named in `limits.txt`. */
export const FOUND_DIR = path.join(CORPUS_DIR, "found");
/** Look-alikes a guard must not report at high confidence. */
export const CLEAN_DIR = path.join(CORPUS_DIR, "clean");
export const LIMITS_FILE = path.join(CORPUS_DIR, "limits.txt");

/** The assembled text of one fixture file. */
export function assemble(raw) {
  return raw.split(CUT).join("");
}

function readDir(dir, expect) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".txt"))
    .sort()
    .map((f) => ({
      name: f.slice(0, -".txt".length),
      expect,
      file: path.join(dir, f),
      text: assemble(fs.readFileSync(path.join(dir, f), "utf8")),
    }));
}

/** Every fixture: `{ name, expect: "found" | "clean", file, text }`. */
export function loadCorpus() {
  return [...readDir(FOUND_DIR, "found"), ...readDir(CLEAN_DIR, "clean")];
}

/** Names in `limits.txt`: one per line, `#` starts a comment. */
export function loadLimits() {
  return fs
    .readFileSync(LIMITS_FILE, "utf8")
    .split("\n")
    .map((l) => l.replace(/#.*/, "").trim())
    .filter(Boolean);
}
