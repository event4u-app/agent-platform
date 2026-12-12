import { describe, expect, it } from "vitest";
import { BROAD_WARNING, RULE_GROUPS, broadAllowed, broadRule, groupToggle, hookSummary, otherValues, parseClaudeSettings, ruleGroups, validRule } from "./claude-settings.js";

describe("claude settings model", () => {
  it("parses the CLI status defensively", () => {
    const s = parseClaudeSettings({ file: "/f", exists: true, settings: { a: 1 }, withheld: ["x", 2], profiles: [{ name: "w", state: "weird", extras: ["k"] }, null] });
    expect(s).toEqual({ file: "/f", exists: true, valid: true, settings: { a: 1 }, withheld: ["x"], profiles: [{ name: "w", state: "invalid", extras: ["k"] }] });
    expect(parseClaudeSettings(null).profiles).toEqual([]);
  });

  it("ruleGroups marks catalog rules and collects the rest under other", () => {
    const allow = [RULE_GROUPS[0]!.rules[0]!, "Bash(make *)"];
    const groups = ruleGroups(allow);
    expect(groups[0]!.on).toBe(1);
    expect(groups.find((g) => g.id === "other")!.rules).toEqual([{ rule: "Bash(make *)", on: true }]);
    expect(ruleGroups([]).some((g) => g.id === "other")).toBe(false);
    const total = RULE_GROUPS.reduce((n, g) => n + g.rules.length, 0);
    expect(groups.filter((g) => g.id !== "other").reduce((n, g) => n + g.rules.length, 0)).toBe(total);
  });

  it("groupToggle sends only the rules whose state changes", () => {
    const g = ruleGroups(["Bash(npm *)"]).find((x) => x.id === "js")!;
    expect(groupToggle(g, true)).toEqual(g.rules.filter((r) => r.rule !== "Bash(npm *)").map((r) => r.rule));
    expect(groupToggle(g, false)).toEqual(["Bash(npm *)"]);
  });

  it("validRule accepts Tool and Tool(spec), nothing multi-line or loose", () => {
    for (const ok of ["Read", "Bash(git *)", "WebFetch(domain:example.com)", "mcp__srv__tool"]) expect(validRule(ok)).toBe(true);
    for (const bad of ["", "not a rule", "Bash(", "Bash(x)\nRead", "(x)"]) expect(validRule(bad)).toBe(false);
  });

  it("broadRule names what a rule allows when it covers its whole tool; scoped rules pass", () => {
    expect(broadRule("Bash(*)")).toEqual({ rule: "Bash(*)", tool: "Bash", kind: "shell" });
    expect(broadRule("Edit(//**)")?.kind).toBe("write");
    expect(broadRule("Read(//**)")?.kind).toBe("read");
    expect(broadRule("WebFetch")?.kind).toBe("web");
    expect(broadRule("mcp__github")).toEqual({ rule: "mcp__github", tool: "mcp__github", kind: "any" });
    expect(broadRule("WebSearch")?.kind).toBe("search");
    expect(broadRule("PowerShell")?.kind).toBe("shell");
    expect(broadRule("mcp__github__*")?.kind).toBe("any");
    for (const narrow of ["Bash(make *)", "Bash(git *)", "Edit(src/**)", "Edit(**)", "Read(**)", "Read(~/**)", "mcp__github(*)", "WebFetch(domain:example.com)", "not a rule"]) expect(broadRule(narrow)).toBeNull();
  });

  it("broadRule treats names of inherited Object properties as an ordinary tool", () => {
    for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(broadRule(name)).toEqual({ rule: name, tool: name, kind: "any" });
      expect(BROAD_WARNING[broadRule(name)!.kind]).toBe("settings.claude.rules.broad.any");
    }
  });

  it("the app's own read catalog raises no warning: Read(**) is scoped to the current directory", () => {
    const read = RULE_GROUPS.find((g) => g.rules.includes("Read(**)"));
    expect(read).toBeTruthy();
    expect(broadAllowed(read!.rules)).toEqual([]);
  });

  it("broadAllowed lists the broad rules among the allowed ones, in file order", () => {
    expect(broadAllowed(["Bash(git *)", "Bash(*)", "Edit"]).map((b) => [b.rule, b.kind])).toEqual([["Bash(*)", "shell"], ["Edit", "write"]]);
    expect(broadAllowed(["Bash(git *)"])).toEqual([]);
  });

  it("hookSummary counts commands per event; otherValues lists the rest compactly", () => {
    expect(hookSummary({ hooks: { Stop: [{ hooks: [{}, {}] }, { hooks: [{}] }], Bad: "x" } })).toEqual([{ event: "Stop", commands: 3 }, { event: "Bad", commands: 0 }]);
    const long = "x".repeat(200);
    const v = otherValues({ env: {}, theme: "dark", note: long });
    expect(v.map((x) => x.key)).toEqual(["theme", "note"]);
    expect(v[1]!.preview.length).toBe(80);
  });
});
