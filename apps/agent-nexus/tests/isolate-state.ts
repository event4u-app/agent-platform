// Loaded before every test file (`node --import`): the state folder is a
// throw-away one, so a test run never writes into the user's own, whatever the
// shell that starts it has set.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-state-"));
process.env.AGENT_SWITCH_HOME = dir;
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
