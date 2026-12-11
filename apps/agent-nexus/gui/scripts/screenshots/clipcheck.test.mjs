// The verdict of v3-clipcheck.mjs: a language fails on what the English frame does not have.
//   node --test scripts/screenshots/clipcheck.test.mjs      (from gui/)

import assert from "node:assert/strict";
import { test } from "node:test";

import { judge } from "./v3-clipcheck.mjs";

const report = {
  "en-640x480-session": ['page scrolls: 1027×520 @ window', 'overlaps: "Session" × "Where" @ div0>th0 × div0>th1'],
  "de-640x480-session": ['page scrolls: 1027×520 @ window', 'overlaps: "Sitzung" × "Wo" @ div0>th0 × div0>th1'],
  "en-1440x900-new": [],
  "de-1440x900-new": ['label wrapped: <span> "Berater-Modell" @ div0>span0'],
  "en-1440x900-palette": [],
  "de-1440x900-palette": ["control not found: palette"],
  "de-640x480-errors": ["page error: boom"],
};

test("a finding English has at the same place is shared, not German's", () => {
  const v = judge(report, "en");
  assert.deepEqual(v.shared["de-640x480-session"], ['page scrolls: 1027×520 @ window', 'overlaps: "Sitzung" × "Wo" @ div0>th0 × div0>th1']);
  assert.equal(v.failing["de-640x480-session"], undefined);
});

test("a finding only German has fails the run", () => {
  assert.deepEqual(judge(report, "en").failing["de-1440x900-new"], ['label wrapped: <span> "Berater-Modell" @ div0>span0']);
});

test("a missing control or a page error fails whatever the baseline holds", () => {
  const v = judge(report, "en");
  assert.deepEqual(v.failing["de-1440x900-palette"], ["control not found: palette"]);
  assert.deepEqual(v.failing["de-640x480-errors"], ["page error: boom"]);
});

test("the baseline's own findings are reported, and fail only when strict", () => {
  assert.equal(judge(report, "en").failing["en-640x480-session"], undefined);
  assert.equal(judge(report, "en").shared["en-640x480-session"].length, 2);
  assert.equal(judge(report, "en", true).failing["en-640x480-session"].length, 2);
  assert.equal(judge(report, "en", true).failing["de-640x480-session"].length, 2);
});

test("with no baseline frame every finding fails", () => {
  assert.equal(judge({ "de-640x480-tray360": ["page scrolls: 1×2 @ window"] }, "en").failing["de-640x480-tray360"].length, 1);
});

test("a frame English has and German lacks fails, and so does the reverse", () => {
  const v = judge({ "en-640x480-settings4": [], "de-640x480-settings5": [] }, "en");
  assert.deepEqual(v.failing["de-640x480-settings4"], ["frame missing: en has it, de does not"]);
  assert.deepEqual(v.failing["de-640x480-settings5"], ["frame missing: de has it, en does not"]);
});

test("a page that scrolls sideways in German only is not hidden by English scrolling down", () => {
  const v = judge({ "en-640x480-new": ["page scrolls down: 482 @ window"], "de-640x480-new": ["page scrolls sideways: 940 @ window", "page scrolls down: 482 @ window"] }, "en");
  assert.deepEqual(v.failing["de-640x480-new"], ["page scrolls sideways: 940 @ window"]);
});

test("a click the walk could not make fails in every language", () => {
  assert.deepEqual(judge({ "en-640x480-settings": ["click failed: settings"], "de-640x480-settings": ["click failed: settings"] }, "en").failing["en-640x480-settings"], ["click failed: settings"]);
});

test("the same text English has under another path is shared: data reads the same in both languages", () => {
  const v = judge({ "en-640x480-left4": ['runs past a clipping edge: <span> "94%" @ div0>span3'], "de-640x480-left4": ['runs past a clipping edge: <span> "94%" @ div1>span3', 'runs past a clipping edge: <span> "Fenster" @ div1>span4'] }, "en");
  assert.deepEqual(v.failing["de-640x480-left4"], ['runs past a clipping edge: <span> "Fenster" @ div1>span4']);
});
