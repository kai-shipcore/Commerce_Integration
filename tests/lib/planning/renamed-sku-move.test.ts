import { describe, expect, it } from "vitest";
import { rewriteRenamedSkus } from "@/lib/planning/renamed-sku-move";

const aliases = new Map([["CA-FM-80-FM15069", "CA-FM-80-FS-15069-BK-1TO"]]);

describe("rewriteRenamedSkus", () => {
  it("rewrites the SKU part of keys and strings and keeps the rest", () => {
    expect(rewriteRenamedSkus({
      colors: { "CA-FM-80-FM15069::FM05-CA-FLOOR::inb_qty": "#fff" },
      rules: [{ range: { cellKeys: ["CA-FM-80-FM15069::sku"] } }],
      heights: { "CA-FM-80-FM15069": 30 },
    }, aliases)).toEqual({
      colors: { "CA-FM-80-FS-15069-BK-1TO::FM05-CA-FLOOR::inb_qty": "#fff" },
      rules: [{ range: { cellKeys: ["CA-FM-80-FS-15069-BK-1TO::sku"] } }],
      heights: { "CA-FM-80-FS-15069-BK-1TO": 30 },
    });
  });

  it("does not touch a longer code that starts with a renamed one, or other values", () => {
    const value = { "CA-FM-80-FM15069-C": 1, n: null, on: true };
    expect(rewriteRenamedSkus(value, aliases)).toEqual(value);
  });

  it("keeps what the current code already has", () => {
    expect(rewriteRenamedSkus({ "CA-FM-80-FS-15069-BK-1TO": 2, "CA-FM-80-FM15069": 1 }, aliases))
      .toEqual({ "CA-FM-80-FS-15069-BK-1TO": 2 });
  });
});
