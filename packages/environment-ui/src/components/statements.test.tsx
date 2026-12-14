import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CheckResult, EnvironmentRecord, RepositorySource } from "../contract.js";
import { setEnvironmentUiLanguage } from "../i18n/index.js";
import { NOW, record } from "../test/fixture.js";
import { EnvironmentCard } from "./EnvironmentCard.js";
import { failingChecks, repositoryText, Statements } from "./Statements.js";

afterEach(() => {
  cleanup();
  act(() => setEnvironmentUiLanguage("en"));
});

const AT = "2026-12-12T09:58:00Z";
const repo = (over: Partial<RepositorySource> = {}): RepositorySource => ({ repository: "web", path: "/work/shop-web/.worktrees/main", origin: "tree", head: "a1b2c3d4e5f6", dirty: false, role: "required", ...over });
const check = (over: Partial<CheckResult> = {}): CheckResult => ({ path: "/", required: true, ok: true, status: 200, detail: "200 with the expected text", ...over });

/** A record of contract 2: two trees, reachable, every check passed unless overridden. */
function said(over: Partial<EnvironmentRecord> = {}): EnvironmentRecord {
  return record({
    sources: { repositories: [repo({ repository: "api", path: "/work/shop-api", origin: "main", head: "0f9e8d7c6b5a", role: "dependency" }), repo({ dirty: true })], mounts: [], builds: [], plannedAt: AT },
    reachable: { ok: true, at: AT, detail: "every link and the gateway answered" },
    verified: { ok: true, at: AT, checks: [check()], detail: "1 required check(s) passed" },
    ...over,
  });
}

describe("the three statements", () => {
  it("say on the card where each tree came from, its short commit and uncommitted changes, reachable and verified", () => {
    render(<EnvironmentCard env={said()} now={NOW} />);
    expect(screen.getByTestId("env-sources").textContent).toBe("Sourcesapi: main checkout at 0f9e8d7 · web: this tree at a1b2c3d, uncommitted changes");
    expect(screen.getByTestId("env-reachable").textContent).toBe("ReachableYes");
    expect(screen.getByTestId("env-verified").textContent).toBe("VerifiedYes");
    expect(screen.queryByTestId("env-failed-check")).toBeNull();
  });

  it("names the broken link when it is not reachable", () => {
    render(<Statements env={said({ reachable: { ok: false, at: AT, detail: "broken: web → api" }, verified: { ok: false, at: AT, checks: [], detail: "not checked: the environment is not reachable" } })} />);
    expect(screen.getByTestId("env-reachable").textContent).toBe("ReachableNo — broken: web → api");
    expect(screen.getByTestId("env-verified").textContent).toBe("VerifiedNo — not checked: the environment is not reachable");
  });

  it("names the failing required check on the card, and every failing check in the detail view", () => {
    const checks = [check(), check({ path: "/admin", required: false, ok: false, status: 404, detail: "404" }), check({ path: "/api/health", ok: false, status: 200, detail: "200 without the expected text" })];
    const env = said({ verified: { ok: false, at: AT, checks, detail: "failed: /api/health (200 without the expected text)" } });
    const { rerender } = render(<EnvironmentCard env={env} now={NOW} />);
    expect(screen.getByTestId("env-verified").textContent).toBe("VerifiedNo — /api/health: 200 without the expected text and 1 more");
    expect(screen.queryByTestId("env-failed-check")).toBeNull();
    rerender(<EnvironmentCard env={env} now={NOW} detail />);
    const list = screen.getByRole("list", { name: "Failing checks" });
    expect(within(list).getAllByTestId("env-failed-check").map((li) => li.textContent)).toEqual(["/api/health — status 200 — 200 without the expected text", "/admin — status 404 — 404 (not required)"]);
    expect(screen.getAllByTestId("env-source").map((li) => li.textContent)).toEqual(["api: main checkout at 0f9e8d7 · dependency/work/shop-api", "web: this tree at a1b2c3d, uncommitted changes/work/shop-web/.worktrees/main"]);
    expect(screen.getByTestId("env-verified").textContent).toMatch(/ · at /);
  });

  it("says not checked when the manifest names no checks", () => {
    render(<EnvironmentCard env={said({ verified: null })} now={NOW} />);
    expect(screen.getByTestId("env-verified").textContent).toBe("VerifiedNot checked: the project names no checks");
  });

  it("shows nothing for a record of contract 1, and only what an older record carries", () => {
    const { rerender } = render(<EnvironmentCard env={record()} now={NOW} />);
    expect(screen.queryByTestId("env-statements")).toBeNull();
    rerender(<EnvironmentCard env={record({ reachable: { ok: true, at: AT, detail: "every link and the gateway answered" } })} now={NOW} />);
    expect(screen.getByTestId("env-reachable")).toBeTruthy();
    expect(screen.queryByTestId("env-sources")).toBeNull();
    expect(screen.queryByTestId("env-verified")).toBeNull();
  });

  it("says when a tree has no commit to read, and speaks German", () => {
    expect(repositoryText(repo({ head: null, dirty: null, origin: "flag" }))).toBe("web: chosen folder, no commit read");
    act(() => setEnvironmentUiLanguage("de"));
    render(<Statements env={said({ verified: null })} />);
    expect(screen.getByTestId("env-sources").textContent).toBe("Quellenapi: Haupt-Checkout auf 0f9e8d7 · web: dieser Baum auf a1b2c3d, nicht committete Änderungen");
    expect(screen.getByTestId("env-reachable").textContent).toBe("ErreichbarJa");
    expect(screen.getByTestId("env-verified").textContent).toBe("GeprüftNicht geprüft: das Projekt nennt keine Prüfungen");
  });

  it("orders the failing checks required first", () => {
    expect(failingChecks([check({ path: "/a", required: false, ok: false }), check({ path: "/b", ok: false }), check({ path: "/c" })]).map((c) => c.path)).toEqual(["/b", "/a"]);
  });
});
