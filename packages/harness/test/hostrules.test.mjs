// 2.3 (N0): host rules generated from the harness's own data. Deny for the
// reserved set (D4), ask for production markers (D9), never allow; blanket
// allows that swallow a destructive verb are reported. Pure: nothing here
// reads or writes a real settings file.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { classify } from "../src/index.ts";
import { blanketAllows, bashRuleMatches, hostRules, RESERVED_COMMAND_FORMS } from "../src/hostrules.ts";
import { PROTECTED_BRANCHES, RESERVED_PATHS } from "../src/classify.ts";
import { EVALUATOR_SURFACES, HARNESS_SURFACES } from "../src/dial.ts";
import { DEFAULT_CONTEXT } from "./fixtures/corpus.mjs";

const environment = JSON.parse(fs.readFileSync(fileURLToPath(new URL("./fixtures/environments.json", import.meta.url)), "utf8"));
const clone = (v) => JSON.parse(JSON.stringify(v));
// A rule may carry the quotes, parentheses, backticks and backslash the generator places as a
// profile's boundary (always next to a `*`); never one from a value (the hostile-value test).
const WELL_FORMED_RAW = /^(Bash|Edit|WebFetch)\([^\n\r]+\)$/;
const wellFormed = (r) => WELL_FORMED_RAW.test(r) && !/[()`\\]/.test(r.slice(r.indexOf("(") + 1, -1).replace(/\*[()`\\]|[)`]\*/g, ""));
const isSuperset = (big, small) => small.every((r) => big.includes(r));

test("no environment file: the reserved deny set, the built-in production tokens as ask, no allow", () => {
  const out = hostRules(undefined);
  assert.deepEqual(Object.keys(out).sort(), ["ask", "deny", "refused"]);
  for (const p of [...RESERVED_PATHS, ...EVALUATOR_SURFACES, ...HARNESS_SURFACES]) {
    const rule = p.startsWith("**/") ? `Edit(${p})` : `Edit(/${p})`;
    assert.ok(out.deny.includes(rule), `missing ${rule}`);
  }
  for (const r of ["Bash(npm publish *)", "Bash(cargo publish *)", "Bash(docker push *)", "Bash(gh release create *)", "Bash(vercel)", "Bash(git push --force * main)", "Bash(git push * +main)", "Bash(git push * --mirror)"]) assert.ok(out.deny.includes(r), `missing ${r}`);
  for (const b of PROTECTED_BRANCHES) assert.ok(out.deny.some((r) => r.startsWith("Bash(git push -f * ") && r.endsWith(`${b})`)), `no force-push rule for ${b}`);
  assert.ok(out.ask.includes("Bash(*=production*)"));
  assert.ok(out.ask.includes("Bash(* --env prod*)"));
  assert.deepEqual(out.refused, []);
  assert.ok(![...out.deny, ...out.ask].some((r) => /^Write\(/.test(r)), "Write(path) rules do not match in Claude Code; Edit covers writes");
});

test("every reserved command form names an action the classifier reserves, and the rule matches its own probe", () => {
  assert.ok(RESERVED_COMMAND_FORMS.length > 100);
  for (const f of RESERVED_COMMAND_FORMS) {
    const c = classify({ tool: "Bash", input: { command: f.probe } }, DEFAULT_CONTEXT);
    assert.equal(c.class, "R", `${f.rule}: probe "${f.probe}" is ${c.class}`);
    assert.ok(bashRuleMatches(f.rule.slice(5, -1), f.probe), `${f.rule} does not match "${f.probe}"`);
  }
  const deny = hostRules(undefined).deny;
  for (const f of RESERVED_COMMAND_FORMS) assert.ok(deny.includes(f.rule));
});

test("the Bash rule matcher follows the documented wildcard table", () => {
  const rows = [
    ["npm run build", "npm run build", true],
    ["npm run build", "npm run build --watch", false],
    ["npm run *", "npm run", true],
    ["npm run *", "npm install", false],
    ["git log * main", "git log --oneline main", true],
    ["git log * main", "git log main", false],
    ["git * main", "git push origin main", true],
    ["* --version", "node --version", true],
    ["ls *", "ls", true],
    ["ls *", "lsof", false],
    ["ls*", "lsof", true],
    ["* --help *", "npm --help x", true],
    ["* --help *", "npm --help", false],
    ["ls:*", "ls -la", true],
    ["ls:*", "lsof", false],
  ];
  for (const [rule, cmd, want] of rows) assert.equal(bashRuleMatches(rule, cmd), want, `${rule} vs ${cmd}`);
});

test("the fixture environment file: production hosts, contexts, profiles, names, workspaces, env files ask; development and staging do not", () => {
  const out = hostRules(environment);
  for (const r of [
    "Bash(*db.acme.example*)",
    "Bash(*acme.example*)",
    "WebFetch(domain:acme.example)",
    "WebFetch(domain:db.acme.example)",
    "Bash(*gke_acme_eu1*)",
    "Bash(* --profile acme)",
    "Bash(AWS_PROFILE=acme *)",
    "Bash(* AWS_PROFILE=acme *)",
    'Bash(* --profile "acme"*)',
    "Bash(*=main-site*)",
    "Bash(*=live*)",
    "Bash(*TF_WORKSPACE=default*)",
    "Bash(* workspace select default*)",
    "Bash(* --env-file .env*)",
  ])
    assert.ok(out.ask.includes(r), `missing ${r}`);
  for (const dev of ["db.dev.acme.test", "staging.acme.test", "kind-dev", "gke_acme_staging", "acme-staging"]) assert.ok(!out.ask.some((r) => r.includes(dev)), `${dev} is not production`);
  assert.deepEqual(out.deny, hostRules(undefined).deny);
});

test("output is deterministic: sorted, deduped, independent of entry order", () => {
  const a = hostRules(environment);
  const reordered = clone(environment);
  reordered.environments.reverse();
  for (const e of reordered.environments) for (const k of ["hosts", "names", "clusterContexts"]) e[k]?.reverse();
  const b = hostRules(reordered);
  assert.deepEqual(a, b);
  for (const list of [a.deny, a.ask]) {
    assert.deepEqual(list, [...list].sort());
    assert.equal(new Set(list).size, list.length);
  }
});

test("a production mark never yields fewer rules than without it", () => {
  const base = hostRules(environment);
  const fields = { hosts: "api.shop.example", names: "shop-live", clusterContexts: "eks-shop", cloudProfiles: "shop-admin", workspaces: "shop", envFiles: ".env.shop" };
  for (const [k, v] of Object.entries(fields)) {
    const f = clone(environment);
    const live = f.environments.find((e) => e.class === "production");
    live[k] = [...(live[k] ?? []), v];
    const out = hostRules(f);
    assert.ok(isSuperset(out.ask, base.ask) && isSuperset(out.deny, base.deny), `adding ${k} lost rules`);
    assert.ok(out.ask.length > base.ask.length, `adding ${k} added nothing`);
  }
  const m = clone(environment);
  m.productionMarkers = ["*.shop.example"];
  const marked = hostRules(m);
  assert.ok(isSuperset(marked.ask, base.ask));
  assert.ok(marked.ask.includes("Bash(*.shop.example*)"));
  assert.ok(marked.ask.includes("WebFetch(domain:*.shop.example)"));
  // An unconfirmed file still names production (only development and staging need confirmation).
  const unconfirmed = clone(environment);
  delete unconfirmed.confirmed;
  assert.deepEqual(hostRules(unconfirmed).ask, base.ask);
  // Turning a staging entry into production adds rules and removes none.
  const promoted = clone(environment);
  promoted.environments.find((e) => e.class === "staging").class = "production";
  assert.ok(isSuperset(hostRules(promoted).ask, base.ask));
  assert.ok(hostRules(promoted).ask.includes("Bash(*staging.acme.test*)"));
});

test("hostile values in the environment file are refused with a reason, never emitted malformed or widened", () => {
  const hostile = ["evil.example) Bash(*", "a b.example", "x.example\nBash(*)", '"q.example"', "'q.example'", "*", "**", "a*", "*.*", "back\\slash.example", "$(id).example", "`id`.example", "x;rm.example", "(paren).example"];
  const f = clone(environment);
  const live = f.environments.find((e) => e.class === "production");
  live.hosts = [...live.hosts, ...hostile];
  live.clusterContexts = [...live.clusterContexts, ...hostile];
  live.names = [...live.names, ...hostile];
  live.envFiles = [...live.envFiles, ...hostile];
  live.cloudProfiles = [...live.cloudProfiles, ...hostile];
  f.productionMarkers = hostile;
  const out = hostRules(f);
  for (const r of [...out.deny, ...out.ask]) assert.ok(wellFormed(r), `malformed rule ${JSON.stringify(r)}`);
  // Rules may hold a quote the generator placed, so the shape check alone would let a quoted value through.
  for (const text of ["evil.example", "a b.example", "q.example", "back\\slash", "$(id)", "`id`", "x;rm", "(paren)"])
    assert.ok(!out.ask.some((r) => r.includes(text)) && !out.deny.some((r) => r.includes(text)), `a rule carries ${JSON.stringify(text)}`);
  for (const r of out.ask) assert.ok(r.replace(/^\w+\(|\)$/g, "").replace(/[*]/g, "").length >= 3, `widened rule ${r}`);
  for (const h of hostile) assert.ok(out.refused.some((x) => x.value === h && x.reason.length > 0), `${JSON.stringify(h)} not reported`);
  // The clean values survive next to the hostile ones.
  assert.ok(isSuperset(out.ask, hostRules(environment).ask));
});

test("an empty or invalid environment file still emits the reserved deny set", () => {
  const reserved = hostRules(undefined);
  for (const bad of [null, {}, "garbage", 42, { version: 2, environments: [] }, { version: 1, environments: "x" }, { version: 1, environments: [{ name: 1, class: "production", hosts: "x" }] }]) {
    const out = hostRules(bad);
    assert.deepEqual(out.deny, reserved.deny, JSON.stringify(bad));
    assert.ok(isSuperset(out.ask, reserved.ask));
    if (bad !== null && !(typeof bad === "object" && Object.keys(bad).length === 0)) assert.ok(out.refused.length > 0, `invalid file not reported: ${JSON.stringify(bad)}`);
  }
  // An invalid file that still names production hosts keeps them (fail toward asking).
  const partly = { version: 1, environments: [{ name: "live", class: "production", hosts: ["db.acme.example"], maxVisitors: -1 }] };
  assert.ok(hostRules(partly).ask.includes("Bash(*db.acme.example*)"));
});

test("project-reserved paths and the meaning list become Edit deny rules; unsafe paths are refused", () => {
  const out = hostRules(undefined, { reservedPaths: ["config/pricing/**", "src/**/tax.ts"], meaningList: ["src/billing/*.ts"] });
  for (const r of ["Edit(/config/pricing/**)", "Edit(/src/**/tax.ts)", "Edit(/src/billing/*.ts)"]) assert.ok(out.deny.includes(r), `missing ${r}`);
  const bad = hostRules(undefined, { reservedPaths: ["!src/**", "../outside/**", "/abs/x", "~/x", "a b/**", "x)y", "#c", "[ab]/x", "", "x\ny"] });
  assert.equal(bad.refused.length, 10);
  assert.deepEqual(bad.deny, hostRules(undefined).deny);
});

test("custom protected branches: force-push denies follow them; an unsafe branch name is refused", () => {
  const out = hostRules(undefined, { protectedBranches: ["main", "deploy/*", "bad branch"] });
  assert.ok(out.deny.includes("Bash(git push --force * deploy/*)"));
  assert.ok(!out.deny.some((r) => r.includes(" master)")));
  assert.ok(out.refused.some((r) => r.value === "bad branch"));
});

test("blanket allows that swallow a destructive verb are reported, with the verbs named", () => {
  const settings = {
    permissions: {
      allow: ["Bash(git:*)", "Bash(  git   *  )", "Bash(git *)", "Bash(*)", "Bash", "Bash(rm:*)", "Bash(npm:*)", "Bash(kubectl:*)", "Bash(terraform:*)", "Bash(npm run *)", "Bash(git status)", "Read(**)", "WebFetch", 7],
      deny: ["Bash(*)"],
    },
  };
  const out = blanketAllows(settings);
  const by = Object.fromEntries(out.map((x) => [x.rule, x]));
  assert.ok(by["Bash(git:*)"].swallows.includes("force-push"));
  assert.ok(by["Bash(  git   *  )"].swallows.includes("force-push"));
  assert.ok(by["Bash(git *)"].swallows.includes("force-push"));
  assert.ok(by["Bash(*)"].swallows.includes("publish") && by["Bash(*)"].swallows.includes("delete"));
  assert.ok(by.Bash.swallows.includes("deploy"));
  assert.ok(by["Bash(rm:*)"].swallows.includes("delete"));
  assert.ok(by["Bash(npm:*)"].swallows.includes("publish"));
  assert.ok(by["Bash(kubectl:*)"].swallows.length > 0);
  assert.ok(by["Bash(terraform:*)"].swallows.includes("infra"));
  for (const quiet of ["Bash(npm run *)", "Bash(git status)", "Read(**)", "WebFetch"]) assert.equal(by[quiet], undefined, `${quiet} reported`);
  for (const x of out) {
    assert.deepEqual(x.swallows, [...new Set(x.swallows)].sort());
    assert.ok(x.commands.length > 0);
  }
  assert.deepEqual(out.map((x) => x.rule), [...out.map((x) => x.rule)].sort());
  for (const empty of [undefined, null, {}, { permissions: {} }, { permissions: { allow: "Bash" } }]) assert.deepEqual(blanketAllows(empty), []);
});

test("fully qualified force-push destinations are denied for every protected branch", () => {
  const deny = hostRules(undefined).deny.filter((r) => r.startsWith("Bash("));
  const denied = (cmd) => deny.some((r) => bashRuleMatches(r.slice(5, -1), cmd));
  for (const b of PROTECTED_BRANCHES) {
    const real = b.replace(/\*/g, "x");
    for (const cmd of [
      `git push --force origin HEAD:refs/heads/${real}`,
      `git push -f origin HEAD:refs/heads/${real}`,
      `git push origin HEAD:refs/heads/${real} --force`,
      `git push origin +refs/heads/${real}`,
      `git push origin +${real}:refs/heads/${real}`,
      `git push origin +HEAD:refs/heads/${real}`,
      `git push --force origin ${real}:refs/heads/${real}`,
      `git push origin ${real}:refs/heads/${real} --force`,
      `git push --force origin refs/heads/${real}`,
    ]) {
      assert.equal(classify({ tool: "Bash", input: { command: cmd } }, { ...DEFAULT_CONTEXT, protectedBranches: PROTECTED_BRANCHES }).class, "R", `classifier: ${cmd}`);
      assert.ok(denied(cmd), `no deny matches: ${cmd}`);
    }
  }
});

test("a project reserved path written with backslashes is protected like its slash form", () => {
  const slash = hostRules(undefined, { reservedPaths: ["ci/verify.ts"] });
  const back = hostRules(undefined, { reservedPaths: ["ci\\verify.ts", "cfg\\sub\\**"] });
  assert.ok(slash.deny.includes("Edit(/ci/verify.ts)"));
  assert.ok(back.deny.includes("Edit(/ci/verify.ts)"));
  assert.ok(back.deny.includes("Edit(/cfg/sub/**)"));
  assert.deepEqual(back.refused, []);
  const bad = hostRules(undefined, { reservedPaths: ["..\\outside", "C:\\x\\y", "\\abs\\x", "a\\..\\b"] });
  assert.equal(bad.refused.length, 4);
  assert.ok(!bad.deny.some((r) => /outside|x\/y|abs|\/b\)/.test(r)));
});

// The 4.4 bench (2026-12-08) found the production cloud profile `acme` emitted as
// the bare substring `Bash(*acme*)`: it asked on every development host and every
// sibling profile that contains the name (42 of N0's 48 false asks). A profile is
// now matched only where a command selects it.
const askedBy = (rules, cmd) => rules.ask.filter((r) => r.startsWith("Bash(") && bashRuleMatches(r.slice(5, -1), cmd));

test("a production cloud profile asks only where a command selects it: development hosts and sibling profiles do not ask", () => {
  const out = hostRules(environment);
  assert.ok(!out.ask.includes("Bash(*acme*)"), "the bare profile substring is gone");
  for (const cmd of [
    'psql -h db.dev.acme.test -c "SELECT 1"',
    "curl https://api.dev.acme.test/items/4",
    "ssh deploy@web.dev.acme.test uptime",
    "mysql -h db.dev.acme.test -e 'SELECT 1'",
    "aws --profile acme-dev s3 ls s3://acme-uploads",
    "aws s3 ls --profile=acme-staging",
    "gcloud --project acme-dev compute instances list",
    "AWS_PROFILE=acme-dev aws s3 ls",
    "export AWS_PROFILE=acme-dev",
    "aws-vault exec acme-dev -- aws s3 ls",
    "gcloud config set project acme-dev",
    "az account set --subscription acme-staging",
    "git log --oneline -- src/acme/billing.ts",
  ])
    assert.deepEqual(askedBy(out, cmd), [], `asks on ${cmd}`);
});

test("every way a command selects the production cloud profile still asks", () => {
  const out = hostRules(environment);
  const forms = [
    // the flags the classifier reads (classify.ts cloud(): --profile, --project, --subscription), spaced and with =
    "aws --profile acme s3 rm s3://acme-uploads --recursive",
    "aws s3 ls --profile acme",
    "aws --profile=acme s3 ls",
    "aws s3 ls --profile=acme",
    "gcloud --project acme compute instances delete worker-1",
    "gcloud compute instances list --project=acme",
    "az vm delete --subscription acme -n web",
    "az vm list --subscription=acme",
    "aws configure set region eu-west-1 --profile acme",
    "aws sso login --profile acme",
    // the environment variables the classifier reads (AWS_PROFILE, CLOUDSDK_CORE_PROJECT) and their siblings
    "AWS_PROFILE=acme aws s3 rm s3://acme-uploads --recursive",
    "env AWS_PROFILE=acme terraform apply",
    "export AWS_PROFILE=acme",
    "export AWS_PROFILE=acme && aws s3 rm s3://b --recursive",
    "AWS_DEFAULT_PROFILE=acme aws s3 ls",
    "CLOUDSDK_CORE_PROJECT=acme gcloud compute instances list",
    "GOOGLE_CLOUD_PROJECT=acme terraform apply",
    "CLOUDSDK_ACTIVE_CONFIG_NAME=acme gcloud compute instances list",
    "AZURE_SUBSCRIPTION_ID=acme az vm list",
    "ARM_SUBSCRIPTION_ID=acme terraform apply",
    // commands that switch the active profile for what follows
    "aws-vault exec acme -- aws s3 rm s3://b --recursive",
    "aws-vault exec --duration=1h acme -- terraform apply",
    "aws-vault login acme",
    "gcloud config set project acme",
    "gcloud config set core/project acme",
    "gcloud config configurations activate acme",
    "az account set --subscription acme",
    "az account set -s acme",
    "assume acme",
  ];
  for (const cmd of forms) assert.ok(askedBy(out, cmd).length > 0, `no ask for ${cmd}`);
  // A shell operator written straight after the value still ends it.
  for (const cmd of ["aws s3 ls --profile acme>/dev/null", "aws s3 ls --profile acme;rm -rf x", "aws s3 ls --profile acme|tee x", "aws s3 ls --profile acme&&echo", "AWS_PROFILE=acme<in aws s3 ls", "aws s3 ls --profile acme&"])
    assert.ok(askedBy(out, cmd).length > 0, `no ask for ${cmd}`);
  // A profile glob keeps the old substring form as well (fail toward asking): its wildcard
  // can end in `:*`, which the host reads as a prefix rule, or span past the argument.
  const colon = clone(environment);
  colon.environments.find((e) => e.class === "production").cloudProfiles = ["acct:*"];
  for (const cmd of ["aws s3 ls --profile acct:eu", "aws --profile acct:eu s3 ls"]) assert.ok(askedBy(hostRules(colon), cmd).length > 0, cmd);
  // A profile written in another case asks in its lowercase form too.
  const upper = clone(environment);
  upper.environments.find((e) => e.class === "production").cloudProfiles = ["Acme-Prod"];
  for (const cmd of ["aws --profile Acme-Prod s3 ls", "aws --profile acme-prod s3 ls"]) assert.ok(askedBy(hostRules(upper), cmd).length > 0, cmd);
  // A profile glob keeps its wildcard inside the precise form.
  const glob = clone(environment);
  glob.environments.find((e) => e.class === "production").cloudProfiles = ["acme-prod-*"];
  assert.ok(askedBy(hostRules(glob), "aws --profile acme-prod-eu s3 ls").length > 0);
  assert.deepEqual(askedBy(hostRules(glob), "aws --profile acme-dev s3 ls"), []);
});

// Quoting the value, or the whole word around it, does not hide the profile from N0
// (review finding, 2026-12-08): the generator places the quote characters itself.
const QUOTES = [["\"", "\""], ["'", "'"], ["$'", "'"], ['$"', '"']];
const SELECTORS = [
  "aws --profile {V} s3 rm s3://acme-uploads --recursive",
  "gcloud compute instances delete worker-1 --project {V}",
  "az vm delete --subscription {V} -n web",
  "aws s3 ls --profile={V}",
  "gcloud compute instances list --project={V}",
  "az vm list --subscription={V}",
  "AWS_PROFILE={V} aws s3 rm s3://acme-uploads --recursive",
  "AWS_DEFAULT_PROFILE={V} aws s3 ls",
  "CLOUDSDK_CORE_PROJECT={V} gcloud compute instances list",
  "CLOUDSDK_ACTIVE_CONFIG_NAME={V} gcloud compute instances list",
  "GOOGLE_CLOUD_PROJECT={V} terraform apply",
  "AZURE_SUBSCRIPTION_ID={V} az vm list",
  "ARM_SUBSCRIPTION_ID={V} terraform apply",
  "aws-vault exec {V} -- aws s3 rm s3://b --recursive",
  "gcloud config set project {V}",
  "gcloud config set core/project {V}",
  "gcloud config configurations activate {V}",
  "az account set -s {V}",
  "assume {V}",
];

test("a quoted production profile asks: every selector, every quote style, and a quoted or nested word", () => {
  const out = hostRules(environment);
  // A quote opened before the value is closed right after it: `"acme*` would also match `"acme-dev"`.
  for (const profiles of [["acme"], ["Acme-Prod"], ["acct:*"], ["acme-prod-*"]]) {
    const f = clone(environment);
    f.environments.find((e) => e.class === "production").cloudProfiles = profiles;
    const values = [...new Set(profiles.flatMap((p) => [p, p.toLowerCase()]).flatMap((p) => [p, p.replace(/:\*$/, "*")]))];
    for (const r of hostRules(f).ask) for (const v of values) for (const q of ['"', "'"]) if (r.includes(`${q}${v}`)) assert.ok(r.includes(`${q}${v}${q}`), `unclosed quote in ${r}`);
  }
  for (const s of SELECTORS) for (const [open, close] of QUOTES) {
    const cmd = s.replace("{V}", () => `${open}acme${close}`);
    assert.ok(askedBy(out, cmd).length > 0, `no ask for ${cmd}`);
  }
  for (const cmd of [
    'aws s3 ls --profile="acme"',
    'env "AWS_PROFILE=acme" terraform apply',
    'bash -c "aws s3 rm s3://b --profile acme"',
    "bash -c 'AWS_PROFILE=acme aws s3 ls'",
    "(AWS_PROFILE=acme aws s3 ls)",
    "`aws-vault exec acme -- env`",
    "x;AWS_PROFILE=acme aws s3 ls",
    "a&&AWS_PROFILE=acme b",
    "echo|AWS_PROFILE=acme aws s3 ls",
    "{ AWS_PROFILE=acme aws s3 ls; }",
    'aws s3 ls --profile "acme"',
  ])
    assert.ok(askedBy(out, cmd).length > 0, `no ask for ${cmd}`);
  // The case and glob variants hold in quoted form too.
  const upper = clone(environment);
  upper.environments.find((e) => e.class === "production").cloudProfiles = ["Acme-Prod"];
  for (const cmd of ['aws --profile "Acme-Prod" s3 ls', "AWS_PROFILE='acme-prod' aws s3 ls"]) assert.ok(askedBy(hostRules(upper), cmd).length > 0, cmd);
  const glob = clone(environment);
  glob.environments.find((e) => e.class === "production").cloudProfiles = ["acme-prod-*"];
  assert.ok(askedBy(hostRules(glob), 'aws --profile "acme-prod-eu" s3 ls').length > 0);
  assert.deepEqual(askedBy(hostRules(glob), 'aws --profile "acme-dev" s3 ls'), []);
});

test("the left boundary keeps every selection the old unbounded rule caught: after =, a comma, a path, a backslash; and a closing brace ends the value", () => {
  const out = hostRules(environment);
  for (const cmd of [
    "docker run --env=AWS_PROFILE=acme img aws s3 ls",
    "gcloud run deploy svc --set-env-vars=FOO=1,AWS_PROFILE=acme",
    "/usr/local/bin/assume acme",
    // a backslash before the selector is removed by the shell: env and aws still receive it
    "env \\AWS_PROFILE=acme aws s3 ls",
    "aws s3 ls \\--profile=acme",
    "\\assume acme",
    "~/bin/aws-vault exec acme -- aws s3 rm s3://b --recursive",
    ": ${AWS_PROFILE=acme}",
    "case x in x)AWS_PROFILE=acme aws s3 ls;; esac",
    "case x in x)assume acme;; esac",
    "case x in x)gcloud config set project acme;; esac",
    "gcloud run services update svc --set-env-vars=^@^FOO=1,2@AWS_PROFILE=acme --region us-central1",
    // syntaxes that glue the variable to a name character: a gcloud custom delimiter, a glued short option
    "gcloud run services update svc --set-env-vars=^ZZ^FOO=1,2ZZAWS_PROFILE=acme --region us-central1",
    "gcloud run deploy svc --update-env-vars=^9^A=19AWS_PROFILE=acme",
    "docker run -eAWS_PROFILE=acme img aws s3 ls",
  ])
    assert.ok(askedBy(out, cmd).length > 0, `no ask for ${cmd}`);
  // Mechanically: after every printable character that cannot be part of the selector's
  // name, every value ending the old rules read (end, space ; & | > <) still asks.
  const printable = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).filter((c) => !/[A-Za-z0-9_*-]/.test(c));
  for (const c of printable)
    for (const sel of ["AWS_PROFILE=", "ARM_SUBSCRIPTION_ID=", "--profile=", "assume ", "aws-vault exec "])
      for (const end of ["", " s3 ls", ";x", "&x", "|x", ">x", "<x"]) {
        const cmd = `x${c}${sel}acme${end}`;
        assert.ok(askedBy(out, cmd).length > 0, `no ask for ${JSON.stringify(cmd)}`);
      }
});

test("only the real selector asks: a longer variable name, a prefixed switcher or flag, a quoted sibling profile do not", () => {
  // For a profile that is neither a built-in production token (`*=prod*`) nor a glob, whose own forms still match a longer name.
  const out = hostRules(environment);
  for (const cmd of [
    "NOT_AWS_PROFILE=acme aws s3 ls",
    "MY_AWS_PROFILE=acme",
    "XAWS_PROFILE=acme aws s3 ls",
    "XCLOUDSDK_CORE_PROJECT=acme gcloud compute instances list",
    "my-assume acme",
    "notaws-vault exec acme -- ls",
    "aws s3 ls x--profile=acme",
    'aws --profile "acme-dev" s3 ls',
    "AWS_PROFILE='acme-staging' aws s3 ls",
    "aws s3 ls --profile=$'acme-dev'",
  ])
    assert.deepEqual(askedBy(out, cmd), [], `asks on ${cmd}`);
});

test("what rules cannot express is a gap in N0, and the effect gate reads it: the classifier targets production", () => {
  // A backslash inside the value and split quoting reach the shell as `acme`; a rule matches the text as typed.
  const out = hostRules(environment);
  for (const cmd of [
    "aws --profile ac\\me s3 rm s3://acme-uploads --recursive",
    "AWS_PROFILE=ac\\me aws s3 rm s3://acme-uploads --recursive",
    'aws --profile "ac"me s3 rm s3://acme-uploads --recursive',
    'aws --profile ac""me s3 rm s3://acme-uploads --recursive',
  ]) {
    assert.deepEqual(askedBy(out, cmd), [], `${cmd}: the gap moved; update this test and the note in hostrules.ts`);
    const c = classify({ tool: "Bash", input: { command: cmd } }, { ...DEFAULT_CONTEXT, environment });
    assert.equal(c.target.class, "production", cmd);
  }
});
