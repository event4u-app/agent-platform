#!/usr/bin/env node
import * as fs from "node:fs";

import { main } from "./cli.js";

const code = main(process.argv.slice(2), {
  env: process.env,
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  stdin: () => fs.readFileSync(0, "utf8"),
});

if (typeof code === "number") process.exitCode = code;
else
  void code.then(
    (c) => {
      process.exitCode = c;
    },
    (e: unknown) => {
      process.stderr.write(`agent-space: ${(e as Error).message}\n`);
      process.exitCode = 1;
    },
  );
