import { describe, expect, it } from "vitest";
import { SAMPLE_LIMIT, compareStock } from "@/lib/workbench-stock/comparison";

const row = (master_sku: string, total_stock: number, extra: Record<string, number> = {}) => ({
  master_sku,
  total_stock,
  back: 0,
  west_available_stock: total_stock,
  east_available_stock: 0,
  ...extra,
});

describe("compareStock", () => {
  it("counts nothing when both sides say the same", () => {
    const result = compareStock([row("CC-A", 5), row("CC-B", 0)], [row("CC-A", 5), row("CC-B", 0)]);
    expect(result).toMatchObject({
      feedSkus: 2, workbenchSkus: 2, sharedSkus: 2,
      stockDiffering: 0, stockUnits: 0, availableDiffering: 0, backDiffering: 0,
      feedOnlySkus: 0, workbenchOnlySkus: 0,
    });
    expect(result.differences).toEqual([]);
  });

  it("counts stock, available and back order each on its own", () => {
    const result = compareStock(
      [row("CC-A", 10), row("CC-B", 4, { back: -3 }), row("CC-C", 7, { west_available_stock: 5, east_available_stock: 1 })],
      [row("CC-A", 13, { west_available_stock: 10 }), row("CC-B", 4, { back: -5 }), row("CC-C", 7, { west_available_stock: 5, east_available_stock: 0 })],
    );
    expect(result).toMatchObject({
      sharedSkus: 3,
      stockDiffering: 1, stockUnits: 3,
      availableDiffering: 1, availableUnits: 1,
      backDiffering: 1, backUnits: 2,
    });
    expect(result.differences.map((d) => d.sku)).toEqual(["CC-A", "CC-B", "CC-C"]);
    expect(result.differences[0]).toEqual({
      sku: "CC-A", feedStock: 10, workbenchStock: 13, feedAvailable: 10, workbenchAvailable: 10, feedBack: 0, workbenchBack: 0,
    });
  });

  it("lists the stock only one side has, largest first, and leaves out a SKU holding nothing", () => {
    const result = compareStock(
      [row("CC-A", 1), row("cablelock", 203), row("CL-GB", 597), row("EMPTY", 0)],
      [row("CC-A", 1), row("CA-NEW", 12)],
    );
    expect(result).toMatchObject({
      feedOnlySkus: 3, feedOnlyWithStock: 2, feedOnlyUnits: 800,
      workbenchOnlySkus: 1, workbenchOnlyWithStock: 1, workbenchOnlyUnits: 12,
    });
    expect(result.feedOnly).toEqual([
      { sku: "CL-GB", stock: 597, back: 0 },
      { sku: "cablelock", stock: 203, back: 0 },
    ]);
  });

  it("matches a SKU whatever its letter case, and names it as Workbench spells it", () => {
    const result = compareStock([row("SEAT COVER BOX - BLACK", 3)], [row("Seat Cover Box - Black", 4)]);
    expect(result).toMatchObject({ sharedSkus: 1, stockDiffering: 1, feedOnlySkus: 0, workbenchOnlySkus: 0 });
    expect(result.differences[0].sku).toBe("Seat Cover Box - Black");
  });

  it("reads a missing or text quantity as a number", () => {
    const result = compareStock(
      [{ master_sku: "CC-A", total_stock: "8", back: null }],
      [{ master_sku: "CC-A", total_stock: 8 }],
    );
    expect(result.stockDiffering).toBe(0);
    expect(result.backDiffering).toBe(0);
  });

  it("keeps every difference in the counts and cuts the list", () => {
    const feed = Array.from({ length: SAMPLE_LIMIT + 5 }, (_, i) => row(`CC-${i}`, 0));
    const workbench = Array.from({ length: SAMPLE_LIMIT + 5 }, (_, i) => row(`CC-${i}`, i + 1));
    const result = compareStock(feed, workbench);
    expect(result.stockDiffering).toBe(SAMPLE_LIMIT + 5);
    expect(result.differences).toHaveLength(SAMPLE_LIMIT);
    expect(result.differences[0].sku).toBe(`CC-${SAMPLE_LIMIT + 4}`);
  });
});
