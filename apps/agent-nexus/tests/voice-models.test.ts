import { strict as assert } from "node:assert";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { CATALOGUE, ModelError, deleteAll, deleteModel, fetchModel, listModels, type ModelEntry, type ModelFetch } from "../src/voice/models.js";

const tmpRoot = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "nx-voice-models-"));
const modelsDir = (root: string): string => path.join(root, "voice", "models");
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

function entryFor(bytes: Uint8Array, over: Partial<ModelEntry> = {}): ModelEntry {
  return { id: "tiny-model.onnx", url: "https://models.example.test/tiny-model.onnx", sha256: sha(bytes), bytes: bytes.length, ...over };
}

/** A body that hands out `bytes` in chunks of `chunk`, and throws after `failAfter` bytes when set. */
function body(bytes: Uint8Array, chunk = 7, failAfter?: number): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (failAfter !== undefined && at >= failAfter) {
        c.error(new Error("connection reset"));
        return;
      }
      if (at >= bytes.length) {
        c.close();
        return;
      }
      c.enqueue(bytes.slice(at, at + chunk));
      at += chunk;
    },
  });
}

interface Call { url: string; redirect: unknown }
function fakeFetch(responses: Array<() => Response>): { fetch: ModelFetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: ModelFetch = async (url, init) => {
    calls.push({ url, redirect: init?.redirect });
    const next = responses.shift();
    if (!next) throw new Error(`unexpected fetch ${url}`);
    return next();
  };
  return { fetch, calls };
}

/** A body that hands out one chunk per credit, so a test decides how far each download has got. */
function gated(bytes: Uint8Array, chunk: number): { stream: ReadableStream<Uint8Array>; give(n: number): void } {
  let at = 0;
  let credits = 0;
  let wake: Array<() => void> = [];
  const stream = new ReadableStream<Uint8Array>({
    async pull(c) {
      while (credits === 0) await new Promise<void>((r) => wake.push(r));
      credits--;
      if (at >= bytes.length) return c.close();
      c.enqueue(bytes.slice(at, at + chunk));
      at += chunk;
    },
  });
  return {
    stream,
    give(n) {
      credits += n;
      const w = wake;
      wake = [];
      for (const f of w) f();
    },
  };
}

async function until(cond: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("condition not reached");
    await new Promise((r) => setTimeout(r, 2));
  }
}

const leftovers = (root: string): string[] => (fs.existsSync(modelsDir(root)) ? fs.readdirSync(modelsDir(root)) : []);

describe("voice models: catalogue", () => {
  it("ships empty until benchmark 0.5 names the engine and model", () => {
    assert.deepEqual([...CATALOGUE], []);
  });
});

describe("voice models: fetchModel", () => {
  it("stores exactly the verified bytes and lists them as verified", async () => {
    const root = tmpRoot();
    const bytes = randomBytes(1000);
    const entry = entryFor(bytes);
    const { fetch, calls } = fakeFetch([() => new Response(body(bytes), { status: 200 })]);
    const file = await fetchModel(entry, { root, fetch });
    assert.equal(file, path.join(fs.realpathSync.native(root), "voice", "models", entry.id));
    assert.deepEqual(fs.readFileSync(file), bytes);
    assert.deepEqual(leftovers(root), [entry.id]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].redirect, "manual");
    assert.deepEqual(await listModels(root, [entry]), [{ id: entry.id, bytes: 1000, verified: true }]);
  });

  it("voice/ swapped for a link before the partial is opened: no byte and no file lands behind it", async () => {
    const root = fs.realpathSync.native(tmpRoot());
    const elsewhere = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-voice-models-elsewhere-")));
    fs.mkdirSync(path.join(elsewhere, "models"));
    const bytes = randomBytes(200);
    const entry = entryFor(bytes);
    const { fetch } = fakeFetch([() => new Response(body(bytes), { status: 200 })]);
    const realOpen = fs.promises.open;
    let swapped = false;
    fs.promises.open = (async (p: fs.PathLike, ...rest: unknown[]) => {
      if (!swapped && String(p).endsWith(".partial")) {
        swapped = true;
        fs.renameSync(path.join(root, "voice"), path.join(root, "voice.moved"));
        fs.symlinkSync(elsewhere, path.join(root, "voice"), "junction");
      }
      return (realOpen as (...a: unknown[]) => Promise<fs.promises.FileHandle>)(p, ...rest);
    }) as typeof fs.promises.open;
    try {
      await assert.rejects(fetchModel(entry, { root, fetch }), (e: unknown) => e instanceof ModelError && e.code === "path");
    } finally {
      fs.promises.open = realOpen;
    }
    assert.ok(swapped);
    assert.deepEqual(fs.readdirSync(path.join(elsewhere, "models")), [], "no partial left behind the link");
  });

  it("voice/ swapped for a link right before the publishing rename: refused, not reported as stored", async () => {
    const root = fs.realpathSync.native(tmpRoot());
    const bytes = randomBytes(200);
    const entry = entryFor(bytes);
    const { fetch } = fakeFetch([() => new Response(body(bytes), { status: 200 })]);
    const realRename = fs.promises.rename;
    let swapped = false;
    fs.promises.rename = (async (from: fs.PathLike, to: fs.PathLike) => {
      if (!swapped && String(from).endsWith(".partial")) {
        swapped = true;
        // The link points back at the moved folder, so the rename by path succeeds through it.
        fs.renameSync(path.join(root, "voice"), path.join(root, "voice.moved"));
        fs.symlinkSync(path.join(root, "voice.moved"), path.join(root, "voice"), "junction");
      }
      return realRename(from, to);
    }) as typeof fs.promises.rename;
    try {
      await assert.rejects(fetchModel(entry, { root, fetch }), (e: unknown) => e instanceof ModelError && e.code === "path");
    } finally {
      fs.promises.rename = realRename;
    }
    assert.ok(swapped);
    assert.deepEqual(fs.readdirSync(path.join(root, "voice.moved", "models")), [], "the published file was taken back");
  });

  it("a wrong checksum leaves no file and no partial", async () => {
    const root = tmpRoot();
    const bytes = randomBytes(300);
    const entry = entryFor(bytes, { sha256: sha(randomBytes(300)) });
    const { fetch } = fakeFetch([() => new Response(body(bytes), { status: 200 })]);
    await assert.rejects(fetchModel(entry, { root, fetch }), (e: unknown) => e instanceof ModelError && e.code === "checksum");
    assert.deepEqual(leftovers(root), []);
  });

  it("aborts a body larger than the catalogue size and leaves no partial", async () => {
    const root = tmpRoot();
    const bytes = randomBytes(500);
    const entry = entryFor(bytes.slice(0, 100));
    let pulled = 0;
    const counting = new ReadableStream<Uint8Array>({
      pull(c) {
        if (pulled >= bytes.length) return c.close();
        c.enqueue(bytes.slice(pulled, pulled + 50));
        pulled += 50;
      },
    });
    const { fetch } = fakeFetch([() => new Response(counting, { status: 200 })]);
    await assert.rejects(fetchModel(entry, { root, fetch }), (e: unknown) => e instanceof ModelError && e.code === "oversize");
    assert.ok(pulled < bytes.length, "stopped reading once the size was exceeded");
    assert.deepEqual(leftovers(root), []);
  });

  it("refuses a declared length above the catalogue size before reading", async () => {
    const root = tmpRoot();
    const bytes = randomBytes(64);
    const entry = entryFor(bytes);
    const { fetch } = fakeFetch([() => new Response(body(bytes), { status: 200, headers: { "content-length": "999999" } })]);
    await assert.rejects(fetchModel(entry, { root, fetch }), (e: unknown) => e instanceof ModelError && e.code === "oversize");
    assert.deepEqual(leftovers(root), []);
  });

  it("a body shorter than the catalogue size is no model", async () => {
    const root = tmpRoot();
    const bytes = randomBytes(64);
    const entry = entryFor(bytes, { bytes: 65 });
    const { fetch } = fakeFetch([() => new Response(body(bytes), { status: 200 })]);
    await assert.rejects(fetchModel(entry, { root, fetch }), (e: unknown) => e instanceof ModelError && e.code === "short");
    assert.deepEqual(leftovers(root), []);
  });

  it("a stream that throws mid-way leaves no partial", async () => {
    const root = tmpRoot();
    const bytes = randomBytes(400);
    const entry = entryFor(bytes);
    const { fetch } = fakeFetch([() => new Response(body(bytes, 10, 200), { status: 200 })]);
    await assert.rejects(fetchModel(entry, { root, fetch }), /connection reset/);
    assert.deepEqual(leftovers(root), []);
  });

  it("a fetch that throws leaves no partial", async () => {
    const root = tmpRoot();
    const entry = entryFor(randomBytes(10));
    const fetch: ModelFetch = async () => {
      throw new Error("offline");
    };
    await assert.rejects(fetchModel(entry, { root, fetch }), /offline/);
    assert.deepEqual(leftovers(root), []);
  });

  it("an HTTP error leaves no partial", async () => {
    const root = tmpRoot();
    const entry = entryFor(randomBytes(10));
    const { fetch } = fakeFetch([() => new Response("nope", { status: 404 })]);
    await assert.rejects(fetchModel(entry, { root, fetch }), (e: unknown) => e instanceof ModelError && e.code === "http");
    assert.deepEqual(leftovers(root), []);
  });

  it("replaces a stale partial from a crashed download and still verifies", async () => {
    const root = tmpRoot();
    const bytes = randomBytes(80);
    const entry = entryFor(bytes);
    fs.mkdirSync(modelsDir(root), { recursive: true });
    const crashed = [`${entry.id}.partial`, `${entry.id}.4242.00ff00ff00ff00ff.partial`];
    const hourAgo = new Date(Date.now() - 61 * 60_000);
    for (const name of crashed) {
      fs.writeFileSync(path.join(modelsDir(root), name), "half");
      fs.utimesSync(path.join(modelsDir(root), name), hourAgo, hourAgo);
    }
    const { fetch } = fakeFetch([() => new Response(body(bytes), { status: 200 })]);
    await fetchModel(entry, { root, fetch });
    assert.deepEqual(leftovers(root), [entry.id]);
    assert.deepEqual(await listModels(root, [entry]), [{ id: entry.id, bytes: 80, verified: true }]);
  });

  it("leaves a partial younger than an hour alone: it may be another download still running", async () => {
    const root = tmpRoot();
    const bytes = randomBytes(80);
    const entry = entryFor(bytes);
    fs.mkdirSync(modelsDir(root), { recursive: true });
    const running = `${entry.id}.4242.00ff00ff00ff00ff.partial`;
    fs.writeFileSync(path.join(modelsDir(root), running), "half");
    const { fetch } = fakeFetch([() => new Response(body(bytes), { status: 200 })]);
    await fetchModel(entry, { root, fetch });
    assert.deepEqual(leftovers(root).sort(), [entry.id, running].sort());
  });

  it("two interleaved downloads of one id never publish an unverified file", async () => {
    const root = tmpRoot();
    const bytes = randomBytes(100);
    const entry = entryFor(bytes);
    const a = gated(bytes, 10);
    const b = gated(bytes, 10);
    const partialSizes = (): number[] => leftovers(root).filter((n) => n.endsWith(".partial")).map((n) => fs.statSync(path.join(modelsDir(root), n)).size).sort((x, y) => x - y);

    const first = fetchModel(entry, { root, fetch: fakeFetch([() => new Response(a.stream, { status: 200 })]).fetch });
    a.give(2);
    await until(() => partialSizes().includes(20));
    const second = fetchModel(entry, { root, fetch: fakeFetch([() => new Response(b.stream, { status: 200 })]).fetch });
    b.give(3);
    await until(() => partialSizes().includes(30));

    a.give(100);
    await first;
    const final = path.join(modelsDir(root), entry.id);
    assert.deepEqual(fs.readFileSync(final), bytes, "the first download publishes its own verified bytes, never the other's partial");
    b.give(100);
    await second;
    assert.deepEqual(fs.readFileSync(final), bytes);
    assert.deepEqual(leftovers(root), [entry.id], "each call cleans only its own partial, and both are gone");
    assert.deepEqual(await listModels(root, [entry]), [{ id: entry.id, bytes: 100, verified: true }]);
  });

  it("a second download of the same id serving wrong bytes neither corrupts nor removes the first's file", async () => {
    const root = tmpRoot();
    const bytes = randomBytes(100);
    const wrong = randomBytes(100);
    const entry = entryFor(bytes);
    const a = gated(bytes, 10);
    const b = gated(wrong, 10);
    const partialSizes = (): number[] => leftovers(root).filter((n) => n.endsWith(".partial")).map((n) => fs.statSync(path.join(modelsDir(root), n)).size);

    const first = fetchModel(entry, { root, fetch: fakeFetch([() => new Response(a.stream, { status: 200 })]).fetch });
    a.give(2);
    await until(() => partialSizes().includes(20));
    const second = fetchModel(entry, { root, fetch: fakeFetch([() => new Response(b.stream, { status: 200 })]).fetch });
    b.give(3);
    await until(() => partialSizes().includes(30));

    a.give(100);
    const final = await first;
    assert.equal(sha(fs.readFileSync(final)), entry.sha256, "the published file is the first download's verified bytes");
    b.give(100);
    await assert.rejects(second, (e: unknown) => e instanceof ModelError && e.code === "checksum");
    assert.equal(sha(fs.readFileSync(final)), entry.sha256, "the failed second download leaves the published file untouched");
    assert.deepEqual(leftovers(root), [entry.id]);
  });

  it("does not download a file that is already present and verified", async () => {
    const root = tmpRoot();
    const bytes = randomBytes(120);
    const entry = entryFor(bytes);
    fs.mkdirSync(modelsDir(root), { recursive: true });
    fs.writeFileSync(path.join(modelsDir(root), entry.id), bytes);
    const { fetch, calls } = fakeFetch([]);
    await fetchModel(entry, { root, fetch });
    assert.equal(calls.length, 0);
  });

  it("downloads again over a present file with the wrong checksum", async () => {
    const root = tmpRoot();
    const bytes = randomBytes(120);
    const entry = entryFor(bytes);
    fs.mkdirSync(modelsDir(root), { recursive: true });
    fs.writeFileSync(path.join(modelsDir(root), entry.id), randomBytes(120));
    const { fetch, calls } = fakeFetch([() => new Response(body(bytes), { status: 200 })]);
    await fetchModel(entry, { root, fetch });
    assert.equal(calls.length, 1);
    assert.deepEqual(fs.readFileSync(path.join(modelsDir(root), entry.id)), bytes);
  });

  it("follows an https redirect and re-checks it", async () => {
    const root = tmpRoot();
    const bytes = randomBytes(40);
    const entry = entryFor(bytes);
    const { fetch, calls } = fakeFetch([
      () => new Response(null, { status: 302, headers: { location: "https://cdn.example.test/blob/1" } }),
      () => new Response(body(bytes), { status: 200 }),
    ]);
    await fetchModel(entry, { root, fetch });
    assert.deepEqual(calls.map((c) => c.url), [entry.url, "https://cdn.example.test/blob/1"]);
    assert.ok(calls.every((c) => c.redirect === "manual"));
  });

  for (const location of ["http://cdn.example.test/blob", "https://user:pw@cdn.example.test/blob", "file:///etc/passwd"]) {
    it(`refuses a redirect to ${location}`, async () => {
      const root = tmpRoot();
      const entry = entryFor(randomBytes(10));
      const { fetch, calls } = fakeFetch([() => new Response(null, { status: 301, headers: { location } })]);
      await assert.rejects(fetchModel(entry, { root, fetch }), (e: unknown) => e instanceof ModelError && e.code === "bad_url");
      assert.equal(calls.length, 1);
      assert.deepEqual(leftovers(root), []);
    });
  }

  it("stops after too many redirects", async () => {
    const root = tmpRoot();
    const entry = entryFor(randomBytes(10));
    const hops = Array.from({ length: 20 }, (_, i) => () => new Response(null, { status: 302, headers: { location: `https://x.example.test/${i}` } }));
    const { fetch, calls } = fakeFetch(hops);
    await assert.rejects(fetchModel(entry, { root, fetch }), (e: unknown) => e instanceof ModelError && e.code === "redirect");
    assert.ok(calls.length <= 6);
  });

  const bad: Array<[string, Partial<ModelEntry>]> = [
    ["an id with ../", { id: "../escape" }],
    ["an id with a slash", { id: "a/b" }],
    ["an id with a backslash", { id: "a\\b" }],
    ["an id starting with a dot", { id: ".hidden" }],
    ["an id ending in .partial", { id: "model.partial" }],
    ["an uppercase id", { id: "Model" }],
    ["an http url", { url: "http://models.example.test/m" }],
    ["a url with credentials", { url: "https://u:p@models.example.test/m" }],
    ["a malformed checksum", { sha256: "abc" }],
    ["a zero size", { bytes: 0 }],
    ["a fractional size", { bytes: 1.5 }],
  ];
  for (const [what, over] of bad) {
    it(`refuses ${what} without fetching`, async () => {
      const root = tmpRoot();
      const { fetch, calls } = fakeFetch([]);
      await assert.rejects(fetchModel(entryFor(randomBytes(4), over), { root, fetch }), ModelError);
      assert.equal(calls.length, 0);
      assert.ok(!fs.existsSync(path.join(root, "escape")));
    });
  }

  it("refuses a models directory that is a symlink out of the root", { skip: process.platform === "win32" }, async () => {
    const root = tmpRoot();
    const outside = tmpRoot();
    fs.mkdirSync(path.join(root, "voice"));
    fs.symlinkSync(outside, modelsDir(root));
    const bytes = randomBytes(10);
    const { fetch, calls } = fakeFetch([() => new Response(body(bytes), { status: 200 })]);
    await assert.rejects(fetchModel(entryFor(bytes), { root, fetch }), (e: unknown) => e instanceof ModelError && e.code === "path");
    assert.equal(calls.length, 0);
    assert.deepEqual(fs.readdirSync(outside), []);
  });
});

describe("voice models: list and delete", () => {
  function seed(root: string): ModelEntry[] {
    fs.mkdirSync(modelsDir(root), { recursive: true });
    const a = randomBytes(30);
    const b = randomBytes(40);
    fs.writeFileSync(path.join(modelsDir(root), "a.bin"), a);
    fs.writeFileSync(path.join(modelsDir(root), "b.bin"), randomBytes(40));
    fs.writeFileSync(path.join(modelsDir(root), "c.bin.partial"), "x");
    return [entryFor(a, { id: "a.bin" }), entryFor(b, { id: "b.bin" })];
  }

  it("lists stored models with size and checksum state, never a partial", async () => {
    const root = tmpRoot();
    const entries = seed(root);
    assert.deepEqual(await listModels(root, entries), [
      { id: "a.bin", bytes: 30, verified: true },
      { id: "b.bin", bytes: 40, verified: false },
    ]);
  });

  it("lists nothing when no model was ever fetched", async () => {
    assert.deepEqual(await listModels(tmpRoot(), []), []);
  });

  it("deleteModel removes one model and its partial", async () => {
    const root = tmpRoot();
    const entries = seed(root);
    fs.writeFileSync(path.join(modelsDir(root), "a.bin.partial"), "x");
    fs.writeFileSync(path.join(modelsDir(root), "a.bin.77.0123456789abcdef.partial"), "x");
    assert.equal(await deleteModel(root, "a.bin"), true);
    assert.deepEqual(leftovers(root).sort(), ["b.bin", "c.bin.partial"]);
    assert.equal(await deleteModel(root, "a.bin"), false);
    assert.equal((await listModels(root, entries)).length, 1);
  });

  it("deleteModel refuses an id with ../", async () => {
    const root = tmpRoot();
    seed(root);
    fs.writeFileSync(path.join(root, "voice", "keep"), "x");
    await assert.rejects(deleteModel(root, "../keep"), ModelError);
    assert.ok(fs.existsSync(path.join(root, "voice", "keep")));
  });

  it("deleteModel removes a symlink, never what it points at", { skip: process.platform === "win32" }, async () => {
    const root = tmpRoot();
    const outside = tmpRoot();
    fs.writeFileSync(path.join(outside, "precious"), "x");
    fs.mkdirSync(modelsDir(root), { recursive: true });
    fs.symlinkSync(path.join(outside, "precious"), path.join(modelsDir(root), "link.bin"));
    assert.equal(await deleteModel(root, "link.bin"), true);
    assert.ok(fs.existsSync(path.join(outside, "precious")));
    assert.deepEqual(await listModels(root, []), []);
  });

  it("deleteAll removes the models directory and nothing beside it", async () => {
    const root = tmpRoot();
    seed(root);
    fs.writeFileSync(path.join(root, "voice", "owner.json"), "{}");
    await deleteAll(root);
    assert.ok(!fs.existsSync(modelsDir(root)));
    assert.ok(fs.existsSync(path.join(root, "voice", "owner.json")));
    await deleteAll(root);
  });

  it("deleteAll refuses a models directory that is a symlink out of the root", { skip: process.platform === "win32" }, async () => {
    const root = tmpRoot();
    const outside = tmpRoot();
    fs.writeFileSync(path.join(outside, "precious"), "x");
    fs.mkdirSync(path.join(root, "voice"));
    fs.symlinkSync(outside, modelsDir(root));
    await assert.rejects(deleteAll(root), (e: unknown) => e instanceof ModelError && e.code === "path");
    assert.ok(fs.existsSync(path.join(outside, "precious")));
  });
});

describe("voice models: nothing ships in npm or Agent Switch", () => {
  const app = fileURLToPath(new URL("../../", import.meta.url));
  const switchApp = path.join(app, "..", "agent-switch");

  it("the npm package lists no model file", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8")) as { files?: string[] };
    assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0, "an explicit files list");
    for (const f of pkg.files) assert.doesNotMatch(f, /voice|model|\.onnx$|\.bin$|\.gguf$/i);
  });

  it("Agent Switch has no dependency on the voice code", () => {
    const hits: string[] = [];
    const walk = (dir: string): void => {
      if (!fs.existsSync(dir)) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (["node_modules", "target", "dist", "dist-test"].includes(e.name) || e.name.startsWith(".")) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx|js|mjs|cjs|rs|json)$/.test(e.name) && fs.readFileSync(p, "utf8").includes("voice/models")) hits.push(p);
      }
    };
    for (const sub of ["src", "gui/src", "gui/src-tauri/src", "package.json", "gui/package.json"]) {
      const p = path.join(switchApp, sub);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        if (fs.readFileSync(p, "utf8").includes("voice/models")) hits.push(p);
      } else walk(p);
    }
    assert.ok(fs.existsSync(path.join(switchApp, "package.json")), "Agent Switch found beside Agent Nexus");
    assert.deepEqual(hits, []);
  });
});

describe("voice models: writing and the folder's identity", () => {
  it("writes every byte when the file system takes fewer bytes per write than it was given", async () => {
    const root = tmpRoot();
    const bytes = randomBytes(5000);
    const probe = await fs.promises.open(path.join(root, "probe"), "w");
    const proto = Object.getPrototypeOf(probe) as { write: (...a: unknown[]) => Promise<{ bytesWritten: number; buffer: unknown }> };
    await probe.close();
    const real = proto.write;
    // A file system that takes at most 3 bytes per call, as a short write may.
    proto.write = function (this: unknown, buf: unknown, ...rest: unknown[]) {
      if (buf instanceof Uint8Array) {
        const off = typeof rest[0] === "number" ? rest[0] : 0;
        const len = typeof rest[1] === "number" ? rest[1] : buf.byteLength - off;
        const pos = typeof rest[2] === "number" ? rest[2] : null;
        return real.call(this, buf, off, Math.min(3, len), pos);
      }
      return real.call(this, buf, ...rest);
    };
    try {
      const file = await fetchModel(entryFor(bytes), { root, fetch: fakeFetch([() => new Response(body(bytes, 1000), { status: 200 })]).fetch });
      assert.deepEqual(fs.readFileSync(file), bytes);
    } finally {
      proto.write = real;
    }
  });

  it("refuses to publish when the models folder was swapped during the download", { skip: process.platform === "win32" ? "renaming an open folder is refused on Windows" : false }, async () => {
    const root = tmpRoot();
    const bytes = randomBytes(64);
    const g = gated(bytes, 16);
    const running = fetchModel(entryFor(bytes), { root, fetch: fakeFetch([() => new Response(g.stream, { status: 200 })]).fetch });
    await until(() => leftovers(root).some((n) => n.endsWith(".partial")));
    const moved = path.join(root, "voice", "moved-away");
    fs.renameSync(modelsDir(root), moved);
    fs.mkdirSync(modelsDir(root));
    const partial = fs.readdirSync(moved).find((n) => n.endsWith(".partial"))!;
    // The new folder holds a file at the partial's name: a pathname rename would publish it.
    fs.writeFileSync(path.join(modelsDir(root), partial), "planted");
    g.give(100);
    await assert.rejects(running, (e: unknown) => e instanceof ModelError && e.code === "path");
    assert.deepEqual(fs.readdirSync(modelsDir(root)), [partial], "nothing published into the swapped-in folder");
    assert.equal(fs.readFileSync(path.join(modelsDir(root), partial), "utf8"), "planted", "and nothing removed from it");
  });
});

describe("voice models: ids that alias another file on Windows", () => {
  for (const id of ["tiny.", "tiny..", "a..b", "tiny.onnx."]) {
    it(`refuses ${JSON.stringify(id)}`, async () => {
      const root = tmpRoot();
      const { fetch, calls } = fakeFetch([]);
      await assert.rejects(fetchModel(entryFor(randomBytes(4), { id }), { root, fetch }), (e: unknown) => e instanceof ModelError && e.code === "bad_entry");
      await assert.rejects(deleteModel(root, id), (e: unknown) => e instanceof ModelError && e.code === "bad_entry");
      assert.equal(calls.length, 0);
    });
  }
  it("lists no stored file whose name ends in a dot or holds two dots", async () => {
    const root = tmpRoot();
    fs.mkdirSync(modelsDir(root), { recursive: true });
    fs.writeFileSync(path.join(modelsDir(root), "a..b"), "x");
    fs.writeFileSync(path.join(modelsDir(root), "fine.bin"), "x");
    assert.deepEqual((await listModels(root)).map((m) => m.id), ["fine.bin"]);
  });
});
