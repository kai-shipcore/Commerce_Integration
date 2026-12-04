import { describe, expect, it } from "vitest";
import { containerCbmTotals } from "@/components/planning/dashboard/container-cbm-totals";

const rows = [
  { sku: "A", cbm_per_unit: 0.5, containers: { C1: { inbound_qty: 10, cbm_unit: 0.5 }, C2: { inbound_qty: 4 } } },
  { sku: "B", cbm_per_unit: 0.2, containers: { C1: { inbound_qty: 5, cbm_unit: 0.3 } } },
  { sku: "C", cbm_per_unit: 1, containers: {} },
];

describe("containerCbmTotals", () => {
  it("sums every row given, using the item's own CBM before the product's", () => {
    const totals = containerCbmTotals(rows, ["C1", "C2", "C3"], new Map(), new Map());
    expect(totals.get("C1")).toBeCloseTo(10 * 0.5 + 5 * 0.3);
    expect(totals.get("C2")).toBeCloseTo(4 * 0.5);
    expect(totals.get("C3")).toBe(0);
  });

  it("counts an unsaved quantity edit, including one that clears the cell", () => {
    const totals = containerCbmTotals(
      rows,
      ["C1"],
      new Map([
        ["A::C1", { inbound_qty: null }],
        ["C::C1", { inbound_qty: 3 }],
      ]),
      new Map(),
    );
    expect(totals.get("C1")).toBeCloseTo(5 * 0.3 + 3 * 1);
  });

  it("uses an edited product CBM where the item has none of its own", () => {
    const totals = containerCbmTotals(rows, ["C1", "C2"], new Map(), new Map([["A", 0.7], ["B", 9]]));
    expect(totals.get("C2")).toBeCloseTo(4 * 0.7);
    expect(totals.get("C1")).toBeCloseTo(10 * 0.5 + 5 * 0.3);
  });
});
