import { describe, it, expect } from "vitest";
import { orderUnitsFor, planTargetOrders, targetOrderQty, type TargetOrderCandidate } from "@/lib/planning/target-order-plan";

function sku(key: string, overrides: Partial<TargetOrderCandidate> = {}): TargetOrderCandidate {
  return {
    key,
    adjDaily: 10,
    targetDays: 60,
    backorder: 0,
    remainingAtArrival: 0,
    moq: 1,
    step: 1,
    cbmUnit: 0.1,
    ...overrides,
  };
}

describe("targetOrderQty", () => {
  it("orders the target-day need net of stock at arrival, rounded to MOQ and order multiple", () => {
    expect(targetOrderQty(sku("A", { remainingAtArrival: 100 }))).toBe(500);
    expect(targetOrderQty(sku("A", { adjDaily: 0.1, targetDays: 10, moq: 50 }))).toBe(50);
    expect(targetOrderQty(sku("A", { adjDaily: 1, targetDays: 33, step: 10 }))).toBe(40);
  });

  it("orders nothing without a positive need or target", () => {
    expect(targetOrderQty(sku("A", { remainingAtArrival: 1000 }))).toBe(0);
    expect(targetOrderQty(sku("A", { targetDays: 0 }))).toBe(0);
    expect(targetOrderQty(sku("A", { targetDays: Number.NaN }))).toBe(0);
    expect(targetOrderQty(sku("A", { targetDays: -1, backorder: 5 }))).toBe(0);
  });

  it("covers back orders alone at a target of 0 days", () => {
    expect(targetOrderQty(sku("A", { targetDays: 0, backorder: 7 }))).toBe(7);
  });

  it("orders the sales expected before arrival on top, when they outrun the stock", () => {
    // 0.22 a day, 90-day target = 20. Nine more units sell before the
    // container lands than there is stock for: the grid takes those out of
    // the container, so 20 alone would leave 11 (50 days), not 90.
    expect(targetOrderQty(sku("A", { adjDaily: 0.22, targetDays: 90, remainingAtArrival: -9 }))).toBe(29);
  });
});

describe("planTargetOrders", () => {
  it("keeps full target quantities when there is no limit or they fit", () => {
    const candidates = [sku("A"), sku("B")];
    for (const capacity of [null, 1000]) {
      const plan = planTargetOrders(candidates, capacity);
      expect(plan.targetScale).toBe(1);
      expect([...plan.qtyByKey.values()]).toEqual([600, 600]);
    }
  });

  it("spreads a short capacity across every SKU instead of filling the first ones", () => {
    // 5 SKUs × 600 units × 0.1 CBM = 300 CBM needed, only 150 available.
    const candidates = ["A", "B", "C", "D", "E"].map((key) => sku(key));
    const plan = planTargetOrders(candidates, 150);
    const quantities = [...plan.qtyByKey.values()];

    expect(plan.required.cbm).toBeCloseTo(300);
    expect(plan.targetScale).toBeCloseTo(0.5, 2);
    expect(quantities.every((qty) => qty > 0)).toBe(true);
    expect(new Set(quantities).size).toBe(1);
    const cbm = quantities.reduce((sum, qty) => sum + qty * 0.1, 0);
    expect(cbm).toBeLessThanOrEqual(150 + 1e-9);
    expect(cbm).toBeGreaterThan(149);
  });

  it("scales target days, not quantities, so SKUs keep proportional coverage", () => {
    const plan = planTargetOrders([sku("FAST", { adjDaily: 20 }), sku("SLOW", { adjDaily: 5 })], 75);
    // Required: 1200 + 300 units = 150 CBM. Half the target days fit.
    expect(plan.qtyByKey.get("FAST")).toBe(600);
    expect(plan.qtyByKey.get("SLOW")).toBe(150);
  });

  it("never exceeds capacity, even when back orders alone overflow it", () => {
    const candidates = [sku("A", { backorder: 800 }), sku("B", { backorder: 800 })];
    const plan = planTargetOrders(candidates, 100);
    const cbm = [...plan.qtyByKey.values()].reduce((sum, qty) => sum + qty * 0.1, 0);
    expect(plan.targetScale).toBe(0);
    expect(cbm).toBeLessThanOrEqual(100 + 1e-9);
  });

  it("rounds the needs of a short plan to the nearest MOQ, instead of spending the container on rounded-up slow sellers", () => {
    // 100 empty SKUs with MOQ 50 at 0.1 CBM. Rounded up to MOQ, any positive
    // target puts all of them in at 500 CBM against 80 available, which used
    // to collapse the scale to 0 and hand out MOQs only.
    const candidates = Array.from({ length: 100 }, (_, i) =>
      sku(`S${i}`, { adjDaily: 0.1 + i * 0.01, targetDays: 90, moq: 50 }));
    const plan = planTargetOrders(candidates, 80);
    const quantities = candidates.map((candidate) => plan.qtyByKey.get(candidate.key) ?? 0);
    const cbm = quantities.reduce((sum, qty) => sum + qty * 0.1, 0);

    expect(plan.targetScale).toBeGreaterThan(0.2);
    expect(cbm).toBeLessThanOrEqual(80 + 1e-9);
    expect(cbm).toBeGreaterThan(70);
    expect(quantities.filter((qty) => qty > 0).every((qty) => qty >= 50)).toBe(true);
    // The fastest sellers are in; the slow half gets nothing.
    expect(quantities[99]).toBeGreaterThanOrEqual(50);
    expect(quantities.slice(0, 50).every((qty) => qty === 0)).toBe(true);
  });

  it("orders the MOQ for a lowered need of at least half of it, and says why the others are short", () => {
    // Video case: out of stock, 0.2 a day, 60-day target, MOQ 9. At about half
    // the target the need is 6: it used to get nothing while FAST was filled.
    const plan = planTargetOrders([
      sku("FAST", { adjDaily: 5, targetDays: 60, moq: 9, cbmUnit: 0.03 }),   // 300 units, 9 CBM
      sku("MID", { adjDaily: 0.2, targetDays: 60, moq: 9, cbmUnit: 0.03 }),  // 12 units
      sku("SLOW", { adjDaily: 0.05, targetDays: 60, moq: 9, cbmUnit: 0.03 }), // 3 units
    ], 5);
    expect(plan.qtyByKey.get("MID")).toBe(9);
    expect(plan.qtyByKey.get("SLOW")).toBe(0);
    expect(plan.qtyByKey.get("FAST")).toBeGreaterThan(9);
    expect(plan.qtyByKey.get("FAST")).toBeLessThan(300);
    expect(plan.shortfallByKey.get("FAST")).toBe("capacity_reduced");
    expect(plan.shortfallByKey.get("SLOW")).toBe("below_moq");
    expect(plan.shortfallByKey.has("MID")).toBe(true);
  });

  it("tells a SKU already at the lowered target from one skipped for its MOQ", () => {
    const plan = planTargetOrders([
      sku("FAST", { adjDaily: 10, targetDays: 60 }),                         // 600 units, 60 CBM
      sku("STOCKED", { adjDaily: 1, targetDays: 60, remainingAtArrival: 50 }), // 10 short of 60 days
    ], 20);
    expect(plan.qtyByKey.get("STOCKED")).toBe(0);
    expect(plan.shortfallByKey.get("STOCKED")).toBe("capacity_covered");
  });

  it("reports no shortfall when the full target fits", () => {
    expect(planTargetOrders([sku("A"), sku("B")], null).shortfallByKey.size).toBe(0);
  });

  it("orders a fixed need whatever the scale, rounded up to MOQ", () => {
    const plan = planTargetOrders([
      sku("BO", { adjDaily: 0.01, targetDays: 0, moq: 9, fixedNeed: 2, cbmUnit: 0.1 }),
      sku("NONE", { adjDaily: 0.01, targetDays: 0, moq: 9, fixedNeed: 0, cbmUnit: 0.1, remainingAtArrival: -30 }),
      sku("BIG", { adjDaily: 10, targetDays: 60, cbmUnit: 0.1 }),
    ], 10);
    expect(plan.qtyByKey.get("BO")).toBe(9);
    expect(plan.qtyByKey.get("NONE")).toBe(0);
    expect(plan.qtyByKey.get("BIG")).toBeGreaterThan(0);
  });

  it("rounds remaining needs up to MOQ, highest demand first, once every need at or above MOQ fits", () => {
    const plan = planTargetOrders([
      sku("BIG", { adjDaily: 1, targetDays: 100, moq: 10 }),     // 100 units, 10 CBM
      sku("SLOW", { adjDaily: 0.05, targetDays: 100, moq: 10 }), // 5 → MOQ 10, 1 CBM
      sku("SLOWER", { adjDaily: 0.02, targetDays: 100, moq: 10 }), // 2 → MOQ 10, 1 CBM
    ], 11.5);
    expect(plan.targetScale).toBe(1);
    expect([...plan.qtyByKey.values()]).toEqual([100, 10, 0]);
  });

  it("orders nothing when there is no capacity left", () => {
    const plan = planTargetOrders([sku("A"), sku("B")], 0);
    expect([...plan.qtyByKey.values()]).toEqual([0, 0]);
    expect(plan.required.skuCount).toBe(2);
  });
});

describe("orderUnitsFor", () => {
  it("rounds with the SKU's own MOQ and order multiple unless told otherwise", () => {
    expect(orderUnitsFor(10, 5)).toEqual({ moq: 10, step: 5 });
    expect(orderUnitsFor(null, undefined)).toEqual({ moq: 1, step: 1 });
  });

  it("takes the chosen multiple over the SKU's own", () => {
    expect(orderUnitsFor(10, 5, { multiple: 3, applyMoq: true })).toEqual({ moq: 10, step: 3 });
    expect(orderUnitsFor(10, 5, { multiple: 0, applyMoq: true })).toEqual({ moq: 10, step: 5 });
  });

  it("orders the smallest multiple that reaches the target when the MOQ is off", () => {
    // The meeting's example: 19 days on hand at 1.2 a day, 30-day target.
    // (30 - 19) x 1.2 = 13.2, so 15 in multiples of 5: 31.5 days, not 29.
    const units = orderUnitsFor(50, 1, { multiple: 5, applyMoq: false });
    expect(units).toEqual({ moq: 1, step: 5 });
    const qty = targetOrderQty(sku("A", { adjDaily: 1.2, targetDays: 30, remainingAtArrival: 19 * 1.2, ...units }));
    expect(qty).toBe(15);
    expect((19 * 1.2 + qty) / 1.2).toBeGreaterThanOrEqual(30);
    // With the MOQ on, the same need is raised to it.
    expect(targetOrderQty(sku("A", {
      adjDaily: 1.2, targetDays: 30, remainingAtArrival: 19 * 1.2, ...orderUnitsFor(50, 1, { multiple: 5, applyMoq: true }),
    }))).toBe(50);
  });
});
