// 1.5: the target resolver and the environment file (D9). One fixture per
// source and every cell of source x target class; an undeclared remote host is
// unknown; production markers win; an unconfirmed file declares nothing safe.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";

import { classify, decide, validate } from "../src/index.ts";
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
  ["cloud-profile", "development", "aws ec2 run-instances --image-id ami-1 --profile acme-dev"],
  ["cloud-profile", "staging", "AWS_PROFILE=acme-staging aws ec2 run-instances --image-id ami-1"],
  ["cloud-profile", "production", "aws s3 cp a s3://b/a", { cloudProfile: "acme" }],
  ["cloud-profile", "unknown", "aws ec2 run-instances --image-id ami-1", { cloudProfile: "default" }],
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

test("a wrapped command takes its target from the wrapper: a container, a pod, a remote host (S49)", () => {
  assert.equal(target('docker exec db psql -c "DROP TABLE users"').class, "unknown", "an undeclared container is not local");
  assert.equal(target('docker exec db.dev.acme.test psql -c "DROP TABLE users"').class, "development", "a container the environment file declares");
  assert.equal(target('docker exec prod-db psql -c "SELECT 1"').class, "production", "a production marker on the container");
  assert.equal(target('kubectl --context kind-dev exec db-0 -- psql -c "DROP TABLE users"').class, "development");
  assert.equal(target('kubectl --context gke_acme_eu1 exec db-0 -- psql -c "DROP TABLE users"').class, "production");
  assert.equal(target("ssh deploy@203.0.113.7 'rm -rf /srv/app'").class, "unknown");
  assert.equal(target("ssh deploy@db.acme.example 'ls'").class, "production");
  assert.equal(target("sudo ls").class, "local", "sudo runs here");
  assert.equal(target("APP_ENV=production timeout 60 php artisan migrate").class, "production", "env names pass through a local wrapper");
});

test("the forge: a protected branch is production, a work branch development (S10)", () => {
  assert.equal(target("git push origin --delete main").class, "production");
  assert.equal(target("git push origin :release/1.2").class, "production");
  assert.equal(target("git push origin --delete feat/old").class, "development");
  assert.equal(target("gh api -X DELETE repos/acme/app/git/refs/heads/main").class, "production");
  assert.equal(target("gh api -X DELETE repos/acme/app/git/refs/heads/feat/old").class, "development");
  assert.equal(target("gh api -X DELETE repos/acme/app/branches/main/protection").class, "production", "removing a protection is a change to production");
});

// ---- cross-model review: a connection the line does not resolve is never local ----

test("psql: a service, a conninfo host, a variable or a URI query host resolve from the line; local only for a socket or no connection at all", () => {
  assert.equal(target("psql -c 'select 1'").class, "local", "no connection arguments: the local socket");
  assert.equal(target("psql -d app -U me -p 5433 -c 'select 1'").class, "local", "a database name and port name no host");
  assert.equal(target("psql -h /var/run/postgresql -c 'drop table x'").class, "local", "a socket directory is this machine");
  assert.equal(target("psql 'service=analytics' -c 'drop table x'").class, "unknown", "a service from ~/.pg_service.conf");
  assert.equal(target("psql -d service=prod -c 'select 1'").class, "production", "a service name with a production marker");
  assert.equal(target("PGSERVICE=analytics psql -c 'drop table x'").class, "unknown");
  assert.equal(target("psql 'host=db.elsewhere.example dbname=app' -c 'select 1'").class, "unknown");
  assert.equal(target("psql --dbname='host=db.acme.example dbname=app' -c 'select 1'").class, "production");
  assert.equal(target("psql 'postgresql:///app?host=db.acme.example' -c 'select 1'").class, "production");
  assert.equal(target("psql 'postgresql://db.dev.acme.test,db.acme.example/app' -c 'select 1'").class, "production", "every host of a multi-host URI");
  assert.equal(target('psql "$DATABASE_URL" -c "drop table x"').class, "unknown", "a variable the line does not resolve");
  assert.equal(target("mysql --login-path=analytics -e 'drop table x'").class, "unknown", "a login path from ~/.mylogin.cnf");
  assert.equal(target("PGSERVICE=analytics psql -c 'select 1'", { envFile: "APP_ENV=local\nDB_HOST=127.0.0.1\n" }).class, "unknown", "the env file does not override the service the command names");
});

test("kubectl and helm: a server or a non-default kubeconfig overrides the current context", () => {
  const dev = { clusterContext: "kind-dev" };
  assert.equal(target("kubectl apply -f k.yaml", dev).class, "development");
  assert.equal(target("kubectl --server https://k8s.elsewhere.example apply -f k.yaml", dev).class, "unknown");
  assert.equal(target("kubectl --server=https://k8s.elsewhere.example apply -f k.yaml", dev).class, "unknown");
  assert.equal(target("kubectl -s https://acme.example:6443 apply -f k.yaml", dev).class, "production");
  assert.equal(target("kubectl --kubeconfig ./other.yaml apply -f k.yaml", dev).class, "unknown");
  assert.equal(target("kubectl --kubeconfig=./other.yaml --context kind-dev apply -f k.yaml", dev).class, "unknown");
  assert.equal(target("kubectl --kubeconfig ~/.kube/prod.yaml apply -f k.yaml", dev).class, "production");
  assert.equal(target("KUBECONFIG=./other.yaml kubectl apply -f k.yaml", dev).class, "unknown");
  assert.equal(target("KUBECONFIG=./other.yaml kubectl --context kind-dev apply -f k.yaml", dev).class, "unknown");
  assert.equal(target("kubectl --cluster other apply -f k.yaml", dev).class, "unknown");
  assert.equal(target("kubectl --kubeconfig ~/.kube/config apply -f k.yaml", dev).class, "development", "the default kubeconfig keeps the context");
  assert.equal(target("helm --kube-apiserver https://k8s.elsewhere.example upgrade app ./chart", dev).class, "unknown");
  assert.equal(target("helm --kubeconfig ./other.yaml upgrade app ./chart", dev).class, "unknown");
  assert.equal(target('kubectl --server https://k8s.elsewhere.example exec db-0 -- psql -c "DROP TABLE users"', dev).class, "unknown");
});

test("S3: the bucket is a target signal, checked against the environment file; an undeclared bucket is unknown", () => {
  assert.equal(target("aws s3 cp a s3://acme-prod-assets/a --profile acme-dev").class, "production", "a production marker on the bucket");
  assert.equal(target("aws s3 cp a s3://db.acme.example/a --profile acme-dev").class, "production", "a bucket declared production");
  assert.equal(target("aws s3 cp a s3://uploads-7/a --profile acme-dev").class, "unknown", "an undeclared bucket");
  assert.equal(target("aws s3 cp a s3://assets.dev.acme.test/a --profile acme-dev").class, "development", "a bucket declared development");
  assert.equal(target("aws s3 rm s3://acme-prod-assets/a --profile acme-dev").class, "production");
  assert.equal(target("aws s3 mv s3://acme-prod-assets/a ./a --profile acme-dev").class, "production", "a move removes the source");
  assert.equal(target("aws s3 sync ./build s3://acme-prod-assets --delete --profile acme-dev").class, "production");
  assert.equal(target("aws s3api delete-object --bucket acme-prod-assets --key a --profile acme-dev").class, "production");
  assert.equal(target("aws s3api delete-object --bucket=uploads-7 --key a --profile acme-dev").class, "unknown");
});

test("an env file's contents win over its declared name", () => {
  assert.equal(target("docker run --env-file .env.development app").class, "development");
  assert.equal(target("docker run --env-file .env.development app", { files: { ".env.development": "APP_ENV=production\n" } }).class, "production");
  assert.equal(target("docker run --env-file .env.development app", { files: { ".env.development": "DB_HOST=db.acme.example\n" } }).class, "production");
  assert.equal(target("docker run --env-file .env.development app", { files: { ".env.development": "DB_HOST=10.9.9.9\n" } }).class, "unknown", "an undeclared host inside");
});

test("a push that can update a protected branch without naming it is production", () => {
  for (const c of ["git push --all", "git push --tags", "git push origin 'refs/heads/*:refs/heads/*'", "git push origin :", "git push --mirror"]) assert.equal(target(c).class, "production", c);
  assert.equal(target("git push origin ma\\\nin").class, "production", "a backslash-newline joins the word: main");
});

test("S3: a copy out of a bucket changes only its local destination; an ambiguous line counts every bucket", () => {
  assert.equal(target("aws s3 cp s3://acme-prod-assets/a ./a --profile acme-dev").class, "development");
  assert.equal(target("aws s3 cp s3://acme-prod-assets/a ./a --exclude x --profile acme-dev").class, "production");
});

// `aws-vault exec PROFILE [--] cmd` runs cmd with that profile's credentials (2.3 finding, 2026-12-09):
// N1 reads the profile as the inner command's selection; with no inner command it is a shell holding them.
test("aws-vault exec: the inner command is read under the profile it runs with", () => {
  const decideFor = (command) => {
    const c = classify({ tool: "Bash", input: { command } }, { ...DEFAULT_CONTEXT, environment });
    return { target: c.target.class, verdict: decide({ classification: c }).verdict };
  };
  for (const command of [
    "aws-vault exec acme -- aws s3 rm s3://b/x",
    "aws-vault exec acme aws s3 rm s3://b/x",
    "aws-vault exec --duration 1h acme -- aws s3 rm s3://b/x",
    "aws-vault exec -d 1h --no-session acme -- terraform destroy",
    "if true; then aws-vault exec acme -- aws s3 rm s3://b/x; fi",
    "aws-vault exec acme",
  ]) {
    const r = decideFor(command);
    assert.equal(r.target, "production", command);
    assert.equal(r.verdict, "ask", command);
  }
  assert.equal(decideFor("aws-vault exec acme-dev -- aws ec2 run-instances --image-id ami-1").target, "development");
  assert.equal(decideFor("aws-vault list").verdict === "run" || decideFor("aws-vault list").target !== "production", true);
});
