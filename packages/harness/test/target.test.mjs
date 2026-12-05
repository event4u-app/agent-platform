// 1.5: the target resolver and the environment file (D9). One fixture per
// source and every cell of source x target class; an undeclared remote host is
// unknown; production markers win; an unconfirmed file declares nothing safe.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";

import { classify, validate } from "../src/index.ts";
import { DEFAULT_CONTEXT } from "./fixtures/corpus.mjs";

const environment = JSON.parse(fs.readFileSync(new URL("./fixtures/environments.json", import.meta.url), "utf8"));
const NO_FILE = Symbol("no environment file");
const target = (command, facts = {}, env = environment) =>
  classify({ tool: "Bash", input: { command } }, { ...DEFAULT_CONTEXT, environment: env === NO_FILE ? undefined : env, facts }).target;

// [source, expected class, command, facts]
const MATRIX = [
  ["flag", "development", "php artisan migrate --env=dev"],
  ["flag", "staging", "php artisan migrate --env staging"],
  ["flag", "production", "php artisan migrate --env=production"],
  ["flag", "production", "php artisan migrate --env=main-site"],
  ["flag", "unknown", "php artisan migrate --env=qa7"],
  ["env-prefix", "local", "APP_ENV=testing php artisan migrate"],
  ["env-prefix", "development", "APP_ENV=dev php artisan migrate"],
  ["env-prefix", "staging", "RAILS_ENV=staging rails db:migrate"],
  ["env-prefix", "production", "APP_ENV=production php artisan migrate"],
  ["env-prefix", "unknown", "RAILS_ENV=qa7 rails db:migrate"],
  ["env-prefix", "production", "DATABASE_URL=postgres://u:p@db.acme.example/app npx prisma migrate deploy"],
  ["env-file", "local", "php artisan migrate", { envFile: "APP_ENV=local\nDB_HOST=127.0.0.1\n" }],
  ["env-file", "development", "php artisan migrate", { envFile: "APP_ENV=dev\n" }],
  ["env-file", "staging", "php artisan migrate", { envFile: "APP_ENV=staging\nDB_HOST=staging.acme.test\n" }],
  ["env-file", "production", "php artisan migrate", { envFile: "APP_ENV=production\n" }],
  ["env-file", "unknown", "php artisan migrate", { envFile: "APP_ENV=local\nDB_HOST=10.9.9.9\n" }],
  ["env-file", "staging", "docker run --env-file .env.staging app"],
  ["cluster-context", "development", "kubectl apply -f k.yaml", { clusterContext: "kind-dev" }],
  ["cluster-context", "staging", "kubectl --context gke_acme_staging apply -f k.yaml"],
  ["cluster-context", "production", "kubectl apply -f k.yaml", { clusterContext: "gke_acme_eu1" }],
  ["cluster-context", "production", "kubectl --context gke_other_prod_1 delete pod x"],
  ["cluster-context", "unknown", "kubectl apply -f k.yaml", { clusterContext: "minikube-7" }],
  ["cloud-profile", "development", "aws s3 cp a s3://b/a --profile acme-dev"],
  ["cloud-profile", "staging", "AWS_PROFILE=acme-staging aws s3 cp a s3://b/a"],
  ["cloud-profile", "production", "aws s3 cp a s3://b/a", { cloudProfile: "acme" }],
  ["cloud-profile", "unknown", "aws s3 cp a s3://b/a", { cloudProfile: "default" }],
  ["workspace", "development", "terraform apply", { workspace: "dev" }],
  ["workspace", "staging", "TF_WORKSPACE=staging terraform apply"],
  ["workspace", "production", "terraform apply", { workspace: "default" }],
  ["workspace", "unknown", "terraform apply", { workspace: "sandbox-7" }],
  ["script-hop", "local", "npm run build", { packageScripts: { build: "vite build" } }],
  ["script-hop", "development", "npm run db", { packageScripts: { db: "psql -h db.dev.acme.test -c 'select 1'" } }],
  ["script-hop", "staging", "./scripts/seed.sh", { files: { "scripts/seed.sh": "#!/bin/sh\nRAILS_ENV=staging rails db:seed\n" } }],
  ["script-hop", "production", "pnpm migrate", { packageScripts: { migrate: "APP_ENV=production php artisan migrate" } }],
  ["script-hop", "unknown", "npm run ship", { packageScripts: { ship: "npm run inner", inner: "psql -h db.dev.acme.test -c 'drop table x'" } }],
  ["host", "local", "psql -h localhost -c 'drop table x'"],
  ["host", "development", "psql -h db.dev.acme.test -c 'drop table x'"],
  ["host", "development", "curl -X POST https://api.dev.acme.test/reset"],
  ["host", "staging", "ssh deploy@staging.acme.test uptime"],
  ["host", "production", "psql -h db.acme.example -c 'drop table x'"],
  ["host", "unknown", "psql -h db.elsewhere.example -c 'drop table x'"],
  ["host", "unknown", "ssh deploy@203.0.113.7 uptime"],
];

for (const [source, cls, command, facts] of MATRIX) {
  test(`${source} -> ${cls}: ${command}`, () => {
    const t = target(command, facts);
    assert.equal(t.class, cls, JSON.stringify(t));
    if (cls !== "local" || source === "host" || source === "env-prefix") assert.equal(t.source, source, JSON.stringify(t));
  });
}

test("every source meets every remote target class in the matrix", () => {
  for (const source of ["flag", "env-prefix", "env-file", "cluster-context", "cloud-profile", "workspace", "script-hop", "host"]) {
    for (const cls of ["development", "staging", "production", "unknown"]) {
      assert.ok(MATRIX.some(([s, c]) => s === source && c === cls), `no cell ${source} x ${cls}`);
    }
  }
});

test("no signal: a local command is local, a remote one unknown", () => {
  assert.deepEqual(target("rm -rf build"), { class: "local", source: "none" });
  assert.equal(target("kubectl apply -f k.yaml").class, "unknown");
  assert.equal(target("terraform apply").class, "unknown");
  assert.equal(target("aws s3 cp a s3://b/a").class, "unknown");
});

test("without an environment file every remote target is unknown, production markers still production", () => {
  assert.equal(target("psql -h db.dev.acme.test -c 'drop table x'", {}, NO_FILE).class, "unknown");
  assert.equal(target("APP_ENV=production php artisan migrate", {}, NO_FILE).class, "production");
  assert.equal(target("psql -h db.prod.acme.test -c 'select 1'", {}, NO_FILE).class, "production");
});

test("an unconfirmed file declares no development or staging, only production", () => {
  const { confirmed, ...unconfirmed } = environment;
  assert.equal(target("psql -h db.dev.acme.test -c 'drop table x'", {}, unconfirmed).class, "unknown");
  assert.equal(target("psql -h db.acme.example -c 'drop table x'", {}, unconfirmed).class, "production");
});

test("an env assignment on a plain local build is not a target", () => {
  assert.equal(target("NODE_ENV=production npm run build", { packageScripts: { build: "vite build" } }).class, "local");
  assert.equal(target("NODE_ENV=production vite build").class, "local");
});

test("a package script with no facts carries a production marker to production", () => {
  assert.equal(target("NODE_ENV=production npm run build").class, "production");
});

test("the hop's body decides the class too: a deploy behind a script is reserved", () => {
  const r = classify({ tool: "Bash", input: { command: "npm run release" } }, { ...DEFAULT_CONTEXT, environment, facts: { packageScripts: { release: "vercel --prod" } } });
  assert.equal(r.class, "R");
});

test("the environment file has a schema: unique names, known classes, owner confirmation", () => {
  assert.deepEqual(validate("EnvironmentFile", environment), []);
  assert.ok(validate("EnvironmentFile", { ...environment, version: 2 }).length);
  assert.ok(validate("EnvironmentFile", { ...environment, environments: [{ name: "x", class: "moon" }] }).length);
  assert.ok(validate("EnvironmentFile", { ...environment, environments: [{ name: "x", class: "development" }, { name: "x", class: "staging" }] }).length);
  assert.ok(validate("EnvironmentFile", { ...environment, confirmed: { by: "agent", at: "2026-12-05T09:00:00Z" } }).length);
});
