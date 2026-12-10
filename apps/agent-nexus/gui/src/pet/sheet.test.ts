import { describe, expect, it } from "vitest";
import { FRAME_H, FRAME_W, ONE_X_FRAME_H, ONE_X_FRAME_W, PET_SIZE_FACTOR, ROWS, petSheetGeometry, petSheetUrl, type PetSize } from "./model.js";

// The shipped files (1x copies present, decoded size, export bytes, pixel sameness) are
// checked by tests/pet-sheets.test.mjs at the repo root: gui/src may not import node: builtins.
const SIZES = Object.keys(PET_SIZE_FACTOR) as PetSize[];

describe("which sheet the app draws", () => {
  it("uses the 1x copy when present and the export otherwise", () => {
    expect(petSheetUrl("dev-bot", true)).toBe("./pets/dev-bot/spritesheet-1x.webp");
    expect(petSheetUrl("dev-bot", false)).toBe("./pets/dev-bot/spritesheet.webp");
  });
});

describe("geometry", () => {
  it("shows the same pixel size per frame at every size as the export did", () => {
    for (const size of SIZES) {
      const f = PET_SIZE_FACTOR[size];
      const g = petSheetGeometry(size);
      expect(g.frameW).toBeCloseTo(FRAME_W * f, 9);
      expect(g.frameH).toBeCloseTo(FRAME_H * f, 9);
      expect(g.sheetW).toBeCloseTo(FRAME_W * 8 * f, 9);
      expect(g.sheetH).toBeCloseTo(FRAME_H * 9 * f, 9);
      // the same displayed frame whichever source the sheet has: scale = shown / source frame
      expect(g.frameW / ONE_X_FRAME_W).toBeCloseTo(4 * f, 9);
      expect(g.frameH / ONE_X_FRAME_H).toBeCloseTo(4 * f, 9);
      for (const r of Object.values(ROWS)) {
        expect(g.rowY(r.row)).toBeCloseTo(-r.row * FRAME_H * f, 9);
        expect(g.endX(r.frames)).toBeCloseTo(-r.frames * FRAME_W * f, 9);
      }
    }
  });
});

