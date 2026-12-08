/** The embed renders the English reference boards, and its steps find controls by their English names,
 *  so a mount pins the window to English without storing a preference. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { getLang, setLangForTests } from "../../i18n/index.js";
import { getLanguagePref } from "../../settings-store.js";

vi.mock("./scene.js", () => ({ Scene: () => null }));
const { mount } = await import("./embed.js");

afterEach(() => setLangForTests("en"));

describe("design embed language", () => {
  it("pins English on mount and leaves the stored preference alone", () => {
    setLangForTests("de");
    const before = getLanguagePref();
    const el = document.createElement("div");
    document.body.appendChild(el);
    const stop = mount(el, { view: "main" });
    expect(getLang()).toBe("en");
    expect(getLanguagePref()).toBe(before);
    stop();
    el.remove();
  });
});
