import { describe, expect, it } from "vitest";
import {
  CAR_COVER_CBM_RULE,
  conditionalCellText,
  conditionalFormatForCell,
  matchesConditionalFormatRule,
  normalizeConditionalFormatRules,
  restoreConditionalFormatRules,
  type ConditionalFormatRule,
} from "@/lib/planning/conditional-formatting";

const rule = (operator: ConditionalFormatRule["operator"], value?: string): ConditionalFormatRule => ({
  id: "rule-1",
  range: { kind: "columns", columnIds: ["sales"] },
  operator,
  value,
  enabled: true,
  style: { fillColor: "#FF0000" },
});

describe("conditional formatting rules", () => {
  it("uses the same SKU's carton quantity for every container CBM, including empty cells", () => {
    const rules = restoreConditionalFormatRules([]);
    const format = (col: string, value: unknown, qty: number, carCover = true) =>
      conditionalFormatForCell(rules, `sku::${col}`, col, value, (source) => source === "qty_ctn" ? qty : undefined, () => carCover);
    expect(format("122-CA::ccbm", 0.63, 2)).toEqual(CAR_COVER_CBM_RULE.style);
    expect(format("new container::ccbm", "", 2)).toEqual(CAR_COVER_CBM_RULE.style);
    expect(format("122-CA::ccbm", 2, 3)).toBeNull();
    expect(format("122-CA::ccbm", 0, 2, false)).toBeNull();
    expect(format("122-CA::inb_qty", 2, 2)).toBeNull();
    expect(format("cbm", 2, 2)).toBeNull();
  });

  it("preserves source columns, disabled defaults and the priority of personal rules after saving", () => {
    const personal = { ...rule("customFormula", "=VALUE=2"), sourceColumnId: "first::inb_qty", range: CAR_COVER_CBM_RULE.range };
    const loaded = restoreConditionalFormatRules([personal]);
    expect(conditionalFormatForCell(loaded, "sku::new::ccbm", "new::ccbm", "", () => 2, () => true)).toEqual(personal.style);
    const disabled = restoreConditionalFormatRules(JSON.parse(JSON.stringify([{ ...loaded[0], enabled: false }, personal])));
    expect(disabled).toHaveLength(2);
    expect(disabled[0].enabled).toBe(false);
    expect(disabled[1].sourceColumnId).toBe("first::inb_qty");
    const blank = { ...personal, operator: "isEmpty" as const };
    expect(conditionalFormatForCell([blank], "sku::new::ccbm", "new::ccbm", 8, () => undefined)).toBeNull();
    expect(conditionalFormatForCell([blank], "sku::new::ccbm", "new::ccbm", 8, () => "")).toEqual(personal.style);
  });

  it("extracts visible text from rendered cell HTML", () => {
    expect(conditionalCellText({ html: "<strong>1,200</strong>&nbsp;units" })).toBe("1,200 units");
  });

  it("supports numeric and text conditions", () => {
    expect(matchesConditionalFormatRule(rule("greaterThan", "10"), "11")).toBe(true);
    expect(matchesConditionalFormatRule(rule("between", "10"), "15")).toBe(false);
    const between = { ...rule("between", "10"), value2: "20" };
    expect(matchesConditionalFormatRule(between, "15")).toBe(true);
    expect(matchesConditionalFormatRule(rule("textContains", "seat"), "CAR-SEAT-1")).toBe(true);
    expect(matchesConditionalFormatRule(rule("isEmpty"), null)).toBe(true);
  });

  it("compares ISO and displayed dates", () => {
    expect(matchesConditionalFormatRule(rule("dateBefore", "2026-09-15"), "09/14/2026")).toBe(true);
    expect(matchesConditionalFormatRule(rule("dateIs", "2026-09-14"), "09/14/2026")).toBe(true);
  });

  it("supports the Sheets-style TRIM/LOWER/UPPER custom formula subset", () => {
    expect(matchesConditionalFormatRule(rule("customFormula", '=TRIM(LOWER(AZ4))="n"'), " N ")).toBe(true);
    expect(matchesConditionalFormatRule(rule("customFormula", '=UPPER(AZ4)="YES"'), "yes")).toBe(true);
    expect(matchesConditionalFormatRule(rule("customFormula", "=ISBLANK(AZ4)"), "")).toBe(true);
  });

  it("applies cell and column ranges and lets later matching rules override style fields", () => {
    const rules: ConditionalFormatRule[] = [
      { ...rule("greaterThan", "5"), style: { fillColor: "#FF0000", bold: true } },
      { ...rule("greaterThan", "10"), id: "rule-2", style: { fillColor: "#00FF00", textColor: "#0000FF" } },
    ];
    expect(conditionalFormatForCell(rules, "SKU-1::sales", "sales", 12)).toEqual({
      fillColor: "#00FF00", bold: true, textColor: "#0000FF",
    });
    expect(conditionalFormatForCell(rules, "SKU-1::stock", "stock", 12)).toBeNull();
  });

  it("normalizes persisted rules and rejects malformed values", () => {
    const normalized = normalizeConditionalFormatRules([{ ...rule("equal", "x"), style: { fillColor: "#aabbcc", fontSize: 99 } }, null, { id: 1 }]);
    expect(normalized).toHaveLength(1);
    expect(normalized[0].style).toEqual({ fillColor: "#AABBCC", fontSize: 48 });
  });
});
