import { describe, it, expect } from "vitest";
import {
  defaultTargetTierSettings,
  formatSalesThreshold,
  lowestTierIndex,
  normalizeStoredAutoOrderTargets,
  salesTargetForAverage,
  tierIndexForAverage,
  withSavedPlan,
  withoutSavedPlan,
  type SalesTargetTier,
} from "@/lib/planning/auto-order-targets";

const tiers: SalesTargetTier[] = [
  { minSales: 0, targetDays: 0, backordersOnly: true },
  { minSales: 2, targetDays: 80 },
  { minSales: 0.02, targetDays: 60 },
];

describe("salesTargetForAverage", () => {
  it("reads the range with the highest minimum the average reaches", () => {
    expect(salesTargetForAverage(3, tiers)).toEqual({ targetDays: 80, backordersOnly: false });
    expect(salesTargetForAverage(0.5, tiers)).toEqual({ targetDays: 60, backordersOnly: false });
    expect(tierIndexForAverage(0.02, tiers)).toBe(2);
  });

  it("allows a target of 0 days and back orders only on the lowest range", () => {
    expect(salesTargetForAverage(0.01, tiers)).toEqual({ targetDays: 0, backordersOnly: true });
    expect(lowestTierIndex(tiers)).toBe(0);
  });

  it("ignores back orders only on a range that is not the lowest", () => {
    const moved: SalesTargetTier[] = [{ minSales: 1, targetDays: 30, backordersOnly: true }, { minSales: 0, targetDays: 10 }];
    expect(salesTargetForAverage(5, moved)).toEqual({ targetDays: 30, backordersOnly: false });
  });

  it("orders nothing when no range applies", () => {
    expect(Number.isNaN(salesTargetForAverage(0.5, [{ minSales: 1, targetDays: 30 }]).targetDays)).toBe(true);
  });
});

describe("stored settings", () => {
  it("falls back to the defaults for anything unreadable", () => {
    const defaults = defaultTargetTierSettings();
    expect(normalizeStoredAutoOrderTargets(null)).toEqual({ settings: defaults, plans: [] });
    const stored = normalizeStoredAutoOrderTargets({
      settings: { cc_15: [{ minSales: 0, targetDays: 0, backordersOnly: true }, { minSales: "x", targetDays: 5 }], fm_set: "bad" },
      plans: [{ name: " Spring ", settings: {} }, { name: "", settings: {} }, { name: "Spring", settings: {} }],
    });
    expect(stored.settings.cc_15).toEqual([{ minSales: 0, targetDays: 0, backordersOnly: true }]);
    expect(stored.settings.fm_set).toEqual(defaults.fm_set);
    expect(stored.plans.map((plan) => plan.name)).toEqual(["Spring"]);
  });

  it("saves, replaces and deletes a plan by name", () => {
    let stored = normalizeStoredAutoOrderTargets(null);
    stored = withSavedPlan(stored, "A");
    stored = { ...stored, settings: { ...stored.settings, other: [{ minSales: 0, targetDays: 45 }] } };
    stored = withSavedPlan(withSavedPlan(stored, "B"), "A");
    expect(stored.plans.map((plan) => plan.name)).toEqual(["B", "A"]);
    expect(stored.plans[1].settings.other).toEqual([{ minSales: 0, targetDays: 45 }]);
    expect(withoutSavedPlan(stored, "B").plans.map((plan) => plan.name)).toEqual(["A"]);
    expect(withSavedPlan(stored, "  ")).toBe(stored);
  });
});

describe("formatSalesThreshold", () => {
  it("keeps two decimals, so 0.02 and 0.05 do not read as 0 and 0.1", () => {
    expect(formatSalesThreshold(0.02)).toBe("0.02");
    expect(formatSalesThreshold(0.05)).toBe("0.05");
    expect(formatSalesThreshold(2)).toBe("2");
    expect(formatSalesThreshold(0.5)).toBe("0.5");
  });
});
