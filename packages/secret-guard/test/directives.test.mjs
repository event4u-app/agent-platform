// The PHPStan-style allow/deny directives of the source-file secret gate.
// Every fake value is built at runtime, so this file carries no secret-shaped string.
import assert from "node:assert/strict";
import { test } from "node:test";

import { defuse, judgeFile, KNOWN_RULES, parseDirectives } from "../lib/directives.ts";
import { scanText } from "../src/index.ts";

const KEY = "AKIA" + "Q7W2R9T4Y6U8I3O5";
const URI = "postgres" + "://admin:" + "hunter2x@db.internal/app";

/** What the gate does for one file: defuse, scan, judge. */
function judge(text, opts = {}) {
  const findings = scanText(defuse(text), { path: opts.path ?? "src/a.ts" })
    .filter((f) => f.confidence === "high")
    .map(({ line, rule, kind }) => ({ line, rule, kind }));
  return judgeFile({ text, path: opts.path ?? "src/a.ts", findings, listed: opts.listed, excluded: opts.excluded ?? false });
}

const kinds = (r) => r.errors.map((e) => e.type).sort();

test("defuse keeps length and stops the detector's own line mute", () => {
  const line = `const k = "${KEY}"; // secret-allow-line aws-access-key -- fixture`;
  assert.equal(defuse(line).length, line.length);
  assert.equal(scanText(defuse(line)).filter((f) => f.confidence === "high").length, 1);
});

test("the known rules are the detector's credential rules plus entropy", () => {
  assert.ok(KNOWN_RULES.has("aws-access-key"));
  assert.ok(KNOWN_RULES.has("db-connection-uri"));
  assert.ok(KNOWN_RULES.has("entropy"));
  assert.ok(!KNOWN_RULES.has("email"));
});

test("secret-allow-next-line mutes only the named rule on the next line", () => {
  const ok = judge(`// secret-allow-next-line aws-access-key -- test fixture\nconst k = "${KEY}";\n`);
  assert.deepEqual(ok.errors, []);
  const wrongRule = judge(`// secret-allow-next-line db-connection-uri -- test fixture\nconst k = "${KEY}";\n`);
  assert.deepEqual(kinds(wrongRule), ["finding", "unused"]);
  const notNext = judge(`// secret-allow-next-line aws-access-key -- test fixture\n\nconst k = "${KEY}";\n`);
  assert.deepEqual(kinds(notNext), ["finding", "unused"]);
});

test("a comma list names several rules; each one must be used", () => {
  const both = judge(`# secret-allow-next-line aws-access-key, db-connection-uri -- two fixtures\nk = "${KEY}" u = ${URI}\n`);
  assert.deepEqual(both.errors, []);
  const one = judge(`# secret-allow-next-line aws-access-key,db-connection-uri -- two fixtures\nk = "${KEY}"\n`);
  assert.deepEqual(kinds(one), ["unused"]);
  assert.match(one.errors[0].message, /db-connection-uri/);
});

test("secret-allow-line mutes the named rule on its own line", () => {
  assert.deepEqual(judge(`const k = "${KEY}"; // secret-allow-line aws-access-key -- fixture\n`).errors, []);
  assert.deepEqual(judge(`const k = "${KEY}"; /* secret-allow-line aws-access-key -- fixture */\n`).errors, []);
  assert.deepEqual(kinds(judge(`SELECT 1; -- secret-allow-line db-connection-uri -- doc\n${URI}\n`, { path: "a.sql" })), ["finding", "unused"]);
});

test("secret-allow-file in the header mutes the named rule in the whole file", () => {
  const text = `#!/usr/bin/env node\n// secret-allow-file aws-access-key -- fixture corpus\n\nconst a = "${KEY}";\nconst b = "${KEY}";\n`;
  assert.deepEqual(judge(text).errors, []);
  const late = "\n".repeat(12) + `// secret-allow-file aws-access-key -- too late\nconst a = "${KEY}";\n`;
  assert.deepEqual(kinds(judge(late)), ["finding", "misplaced"]);
});

test("a directive without a rule id or without a reason is itself a finding", () => {
  for (const d of [
    "// secret-allow-next-line -- no rule",
    "// secret-allow-next-line aws-access-key",
    "// secret-allow-next-line aws-access-key --",
    "// secret-allow-next-line aws-access-key --    ",
  ]) {
    const r = judge(`${d}\nconst k = "${KEY}";\n`);
    assert.deepEqual(kinds(r), ["finding", "malformed"], d);
  }
});

test("an unknown rule id and an unknown directive name are findings", () => {
  assert.deepEqual(kinds(judge(`// secret-allow-next-line aws-key -- typo\nconst k = "${KEY}";\n`)), ["finding", "unknown-rule"]);
  assert.deepEqual(kinds(judge(`// secret-allow-nextline aws-access-key -- typo\nconst k = 1;\n`)), ["unknown-directive"]);
});

test("an unused directive fails the gate", () => {
  assert.deepEqual(kinds(judge(`// secret-allow-next-line aws-access-key -- stale\nconst k = 1;\n`)), ["unused"]);
  assert.deepEqual(kinds(judge(`// secret-allow-file entropy -- stale\nconst k = 1;\n`)), ["unused"]);
});

test("a directive inside a string literal is not honoured (no smuggling)", () => {
  const smuggled = judge(`const k = "${KEY} // secret-allow-line aws-access-key -- x";\n`);
  assert.deepEqual(kinds(smuggled), ["finding", "in-string"]);
  const noOpener = judge(`const k = "${KEY} secret-allow-line aws-access-key -- x";\n`);
  assert.deepEqual(kinds(noOpener), ["finding"]);
  const single = judge(`const k = '${KEY} # secret-allow-line aws-access-key -- x';\n`);
  assert.deepEqual(kinds(single), ["finding", "in-string"]);
  const bare = judge(`const k = "${KEY} // secret-allow";\n`);
  assert.deepEqual(kinds(bare), ["finding", "in-string"]);
});

test("next-line and file directives must stand on a comment-only line", () => {
  assert.deepEqual(kinds(judge(`x = 1; // secret-allow-next-line aws-access-key -- trailing\nconst k = "${KEY}";\n`)), ["finding", "misplaced"]);
});

test("markdown reads only HTML comments", () => {
  const md = `<!-- secret-allow-next-line db-connection-uri -- documents the shape -->\n${URI}\n`;
  assert.deepEqual(judge(md, { path: "docs/x.md" }).errors, []);
  const prose = "Use `// secret-allow-next-line <rule-id> -- <reason>` above the line.\n";
  assert.deepEqual(judge(prose, { path: "README.md" }), { errors: [], warnings: [] });
  const fenced = "```ts\n// secret-allow-next-line aws-access-key -- example\n```\n";
  assert.deepEqual(judge(fenced, { path: "README.md" }), { errors: [], warnings: [] });
});

test("the bare secret-allow still mutes, but is named as deprecated with what it muted", () => {
  const r = judge(`const k = "${KEY}"; // secret-allow: fixture\n`);
  assert.deepEqual(r.errors, []);
  assert.equal(r.warnings.length, 1);
  assert.equal(r.warnings[0].type, "deprecated");
  assert.equal(r.warnings[0].line, 1);
  assert.match(r.warnings[0].message, /aws-access-key/);
  const idle = judge("const k = 1; // secret-allow\n");
  assert.equal(idle.errors.length, 0);
  assert.match(idle.warnings[0].message, /nothing/);
});

test("secret-deny wins over a directive and over a .secret-allow entry", () => {
  const overAllow = judge(`// secret-deny-next-line -- must always be scanned\nconst k = "${KEY}"; // secret-allow-line aws-access-key -- x\n`);
  assert.deepEqual(kinds(overAllow), ["finding", "unused"]);
  const overListed = judge(`const k = "${KEY}"; // secret-deny-line\n`, { listed: () => true });
  assert.deepEqual(kinds(overListed), ["finding"]);
  const listed = judge(`const k = "${KEY}";\n`, { listed: () => true });
  assert.deepEqual(listed.errors, []);
});

test("secret-deny-file forces an excluded file to be judged; without it the file is skipped", () => {
  const text = `// secret-deny-file -- this fixture must stay clean\nconst k = "${KEY}";\n`;
  assert.deepEqual(kinds(judge(text, { excluded: true, path: "tests/x.ts" })), ["finding"]);
  assert.deepEqual(judge(`const k = "${KEY}";\n`, { excluded: true, path: "tests/x.ts" }), { errors: [], warnings: [] });
  const lineDeny = judge(`const a = "${KEY}"; // secret-deny-line\nconst b = "${KEY}";\n`, { excluded: true, path: "tests/x.ts" });
  assert.deepEqual(lineDeny.errors.map((e) => e.line), [1]);
});

test("a malformed deny is a finding", () => {
  assert.deepEqual(kinds(judge("// secret-deny-next-line aws-access-key\nx = 1;\n")), ["malformed"]);
  assert.deepEqual(kinds(judge("// secret-deny\nx = 1;\n")), ["unknown-directive"]);
});

test("parseDirectives reports kind, line, target, rules and reason", () => {
  const { directives } = parseDirectives("a\n// secret-allow-next-line aws-access-key, entropy -- fixture data\nb\n", { path: "x.ts" });
  assert.deepEqual(directives, [
    { kind: "allow-next-line", line: 2, target: 3, rules: ["aws-access-key", "entropy"], reason: "fixture data" },
  ]);
});

test("CRLF files keep their line numbers", () => {
  assert.deepEqual(judge(`// secret-allow-next-line aws-access-key -- fixture\r\nconst k = "${KEY}";\r\n`).errors, []);
});

// Review 2026-12-09 (Codex), one test per finding.
test("review #2: a directive whose reason closes a raw, dollar or ordinary string is refused", () => {
  for (const line of [
    `let k = r#"${KEY}" // secret-allow-line aws-access-key -- sample"#;`,
    "SELECT $$" + KEY + " -- secret-allow-line aws-access-key -- x$$;",
    `const k = "${KEY}"; // secret-allow-line aws-access-key -- it's "fine"`,
  ]) {
    const r = judge(`${line}\n`);
    assert.ok(r.errors.some((e) => e.type === "finding"), line);
  }
});

test("review #3: a deny in a second comment on the line is read and wins", () => {
  const r = judge(`const k = "${KEY}"; /* secret-allow-line aws-access-key -- fixture */ /* secret-deny-line */\n`);
  assert.ok(r.errors.some((e) => e.type === "finding"), JSON.stringify(r));
});

test("review #4: no directive message ever repeats what was written in a rule slot", () => {
  for (const d of [`// secret-allow-next-line ${KEY} -- typo`, `// secret-allow-next-line ${KEY.toLowerCase()} -- typo`, `// secret-allow-${KEY} x -- y`]) {
    const r = judge(`${d}\nx = 1;\n`);
    assert.ok(r.errors.length > 0, d);
    for (const e of r.errors) {
      assert.ok(!e.message.includes(KEY) && !e.message.includes(KEY.toLowerCase()), e.message);
    }
  }
});

test("review #5: deny restores findings the path hint demoted on an .example file", () => {
  const text = `// secret-deny-file -- keep the sample clean\nconst k = "${KEY}";\n`;
  const raw = scanText(defuse(text)).filter((f) => f.confidence === "high").map(({ line, rule, kind }) => ({ line, rule, kind }));
  const r = judgeFile({ text, path: "app.example", findings: [], unhintedFindings: raw, excluded: true });
  assert.deepEqual(r.errors.map((e) => e.type), ["finding"]);
});

test("review #6: a trailing comment right after code still opens a directive", () => {
  assert.deepEqual(kinds(judge(`const k = "${KEY}";// secret-deny-line\n`, { excluded: true, path: "tests/x.ts" })), ["finding"]);
  assert.deepEqual(judge(`const k = "${KEY}";// secret-allow-line aws-access-key -- fixture\n`).errors, []);
  assert.deepEqual(judge("see https://secret-allow.example.com/x\n").errors, []);
});

test("review #7: a malformed deny in an excluded file is reported, not dropped", () => {
  assert.deepEqual(kinds(judge("// secret-deny-file unexpected\nx = 1;\n", { excluded: true, path: "tests/x.ts" })), ["malformed"]);
  assert.deepEqual(judge(`const t = "// secret-deny-line";\n`, { excluded: true, path: "tests/x.ts" }), { errors: [], warnings: [] });
});

test("review #8: code after a block comment's closer is not its reason", () => {
  assert.deepEqual(kinds(judge(`const k = "${KEY}"; /* secret-allow-line aws-access-key -- */ let x = 1;\n`)), ["finding", "malformed"]);
});

test("review #9: secret-allow-file after code is not in the header", () => {
  assert.deepEqual(kinds(judge(`const k = "${KEY}";\n// secret-allow-file aws-access-key -- fixture\n`)), ["finding", "misplaced"]);
  assert.deepEqual(judge(`/*\n * licence\n */\n\n// secret-allow-file aws-access-key -- fixture\nconst k = "${KEY}";\n`).errors, []);
});
