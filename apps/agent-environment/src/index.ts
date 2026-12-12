#!/usr/bin/env node
import { main } from "./cli.js";

main(process.argv.slice(2), {
  env: process.env,
  tty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
}).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`agent-environment: ${(e as Error).message}\n`);
    process.exitCode = 1;
  },
);
