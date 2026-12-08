// The pure parts of two spike scripts (road-to-one-bar-for-launch-copy-drop-and-shot 0.11 and 0.14):
// measure-ocr.mjs refuses run counts it cannot use, and probe-cmd-space.mjs calls only plain
// Command+Space "Command+Space". Imported without running them (each runs only as the main module).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../scripts");
const load = (name: string) => import(pathToFileURL(path.join(SCRIPTS, name)).href);

test("measure-ocr: run counts are positive whole numbers; anything else is refused, never a crash later", async () => {
  const { parseOptions } = await load("measure-ocr.mjs");
  assert.deepEqual(parseOptions([]), { warm: 10, cold: 3, interp: true });
  assert.deepEqual(parseOptions(["--warm", "5", "--cold", "1", "--no-interp"]), { warm: 5, cold: 1, interp: false });
  for (const bad of [["--warm", "0"], ["--cold", "-1"], ["--warm", "1.5"], ["--cold", "abc"], ["--warm"], ["--cold", "--no-interp"], ["--warm", "1e3"]])
    assert.throws(() => parseOptions(bad), /positive whole number/, bad.join(" "));
});

const SHIFT = 131072;
const CONTROL = 262144;
const COMMAND = 1048576;
const FN = 8388608;
const space = (mods: number, enabled = true) => ({ enabled, value: { parameters: [32, 49, mods], type: "standard" } });

test("probe-cmd-space: only Command alone on Space holds Command+Space; other Space combinations are listed apart", async () => {
  const { commandSpaceHolders, otherSpaceBindings } = await load("probe-cmd-space.mjs");
  const table = {
    "64": space(COMMAND),
    "65": space(COMMAND | SHIFT),
    "60": space(CONTROL),
    "61": space(COMMAND | FN),
    "62": space(COMMAND, false),
    "79": { enabled: true, value: { parameters: [65535, 123, COMMAND], type: "standard" } },
  };
  assert.deepEqual(commandSpaceHolders(table), ["61", "64"]);
  assert.deepEqual(otherSpaceBindings(table), [
    { id: "60", modifiers: "Control" },
    { id: "65", modifiers: "Shift+Command" },
  ]);
});
