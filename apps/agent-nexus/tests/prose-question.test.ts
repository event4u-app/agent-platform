import { test } from "node:test";
import assert from "node:assert/strict";

import { proseQuestionIn } from "../src/prose-question.js";

const user = (text: string) => JSON.stringify({ type: "user", uuid: "u1", message: { role: "user", content: text } });
const said = (text: string, uuid = "a1") => JSON.stringify({ type: "assistant", uuid, message: { role: "assistant", content: [{ type: "text", text }], stop_reason: "end_turn" } });
const tool = () => JSON.stringify({ type: "assistant", uuid: "t1", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: {} }] } });
const tail = (...lines: string[]) => lines.join("\n") + "\n";

test("a turn that ends on options and a recommendation asks the user", () => {
  const text = "Beides ist committet.\n\n1. Bereinigen: …\n2. So lassen: …\n\nEmpfehlung: 1. Die Commits sind nicht gepusht.";
  assert.equal(proseQuestionIn(tail(user("go"), said(text, "a7"))), "a7");
  assert.equal(proseQuestionIn(tail(user("go"), said("Options:\n1. A\n2. B\n\nRecommendation: 2"))), "a1");
});

test("a turn that ends on a question asks the user", () => {
  assert.equal(proseQuestionIn(tail(user("go"), said("I found two folders. Which one should I use?"))), "a1");
});

test("a finished turn that only reports asks nothing", () => {
  assert.equal(proseQuestionIn(tail(user("go"), said("Done: the tests pass and the fix is in."))), null);
  // A question quoted mid-text is not the turn's ending.
  assert.equal(proseQuestionIn(tail(user("go"), said("You asked why it failed? The cache was stale. Fixed now."))), null);
});

test("a turn still running (a tool call last) or already answered asks nothing", () => {
  assert.equal(proseQuestionIn(tail(user("go"), said("Which one?"), tool())), null);
  assert.equal(proseQuestionIn(tail(said("Which one?"), user("the first"))), null);
});
