import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  VIA_BRIDGE_VAR,
  activeCliRecord,
  isSourceCheckoutCli,
  machineRepairFs,
  repairActiveCli,
  repairFromBridge,
  type RepairDeps,
} from "../src/active-cli-repair.js";
import { SELF, SWITCH } from "../src/other-product.js";

// Every case builds its own machine under the temp folder: a state root, an installed Agent Switch
// and an installed Agent Nexus, each in a node_modules of its own. Nothing under the real home.
function machine() {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "anx-acli-")));
  const root = path.join(base, "state");
  fs.mkdirSync(root, { recursive: true });
  const pkg = (dir: string, name: string) => {
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name }));
    fs.writeFileSync(path.join(dir, "dist", "index.js"), "");
    return path.join(dir, "dist", "index.js");
  };
  const nm = path.join(base, "lib", "node_modules", "@event4u");
  const switchCli = pkg(path.join(nm, "agent-switch"), SWITCH.npm);
  const nexusCli = pkg(path.join(nm, "agent-nexus"), SELF.npm);
  const record = path.join(root, "active-cli");
  const journal: string[] = [];
  const deps = (over: Partial<RepairDeps> = {}): RepairDeps => ({
    root,
    selfCli: nexusCli,
    enabled: () => true,
    journal: (action) => void journal.push(action),
    fs: machineRepairFs(),
    ...over,
  });
  const done = () => fs.rmSync(base, { recursive: true, force: true });
  return { base, root, switchCli, nexusCli, record, journal, deps, pkg, done };
}

test("the marker is the one Agent Switch's bridge sets", () => {
  assert.equal(VIA_BRIDGE_VAR, "AGENT_NEXUS_VIA_BRIDGE");
});

test("a record naming an installed Agent Switch CLI is rewritten to Nexus's own, once, and journalled", () => {
  const m = machine();
  try {
    fs.writeFileSync(m.record, `${m.switchCli}\n`);
    assert.equal(repairActiveCli(m.deps()), "rewrote");
    assert.equal(fs.readFileSync(m.record, "utf8"), `${m.nexusCli}\n`);
    if (process.platform !== "win32") assert.equal(fs.statSync(m.record).mode & 0o777, 0o600);
    assert.equal(m.journal.length, 1);
    assert.deepEqual(fs.readdirSync(m.root), ["active-cli"], "no temp file is left behind");
    assert.equal(repairActiveCli(m.deps()), "not-switch", "the second run finds Nexus's own record");
    assert.equal(m.journal.length, 1);
  } finally {
    m.done();
  }
});

test("a record naming Nexus, a file outside any Switch package, or a missing file is left alone", () => {
  const m = machine();
  try {
    fs.writeFileSync(m.record, `${m.nexusCli}\n`);
    assert.equal(repairActiveCli(m.deps()), "not-switch");
    assert.equal(fs.readFileSync(m.record, "utf8"), `${m.nexusCli}\n`);

    const loose = path.join(m.base, "somewhere", "index.js");
    fs.mkdirSync(path.dirname(loose), { recursive: true });
    fs.writeFileSync(loose, "");
    fs.writeFileSync(m.record, `${loose}\n`);
    assert.equal(repairActiveCli(m.deps()), "not-switch");
    assert.equal(fs.readFileSync(m.record, "utf8"), `${loose}\n`);

    // A Switch checkout (no node_modules segment) is a developer's choice, never an installed package.
    const checkout = m.pkg(path.join(m.base, "src", "agent-switch"), SWITCH.npm);
    fs.writeFileSync(m.record, `${checkout}\n`);
    assert.equal(repairActiveCli(m.deps()), "not-switch");

    const gone = path.join(m.base, "lib", "node_modules", "@event4u", "agent-switch", "dist", "gone.js");
    fs.writeFileSync(m.record, `${gone}\n`);
    assert.equal(repairActiveCli(m.deps()), "not-switch");
    assert.equal(fs.readFileSync(m.record, "utf8"), `${gone}\n`);

    fs.rmSync(m.record);
    assert.equal(repairActiveCli(m.deps()), "absent");
    assert.equal(fs.existsSync(m.record), false, "no record is created");
    assert.equal(m.journal.length, 0);
  } finally {
    m.done();
  }
});

test("a Nexus that runs from a source checkout never claims the record", () => {
  const m = machine();
  try {
    const dev = m.pkg(path.join(m.base, "projects", "agent-nexus"), SELF.npm);
    assert.equal(isSourceCheckoutCli(dev), true);
    assert.equal(isSourceCheckoutCli(m.nexusCli), false);
    fs.writeFileSync(m.record, `${m.switchCli}\n`);
    assert.equal(repairActiveCli(m.deps({ selfCli: dev })), "source-checkout");
    assert.equal(fs.readFileSync(m.record, "utf8"), `${m.switchCli}\n`);
  } finally {
    m.done();
  }
});

test("the setting off writes nothing", () => {
  const m = machine();
  try {
    fs.writeFileSync(m.record, `${m.switchCli}\n`);
    assert.equal(repairActiveCli(m.deps({ enabled: () => false })), "off");
    assert.equal(fs.readFileSync(m.record, "utf8"), `${m.switchCli}\n`);
  } finally {
    m.done();
  }
});

test("a record that changes before the rename is kept, and the temp file goes", () => {
  const m = machine();
  try {
    fs.writeFileSync(m.record, `${m.switchCli}\n`);
    const real = machineRepairFs();
    const racing = {
      ...real,
      // Another writer (`agent-switch activate`) lands between the temp write and the rename.
      writeFile: (p: string, data: string) => {
        real.writeFile(p, data);
        fs.writeFileSync(m.record, "/elsewhere/index.js\n");
      },
    };
    assert.equal(repairActiveCli(m.deps({ fs: racing })), "changed");
    assert.equal(fs.readFileSync(m.record, "utf8"), "/elsewhere/index.js\n");
    assert.deepEqual(fs.readdirSync(m.root), ["active-cli"]);
    assert.equal(m.journal.length, 0);
  } finally {
    m.done();
  }
});

test("without the bridge marker nothing is read, not even the setting", () => {
  let built = 0;
  assert.equal(repairFromBridge({}, () => (built++, ({} as RepairDeps))), null);
  assert.equal(repairFromBridge({ AGENT_NEXUS_VIA_BRIDGE: "other" }, () => (built++, ({} as RepairDeps))), null);
  assert.equal(built, 0);
});

test("through the bridge it repairs, and any failure is swallowed", () => {
  const m = machine();
  try {
    fs.writeFileSync(m.record, `${m.switchCli}\n`);
    assert.equal(repairFromBridge({ AGENT_NEXUS_VIA_BRIDGE: "agent-switch" }, () => m.deps()), "rewrote");
    assert.equal(repairFromBridge({ AGENT_NEXUS_VIA_BRIDGE: "agent-switch" }, () => { throw new Error("boom"); }), "failed");
    const broken = { ...machineRepairFs(), rename: () => { throw new Error("EPERM"); } };
    fs.writeFileSync(m.record, `${m.switchCli}\n`);
    assert.equal(repairFromBridge({ AGENT_NEXUS_VIA_BRIDGE: "agent-switch" }, () => m.deps({ fs: broken })), "failed");
    assert.equal(fs.readFileSync(m.record, "utf8"), `${m.switchCli}\n`);
    assert.deepEqual(fs.readdirSync(m.root), ["active-cli"], "a failed rename leaves no temp file");
  } finally {
    m.done();
  }
});

test("activeCliRecord names the record and whether it is an installed Agent Switch CLI (CRLF-safe)", () => {
  const m = machine();
  try {
    assert.deepEqual(activeCliRecord(m.root), { cli: null, switchCli: false });
    fs.writeFileSync(m.record, `${m.switchCli}\r\n`);
    assert.deepEqual(activeCliRecord(m.root), { cli: m.switchCli, switchCli: true });
    fs.writeFileSync(m.record, `${m.nexusCli}\n`);
    assert.deepEqual(activeCliRecord(m.root), { cli: m.nexusCli, switchCli: false });
  } finally {
    m.done();
  }
});
