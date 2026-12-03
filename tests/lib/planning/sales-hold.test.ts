import { describe, expect, it } from "vitest";
import {
  applySalesHold,
  evaluateSalesHold,
  restockStage,
  salesHoldFill,
  salesHoldTitle,
  shownSalesHold,
  SALES_HOLD_STAGES,
  type SalesHoldState,
} from "@/lib/planning/sales-hold";

const free = (referenceValue: number, evaluatedOn: string): SalesHoldState => ({
  referenceValue, stage: null, heldSince: null, restockedOn: null, evaluatedOn,
});

describe("evaluateSalesHold", () => {
  it("starts a SKU on its calculated value with nothing to compare against", () => {
    expect(evaluateSalesHold(null, { date: "2026-12-02", calculated: 4.2, stock: 0 })).toEqual(free(4.2, "2026-12-02"));
  });

  it("follows the calculated value while the SKU is in stock, falling or not", () => {
    expect(evaluateSalesHold(free(5, "2026-12-01"), { date: "2026-12-02", calculated: 3, stock: 12 }))
      .toEqual(free(3, "2026-12-02"));
  });

  it("holds yesterday's value, red, when out of stock with sales down", () => {
    expect(evaluateSalesHold(free(5, "2026-12-01"), { date: "2026-12-02", calculated: 4.6, stock: 0 })).toEqual({
      referenceValue: 5, stage: 0, heldSince: "2026-12-02", restockedOn: null, evaluatedOn: "2026-12-02",
    });
  });

  it("does not hold an out-of-stock SKU whose sales did not fall", () => {
    expect(evaluateSalesHold(free(5, "2026-12-01"), { date: "2026-12-02", calculated: 5, stock: 0 }))
      .toEqual(free(5, "2026-12-02"));
  });

  it("carries the held value forward day after day while out of stock", () => {
    let state = evaluateSalesHold(free(5, "2026-12-01"), { date: "2026-12-02", calculated: 4.6, stock: 0 });
    state = evaluateSalesHold(state, { date: "2026-12-03", calculated: 4.1, stock: 0 });
    state = evaluateSalesHold(state, { date: "2026-12-04", calculated: 3.5, stock: 0 });
    expect(state).toEqual({
      referenceValue: 5, stage: 0, heldSince: "2026-12-02", restockedOn: null, evaluatedOn: "2026-12-04",
    });
  });

  it("moves one colour per week back in stock without recovering, and stays on violet", () => {
    let state: SalesHoldState = { referenceValue: 5, stage: 0, heldSince: "2026-12-02", restockedOn: null, evaluatedOn: "2026-12-09" };
    state = evaluateSalesHold(state, { date: "2026-12-10", calculated: 2, stock: 30 });
    expect(state).toMatchObject({ stage: 1, restockedOn: "2026-12-10", referenceValue: 5 });
    state = evaluateSalesHold(state, { date: "2026-12-16", calculated: 3, stock: 30 });
    expect(state.stage).toBe(1);
    state = evaluateSalesHold(state, { date: "2026-12-17", calculated: 3, stock: 30 });
    expect(state.stage).toBe(2);
    state = evaluateSalesHold(state, { date: "2027-01-14", calculated: 3, stock: 30 });
    expect(state.stage).toBe(6);
    state = evaluateSalesHold(state, { date: "2027-06-01", calculated: 3, stock: 30 });
    expect(state).toMatchObject({ stage: 6, referenceValue: 5, heldSince: "2026-12-02" });
  });

  it("goes back to red when a restocked SKU sells out again before recovering", () => {
    const restocked: SalesHoldState = { referenceValue: 5, stage: 3, heldSince: "2026-11-01", restockedOn: "2026-11-10", evaluatedOn: "2026-12-01" };
    expect(evaluateSalesHold(restocked, { date: "2026-12-02", calculated: 3, stock: 0 })).toEqual({
      referenceValue: 5, stage: 0, heldSince: "2026-11-01", restockedOn: null, evaluatedOn: "2026-12-02",
    });
  });

  it("releases the hold once sales reach the held value, in stock or not", () => {
    const held: SalesHoldState = { referenceValue: 5, stage: 2, heldSince: "2026-11-01", restockedOn: "2026-11-10", evaluatedOn: "2026-12-01" };
    expect(evaluateSalesHold(held, { date: "2026-12-02", calculated: 5, stock: 30 })).toEqual(free(5, "2026-12-02"));
    expect(evaluateSalesHold({ ...held, stage: 0, restockedOn: null }, { date: "2026-12-02", calculated: 6.5, stock: 0 }))
      .toEqual(free(6.5, "2026-12-02"));
  });

  it("changes nothing on a second judgement the same day", () => {
    const today = free(5, "2026-12-02");
    expect(evaluateSalesHold(today, { date: "2026-12-02", calculated: 1, stock: 0 })).toBe(today);
  });
});

describe("restockStage", () => {
  it("is orange for the first seven days and capped at violet", () => {
    expect(restockStage("2026-12-10", "2026-12-10")).toBe(1);
    expect(restockStage("2026-12-10", "2026-12-16")).toBe(1);
    expect(restockStage("2026-12-10", "2026-12-17")).toBe(2);
    expect(restockStage("2026-12-10", "2027-12-10")).toBe(SALES_HOLD_STAGES.length - 1);
  });
});

describe("applySalesHold", () => {
  it("replaces a lower calculated value and flags it", () => {
    expect(applySalesHold(3, 5)).toEqual({ value: 5, applied: true });
  });

  it("leaves a value at or above the held one, and a SKU with no hold", () => {
    expect(applySalesHold(5, 5)).toEqual({ value: 5, applied: false });
    expect(applySalesHold(6, 5)).toEqual({ value: 6, applied: false });
    expect(applySalesHold(3, null)).toEqual({ value: 3, applied: false });
  });
});

describe("shownSalesHold", () => {
  const row = { sales_hold: { value: 5, stage: 2, since: "2026-12-02" }, total_avg_curr_calculated: 3.1 };
  const en = (_ko: string, text: string) => text;

  it("gives the stage colour and a tooltip with both values", () => {
    expect(salesHoldFill(row)).toBe(SALES_HOLD_STAGES[2].fill);
    expect(salesHoldTitle(row, en)).toContain("Calculated 3.1 → held at 5");
  });

  it("is hidden when a manual override or the Min Sales floor is what the cell shows", () => {
    expect(shownSalesHold({ ...row, total_avg_curr_override: 9 })).toBeNull();
    expect(shownSalesHold({ ...row, total_avg_curr_min_applied: true })).toBeNull();
    expect(salesHoldFill({})).toBeNull();
    expect(salesHoldTitle(null, en)).toBeNull();
  });
});
