#!/usr/bin/env node
import * as fs from "node:fs";

import { main } from "./cli.js";

process.exitCode = main(process.argv.slice(2), {
  env: process.env,
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  stdin: () => fs.readFileSync(0, "utf8"),
});
