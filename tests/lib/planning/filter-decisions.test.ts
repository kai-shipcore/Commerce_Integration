import { describe, expect, it } from "vitest";
import { filterRowsKeepingDecisions } from "@/lib/planning/filter-decisions";

type Row = { sku: string; life: number; qty: number };

const id = (row: Row) => row.sku;
const lifeAbove = (min: number) => (rows: Row[]) => rows.filter((row) => row.life > min);
const qtyNotZero = (rows: Row[]) => rows.filter((row) => row.qty !== 0);
const skus = (rows: Row[]) => rows.map((row) => row.sku);

describe("filterRowsKeepingDecisions", () => {
  it("keeps a row on the list when an edit moves it past the filter", () => {
    const decisions = new Map<string, boolean>();
    const before: Row[] = [
      { sku: "A", life: 120, qty: 10 },
      { sku: "B", life: 40, qty: 10 },
      { sku: "C", life: 200, qty: 10 },
    ];
    expect(skus(filterRowsKeepingDecisions(before, decisions, id, lifeAbove(90)))).toEqual(["A", "C"]);

    // The quantity of A is deleted, and its inventory life falls with it.
    const after = before.map((row) => (row.sku === "A" ? { ...row, life: 30, qty: 0 } : row));
    expect(skus(filterRowsKeepingDecisions(after, decisions, id, lifeAbove(90)))).toEqual(["A", "C"]);
  });

  it("keeps a hidden row hidden when its value comes to pass the filter", () => {
    const decisions = new Map<string, boolean>();
    const before: Row[] = [{ sku: "A", life: 120, qty: 10 }, { sku: "B", life: 40, qty: 10 }];
    filterRowsKeepingDecisions(before, decisions, id, lifeAbove(90));

    const after = before.map((row) => (row.sku === "B" ? { ...row, life: 300 } : row));
    expect(skus(filterRowsKeepingDecisions(after, decisions, id, lifeAbove(90)))).toEqual(["A"]);
  });

  it("judges on current values once the decisions are started again (Apply)", () => {
    const rows: Row[] = [{ sku: "A", life: 120, qty: 10 }, { sku: "B", life: 120, qty: 5 }];
    const decisions = new Map<string, boolean>();
    expect(skus(filterRowsKeepingDecisions(rows, decisions, id, qtyNotZero))).toEqual(["A", "B"]);

    const edited = rows.map((row) => (row.sku === "A" ? { ...row, qty: 0 } : row));
    expect(skus(filterRowsKeepingDecisions(edited, decisions, id, qtyNotZero))).toEqual(["A", "B"]);
    expect(skus(filterRowsKeepingDecisions(edited, new Map(), id, qtyNotZero))).toEqual(["B"]);
  });

  it("judges a row that was not on the list before, and leaves the others as they were", () => {
    const decisions = new Map<string, boolean>();
    const a: Row = { sku: "A", life: 120, qty: 10 };
    filterRowsKeepingDecisions([a], decisions, id, lifeAbove(90));

    const rows: Row[] = [{ ...a, life: 10 }, { sku: "B", life: 10, qty: 1 }, { sku: "C", life: 95, qty: 1 }];
    expect(skus(filterRowsKeepingDecisions(rows, decisions, id, lifeAbove(90)))).toEqual(["A", "C"]);
    expect(decisions.get("B")).toBe(false);
  });

  it("does not remember a judgement made on incomplete values", () => {
    const decisions = new Map<string, boolean>();
    // Inventory life is not computed yet: every row reads 0.
    const loading: Row[] = [{ sku: "A", life: 0, qty: 10 }];
    expect(filterRowsKeepingDecisions(loading, decisions, id, lifeAbove(90), false)).toEqual([]);
    expect(decisions.size).toBe(0);

    const loaded: Row[] = [{ sku: "A", life: 120, qty: 10 }];
    expect(skus(filterRowsKeepingDecisions(loaded, decisions, id, lifeAbove(90)))).toEqual(["A"]);
  });

  it("keeps earlier decisions while the values are incomplete", () => {
    const decisions = new Map<string, boolean>([["A", true]]);
    const loading: Row[] = [{ sku: "A", life: 0, qty: 10 }, { sku: "B", life: 0, qty: 10 }];
    expect(skus(filterRowsKeepingDecisions(loading, decisions, id, lifeAbove(90), false))).toEqual(["A"]);
  });
});
