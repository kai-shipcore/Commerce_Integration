import { describe, expect, it } from "vitest";
import {
  isInProductionLabel,
  lifecycleMarkLabel,
  parseSalesStatusLabel,
  productionStatusLabel,
  salesStatusLabel,
} from "@/lib/planning/sku-status-terms";

describe("Workbench's words for a SKU's status", () => {
  it("reads the stored status and mark as Production Status and Sales Status", () => {
    expect([productionStatusLabel("active", null), salesStatusLabel("active")]).toEqual(["In Production", "Sellable"]);
    expect([productionStatusLabel("active", "Hold"), salesStatusLabel("active")]).toEqual(["On Hold", "Sellable"]);
    expect([productionStatusLabel("active", "Discontinued"), salesStatusLabel("active")]).toEqual(["Discontinued", "Sellable"]);
  });

  it("reads an inactive SKU as Discontinued and Blocked, whatever mark it keeps", () => {
    for (const mark of [null, "Hold", "Discontinued", "SWC"]) {
      expect([productionStatusLabel("inactive", mark), salesStatusLabel("inactive")]).toEqual(["Discontinued", "Blocked"]);
    }
  });

  it("reads a stored TBD as Discontinued", () => {
    expect(lifecycleMarkLabel("TBD")).toBe("Discontinued");
    expect(productionStatusLabel("active", "TBD")).toBe("Discontinued");
  });

  it("reads a class in the mark column as no mark", () => {
    for (const mark of ["SWC", "Part", "Original", "", undefined]) {
      expect(lifecycleMarkLabel(mark)).toBe("In Production");
    }
  });

  it("parses a typed Sales Status, in Workbench's words or the old ones", () => {
    expect(parseSalesStatusLabel("Sellable")).toBe("active");
    expect(parseSalesStatusLabel(" blocked ")).toBe("inactive");
    expect(parseSalesStatusLabel("active")).toBe("active");
    expect(parseSalesStatusLabel("Inactive")).toBe("inactive");
    expect(parseSalesStatusLabel("Hold")).toBeUndefined();
    expect(parseSalesStatusLabel("")).toBeUndefined();
  });

  it("knows a cell that says In Production", () => {
    expect(isInProductionLabel("In Production")).toBe(true);
    expect(isInProductionLabel("in_production")).toBe(true);
    expect(isInProductionLabel("On Hold")).toBe(false);
    expect(isInProductionLabel(null)).toBe(false);
  });
});
