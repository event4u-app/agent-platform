import { describe, expect, it } from "vitest";
import { parseVoiceEvent, encodeVoiceCommand } from "./protocol";

const raw = import.meta.glob("../../../tests/fixtures/voice/*.json", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const bad = import.meta.glob("../../../tests/fixtures/voice/invalid/*.json", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const lines = (m: Record<string, string>) => Object.entries(m).map(([f, s]) => [f, s.replace(/\r?\n$/, "")] as const);

describe("voice protocol mirror reads the shared fixtures", () => {
  it("finds the fixtures", () => {
    expect(lines(raw).length).toBeGreaterThanOrEqual(7);
    expect(lines(bad).length).toBeGreaterThanOrEqual(4);
  });
  it.each(lines(raw))("%s parses", (_f, line) => {
    expect(parseVoiceEvent(line)).not.toHaveProperty("error");
  });
  it.each(lines(bad))("%s is refused", (_f, line) => {
    expect(parseVoiceEvent(line)).toHaveProperty("error");
  });
  it("encodes a command to one line", () => {
    expect(encodeVoiceCommand({ cmd: "mute", on: true })).toBe('{"cmd":"mute","on":true}');
  });
  it("refuses a vocab name over 128 characters", () => {
    expect(() => encodeVoiceCommand({ cmd: "vocab", names: ["n".repeat(128)] })).not.toThrow();
    expect(() => encodeVoiceCommand({ cmd: "vocab", names: ["n".repeat(129)] })).toThrow();
  });
});
