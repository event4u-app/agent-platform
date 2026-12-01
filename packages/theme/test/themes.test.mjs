// Themes as data: every theme sets the same roles, the status roles keep their
// meaning, and every text role reads on every surface role (WCAG AA, 4.5:1 for
// body text) in light and dark, apart from the known exceptions below.
import assert from "node:assert/strict";
import { test } from "node:test";
import { contrastFailures, defineTheme, loadTokens, ROLES, SURFACE_ROLES, TEXT_ROLES, textContrast, themeProblems, themesFromTokens } from "../src/index.mjs";

const doc = loadTokens();
const themes = themesFromTokens(doc);
const byName = Object.fromEntries(themes.map((t) => [t.name, t]));

// Pairs below AA in the token source as it is, measured, not changed here.
// text-subtle is the de-emphasised hint text (placeholders, timestamps) and was
// never part of agent-config's AA guarantee (tokens/s0.1-contrast-verdict.md
// covers text, text-muted and the accent family). A ratio that moves fails the
// test, so the list cannot go stale silently.
const KNOWN_EXCEPTIONS = [
  { theme: "dark", text: "text-subtle", surface: "bg", ratio: 4.09 },
  { theme: "dark", text: "text-subtle", surface: "surface", ratio: 3.89 },
  { theme: "dark", text: "text-subtle", surface: "surface-alt", ratio: 3.57 },
  { theme: "dark", text: "text-subtle", surface: "surface-hover", ratio: 3.37 },
  { theme: "dark", text: "text-subtle", surface: "sidebar", ratio: 3.25 },
  { theme: "light", text: "text-subtle", surface: "bg", ratio: 3.67 },
  { theme: "light", text: "text-subtle", surface: "surface", ratio: 3.93 },
  { theme: "light", text: "text-subtle", surface: "surface-alt", ratio: 3.51 },
  { theme: "light", text: "text-subtle", surface: "surface-hover", ratio: 3.27 },
  { theme: "light", text: "text-subtle", surface: "sidebar", ratio: 3.51 },
];
const key = (r) => `${r.theme} ${r.text} on ${r.surface}`;

test("light and dark are data and both hold the role contract", () => {
  assert.deepEqual(themes.map((t) => t.name), ["dark", "light"]);
  for (const t of themes) {
    assert.deepEqual(themeProblems(t), []);
    assert.deepEqual(Object.keys(t.roles).sort(), [...ROLES].sort(), `${t.name} sets exactly the contract's roles`);
  }
});

test("a theme missing a role is rejected", () => {
  for (const role of ROLES) {
    const roles = { ...byName.dark.roles };
    delete roles[role];
    assert.throws(() => defineTheme({ name: "partial", scheme: "dark", roles }), new RegExp(`missing role ${role}\\b`));
  }
});

test("a theme with an unknown role or a non-colour value is rejected", () => {
  assert.throws(() => defineTheme({ ...byName.dark, roles: { ...byName.dark.roles, glow: "#ffffff" } }), /unknown role glow/);
  assert.throws(() => defineTheme({ ...byName.dark, roles: { ...byName.dark.roles, text: "white" } }), /text is not a colour/);
  assert.throws(() => defineTheme({ ...byName.dark, scheme: "dim" }), /scheme must be dark or light/);
});

test("info stays blue, warning orange, error red: a theme that swaps them is rejected", () => {
  const swaps = [
    ["info", "#f87171", /info \(info\) must stay blue/],
    ["warning", "#38bdf8", /warning \(warning\) must stay orange/],
    ["danger", "#fbbf24", /danger \(error\) must stay red/],
    ["success", "#f87171", /success \(success\) must stay green/],
    ["danger-soft", "rgba(56, 189, 248, 0.13)", /danger-soft \(error\) must stay red/],
  ];
  for (const [role, value, message] of swaps) {
    for (const t of themes) {
      assert.throws(() => defineTheme({ ...t, roles: { ...t.roles, [role]: value } }), message, `${t.name} ${role}`);
    }
  }
});

test("each text role on each surface role clears AA in light and dark, known exceptions aside", () => {
  const rows = themes.flatMap(textContrast);
  assert.equal(rows.length, themes.length * TEXT_ROLES.length * SURFACE_ROLES.length);
  const failing = rows.filter((r) => !r.ok).map((r) => ({ theme: r.theme, text: r.text, surface: r.surface, ratio: r.ratio }));
  assert.deepEqual(failing.map(key).sort(), KNOWN_EXCEPTIONS.map(key).sort(), "a pair below 4.5:1 that is not a known exception, or a known exception that now passes");
  assert.deepEqual(failing.sort((a, b) => key(a).localeCompare(key(b))), [...KNOWN_EXCEPTIONS].sort((a, b) => key(a).localeCompare(key(b))), "a known exception's measured ratio moved");
});

test("body text clears AA on every surface in both themes, without exception", () => {
  for (const r of themes.flatMap(textContrast).filter((r) => r.text === "text")) assert.ok(r.ok, `${key(r)}: ${r.ratio}`);
});

test("the contrast check catches a token change that breaks AA", () => {
  assert.deepEqual(contrastFailures(doc), []);
  const broken = structuredClone(doc);
  broken.color.light["text-muted"].$value = "#a2a5ad";
  assert.ok(contrastFailures(broken).some((c) => c.label === "light: muted text on surface"));
  const dim = { ...byName.light, roles: { ...byName.light.roles, text: "#a2a5ad" } };
  assert.ok(textContrast(defineTheme(dim)).some((r) => r.text === "text" && !r.ok));
});
